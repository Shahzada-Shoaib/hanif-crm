import asyncio
import json
import logging
import random
from contextlib import suppress
from datetime import timedelta
from uuid import UUID, uuid4

import httpx

from ..core.config import setting
from ..database import get_store
from .campaign_limiter import DistributedRateLimiter
from .campaign_templates import FIELDS
from .connections import get_connection
from .meta import MetaError, graph

logger = logging.getLogger("uvicorn.error")
CALLBACK_PREFIX = "crm-campaign:"

RETRYABLE_CODES = {2, 4, 17, 32, 613, 80008, 130429, 131000, 131016, 131057}
PAIR_LIMIT_CODE = 131056
CATEGORY_MISMATCH_CODES = {131055, 131061, 131063, 134100}
MARKETING_LIMIT_CODE = 131049
MARKETING_OPT_OUT_CODE = 131050
QUALITY_PAUSE_CODES = {131048, 131064, 135000}
MARKETING_TEMPLATE_SYNC_CODE = 134101
MARKETING_API_UNAVAILABLE_CODE = 134102
MARKETING_QUALITY_OR_PRICE_CODE = 131066
MESSAGING_LIMITS = {
    "TIER_250": 250, "TIER_1K": 1_000, "TIER_2K": 2_000, "TIER_10K": 10_000,
    "TIER_50": 50, "TIER_50K": 50_000, "TIER_100K": 100_000,
}


def _integer(name: str, default: int, minimum: int, maximum: int) -> int:
    try:
        return max(minimum, min(int(setting(name, default=str(default))), maximum))
    except ValueError:
        return default


def retry_delay(error: MetaError, attempt: int) -> timedelta | None:
    """A confirmed Meta rejection can be retried; ambiguous POSTs never can."""
    if error.ambiguous:
        return None
    if error.code == PAIR_LIMIT_CODE:
        return timedelta(seconds=max(30, _integer("BROADCAST_PAIR_INTERVAL_SECONDS", 6, 0, 3600)))
    if error.code not in RETRYABLE_CODES:
        return None
    base = 2 if error.code == 130429 else 10
    seconds = min(base * (2 ** max(0, attempt - 1)), 3600)
    return timedelta(seconds=seconds + random.uniform(0, max(1, seconds * 0.2)))


def _throughput_mps(value) -> int:
    if isinstance(value, dict):
        value = value.get("max_mps") or value.get("messages_per_second") or value.get("level")
    if isinstance(value, (int, float)):
        return max(1, min(int(value), 1000))
    label = str(value or "").upper()
    if "1000" in label or "HIGH" in label:
        return 1000
    if "20" in label or "COEX" in label:
        return 20
    return 80


class CampaignWorker:
    def __init__(self, limiter: DistributedRateLimiter, client: httpx.AsyncClient):
        self.limiter = limiter
        self.client = client
        self.batch_size = _integer("BROADCAST_CLAIM_BATCH", 100, 1, 500)
        self.max_senders = _integer("BROADCAST_MAX_ACTIVE_SENDERS", 32, 1, 500)
        self.max_attempts = _integer("BROADCAST_MAX_ATTEMPTS", 8, 1, 20)
        self.pair_interval = _integer("BROADCAST_PAIR_INTERVAL_SECONDS", 6, 0, 3600)
        self.rate_utilization = _integer("BROADCAST_RATE_UTILIZATION_PERCENT", 90, 10, 100) / 100
        self._last_maintenance = 0.0
        self._last_reservation_cleanup = 0.0

    async def run(self) -> None:
        logger.info("Campaign delivery worker started")
        while True:
            try:
                did_work = await self.run_once()
                if not did_work:
                    await asyncio.sleep(0.5)
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("Campaign delivery worker iteration failed")
                await asyncio.sleep(2)

    async def run_once(self) -> bool:
        loop = asyncio.get_running_loop()
        if loop.time() - self._last_maintenance >= 15:
            await self._maintenance()
            self._last_maintenance = loop.time()

        phone_ids = await get_store().pool.fetch("""
            select c.phone_number_id
            from whatsapp_campaigns c
            where c.state in ('queued','running')
              and coalesce(c.scheduled_at, c.queued_at, now()) <= now()
              and exists (
                select 1 from whatsapp_campaign_recipients r
                where r.campaign_id = c.id
                  and r.status in ('queued','retry_scheduled')
                  and r.next_attempt_at <= now()
              )
            group by c.phone_number_id
            order by min(c.last_dispatched_at) nulls first, c.phone_number_id
            limit $1
        """, self.max_senders)
        if not phone_ids:
            return False
        results = await asyncio.gather(
            *(self._process_sender(row["phone_number_id"]) for row in phone_ids),
            return_exceptions=True,
        )
        for result in results:
            if isinstance(result, BaseException):
                logger.error("Sender pump failed", exc_info=(type(result), result, result.__traceback__))
        return any(result is True for result in results)

    async def _process_sender(self, phone_number_id: str) -> bool:
        sender = await get_connection(phone_number_id, include_token=True)
        if not sender:
            await self._pause_sender(phone_number_id, "The sending number is disconnected.")
            return True
        try:
            capability = await self._capability(sender)
        except ValueError as error:
            await self._pause_sender(phone_number_id, str(error))
            return True
        claimed = await self._claim_fair_batch(phone_number_id)
        if not claimed:
            return False

        rate = max(1, int(capability["throughput_mps"] * self.rate_utilization))
        await self._warm_portfolio(capability["business_portfolio_id"])
        campaign = claimed[0]
        opted_out = {
            row["phone"] for row in await get_store().pool.fetch("""
                select phone from whatsapp_campaign_opt_outs
                where company_id = $1 and phone = any($2::text[])
            """, campaign["company_id"], [row["phone"] for row in claimed])
        }
        semaphore = asyncio.Semaphore(_integer("BROADCAST_HTTP_CONCURRENCY_PER_SENDER", 64, 1, 256))

        async def send(row):
            if row["phone"] in opted_out:
                await self._finish(row, "suppressed", error="Recipient opted out.")
                return
            async with semaphore:
                await self._send_one(row, sender, rate, capability)

        await asyncio.gather(*(send(row) for row in claimed))
        return True

    async def _claim_fair_batch(self, phone_number_id: str) -> list[dict]:
        lease_id = uuid4()
        pool = get_store().pool
        async with pool.acquire() as db, db.transaction():
            campaign = await db.fetchrow("""
                select c.* from whatsapp_campaigns c
                where c.phone_number_id = $1 and c.state in ('queued','running')
                  and coalesce(c.scheduled_at, c.queued_at, now()) <= now()
                  and exists (
                    select 1 from whatsapp_campaign_recipients r
                    where r.campaign_id = c.id and r.status in ('queued','retry_scheduled')
                      and r.next_attempt_at <= now()
                  )
                order by c.last_dispatched_at nulls first, c.queued_at
                for update skip locked
                limit 1
            """, phone_number_id)
            if not campaign:
                return []
            await db.execute("""
                update whatsapp_campaigns
                set state = 'running', started_at = coalesce(started_at, now()), last_dispatched_at = now()
                where id = $1
            """, campaign["id"])
            recipients = await db.fetch("""
                with candidates as (
                    select id from whatsapp_campaign_recipients
                    where campaign_id = $1 and status in ('queued','retry_scheduled')
                      and next_attempt_at <= now()
                    order by next_attempt_at, row_number
                    for update skip locked
                    limit $2
                )
                update whatsapp_campaign_recipients r
                set status = 'leased', lease_id = $3, lease_expires_at = now() + interval '2 minutes',
                    attempt_count = attempt_count + 1, updated_at = now(), error = null, last_error_code = null
                from candidates
                where r.id = candidates.id
                returning r.*
            """, campaign["id"], self.batch_size, lease_id)
        base = dict(campaign)
        return [{**base, **dict(row), "campaign_id": base["id"], "recipient_id": row["id"]} for row in recipients]

    async def _send_one(self, row: dict, sender: dict, rate: int, capability: dict) -> None:
        tier = str(capability.get("messaging_limit") or "UNTIERED").upper()
        tier_limit = 0 if tier == "TIER_UNLIMITED" else MESSAGING_LIMITS.get(tier, 50)
        portfolio_id = capability["business_portfolio_id"]
        wait = await self.limiter.reserve_portfolio(portfolio_id, row["phone"], tier_limit)
        if wait:
            await self._defer(row, wait, "Business portfolio moving 24-hour messaging limit reached.")
            return
        if tier_limit:
            await get_store().pool.execute("""
                insert into whatsapp_portfolio_recipient_reservations (
                    business_portfolio_id, phone, reserved_at
                ) values ($1,$2,now())
                on conflict (business_portfolio_id, phone) do update set
                    reserved_at = case
                        when whatsapp_portfolio_recipient_reservations.reserved_at < now() - interval '24 hours'
                        then now() else whatsapp_portfolio_recipient_reservations.reserved_at end
            """, portfolio_id, row["phone"])
        if not await self.limiter.reserve_pair(row["phone_number_id"], row["phone"], self.pair_interval):
            await self._defer(row, timedelta(seconds=self.pair_interval), "Sender-recipient rate limit.")
            return
        await self.limiter.acquire(row["phone_number_id"], rate)
        changed = await get_store().pool.execute("""
            update whatsapp_campaign_recipients r set status = 'sending', updated_at = now()
            from whatsapp_campaigns c
            where r.id = $1 and r.lease_id = $2 and r.status = 'leased'
              and c.id = r.campaign_id and c.state = 'running'
        """, row["recipient_id"], row["lease_id"])
        if changed == "UPDATE 0":
            return

        try:
            category = await self._template_category(row, sender)
            resource = "marketing_messages" if category == "MARKETING" else "messages"
            template = {
                "name": row["template_name"],
                "language": {"code": row["template_language"]},
            }
            components = json.loads(row["components"])
            if components:
                template["components"] = components
            payload = {
                "messaging_product": "whatsapp",
                "recipient_type": "individual",
                "to": row["phone"],
                "type": "template",
                "template": template,
                "biz_opaque_callback_data": f"{CALLBACK_PREFIX}{row['recipient_id']}",
            }
            response = await graph(
                f"{row['phone_number_id']}/{resource}", sender["accessToken"], "POST", payload,
                client=self.client,
            )
        except MetaError as error:
            await self._handle_meta_error(row, sender, error)
            return

        messages = response.get("messages") or []
        message_id = messages[0].get("id") if messages else None
        message_status = response.get("message_status") or (messages[0].get("message_status") if messages else None)
        if not message_id:
            await self._finish(
                row, "unknown", error="Meta returned no message ID. Check delivery before resending.",
            )
            return
        status = "held_for_quality_assessment" if message_status == "held_for_quality_assessment" else "accepted"
        await self._finish(row, status, message_id=message_id)

    async def _handle_meta_error(self, row: dict, sender: dict, error: MetaError) -> None:
        code = error.code
        logger.warning(
            "Broadcast send error | campaign_id=%s | recipient_id=%s | http_status=%s | meta_code=%s",
            row["campaign_id"], row["recipient_id"], error.http_status, code,
        )
        if code == MARKETING_OPT_OUT_CODE:
            await get_store().pool.execute("""
                insert into whatsapp_campaign_opt_outs (company_id, phone)
                values ($1,$2) on conflict do nothing
            """, row["company_id"], row["phone"])
            await self._finish(row, "suppressed", code=code, error=str(error))
            return
        if code in QUALITY_PAUSE_CODES:
            await self._finish(row, "failed", code=code, error=str(error))
            await self._pause_campaign(row["campaign_id"], f"Meta quality restriction ({code}).")
            return
        if code == MARKETING_LIMIT_CODE:
            # The campaign may be stale tomorrow; do not silently resend it.
            await self._finish(row, "failed", code=code, error=f"{error} Wait at least 24 hours before a new send.")
            return
        if code in CATEGORY_MISMATCH_CODES:
            with suppress(MetaError):
                await self._refresh_template(row, sender)
            await self._retry(row, timedelta(seconds=2), code, str(error))
            return
        if code == MARKETING_TEMPLATE_SYNC_CODE and row["attempt_count"] < self.max_attempts:
            await self._retry(row, timedelta(minutes=10), code, str(error))
            return
        if code == MARKETING_API_UNAVAILABLE_CODE:
            await self._finish(row, "failed", code=code, error=str(error))
            await self._pause_campaign(
                row["campaign_id"], "Marketing Messages API is unavailable for this account (134102).",
            )
            return
        if code == MARKETING_QUALITY_OR_PRICE_CODE:
            await self._finish(row, "failed", code=code, error=str(error))
            return
        delay = retry_delay(error, row["attempt_count"])
        if delay and row["attempt_count"] < self.max_attempts:
            await self._retry(row, delay, code, str(error))
        elif error.ambiguous or (error.http_status or 0) >= 500:
            await self._finish(row, "unknown", code=code, error="Meta did not confirm the send. Check delivery before resending.")
        else:
            await self._finish(row, "failed", code=code, error=str(error))

    async def _retry(self, row: dict, delay: timedelta, code: int | None, error: str) -> None:
        await get_store().pool.execute("""
            update whatsapp_campaign_recipients
            set status = 'retry_scheduled', next_attempt_at = now() + $3::interval,
                lease_id = null, lease_expires_at = null, last_error_code = $4,
                error = $5, updated_at = now()
            where id = $1 and lease_id = $2 and status in ('leased','sending')
        """, row["recipient_id"], row["lease_id"], delay, code, error)

    async def _defer(self, row: dict, delay: timedelta, error: str) -> None:
        await get_store().pool.execute("""
            update whatsapp_campaign_recipients
            set status = 'retry_scheduled', next_attempt_at = now() + $3::interval,
                lease_id = null, lease_expires_at = null,
                attempt_count = greatest(attempt_count - 1, 0), error = $4, updated_at = now()
            where id = $1 and lease_id = $2 and status = 'leased'
        """, row["recipient_id"], row["lease_id"], delay, error)

    async def _finish(
        self, row: dict, status: str, *, message_id: str | None = None,
        code: int | None = None, error: str | None = None,
    ) -> None:
        await get_store().pool.execute("""
            update whatsapp_campaign_recipients set
                status = $3, meta_message_id = coalesce($4, meta_message_id),
                last_error_code = $5, error = $6, lease_id = null, lease_expires_at = null,
                accepted_at = case when $3 in ('accepted','held_for_quality_assessment') then now() else accepted_at end,
                failed_at = case when $3 in ('failed','unknown','suppressed') then now() else failed_at end,
                updated_at = now()
            where id = $1 and lease_id = $2 and status in ('leased','sending')
        """, row["recipient_id"], row["lease_id"], status, message_id, code, error)

    async def _template_category(self, row: dict, sender: dict) -> str:
        category = await get_store().pool.fetchval("""
            select category from whatsapp_template_registry
            where waba_id = $1 and template_id = $2 and status = 'APPROVED'
        """, row["waba_id"], row["template_id"])
        if category:
            return category
        template = await self._refresh_template(row, sender)
        if template.get("status") != "APPROVED":
            raise MetaError("Template is no longer approved.", code=132001, http_status=400)
        return template.get("category") or row.get("template_category") or "UTILITY"

    async def _refresh_template(self, row: dict, sender: dict) -> dict:
        template = await graph(f"{row['template_id']}?fields={FIELDS}", sender["accessToken"], client=self.client)
        await get_store().pool.execute("""
            insert into whatsapp_template_registry (
                waba_id, template_id, template_name, language, category, status, updated_at
            ) values ($1,$2,$3,$4,$5,$6,now())
            on conflict (waba_id, template_id) do update set
                template_name = excluded.template_name, language = excluded.language,
                category = excluded.category, status = excluded.status, updated_at = now()
        """, row["waba_id"], str(template["id"]), template["name"], template["language"],
            template.get("category") or "UTILITY", template.get("status") or "UNKNOWN")
        return template

    async def _capability(self, sender: dict) -> dict:
        pool = get_store().pool
        cached = await pool.fetchrow("""
            select *, refreshed_at > now() - interval '15 minutes' as is_fresh
            from whatsapp_sender_capabilities where phone_number_id = $1
        """, sender["phoneNumberId"])
        if cached and cached["is_fresh"]:
            return {key: value for key, value in dict(cached).items() if key != "is_fresh"}
        portfolio_id = sender.get("businessPortfolioId") or await pool.fetchval("""
            select payload::jsonb #>> '{value,waba_info,owner_business_id}'
            from account_updates
            where waba_id = $1
            order by received_at desc limit 1
        """, sender["wabaId"])
        if not portfolio_id:
            raise ValueError(
                "Business portfolio ID is missing. Reconnect this WhatsApp account before broadcasting.",
            )
        try:
            phone_data, waba_data = await asyncio.gather(
                graph(
                    f"{sender['phoneNumberId']}?fields=throughput,quality_rating",
                    sender["accessToken"], client=self.client,
                ),
                graph(
                    f"{sender['wabaId']}?fields=whatsapp_business_manager_messaging_limit",
                    sender["accessToken"], client=self.client,
                ),
            )
            mps = _throughput_mps(phone_data.get("throughput"))
            messaging_limit = waba_data.get("whatsapp_business_manager_messaging_limit")
            quality = phone_data.get("quality_rating")
            await pool.execute("""
                insert into whatsapp_sender_capabilities (
                    phone_number_id, waba_id, business_portfolio_id,
                    throughput_mps, messaging_limit, quality_score, refreshed_at
                ) values ($1,$2,$3,$4,$5,$6,now())
                on conflict (phone_number_id) do update set
                    waba_id = excluded.waba_id, business_portfolio_id = excluded.business_portfolio_id,
                    throughput_mps = excluded.throughput_mps,
                    messaging_limit = excluded.messaging_limit, quality_score = excluded.quality_score,
                    refreshed_at = now()
            """, sender["phoneNumberId"], sender["wabaId"], portfolio_id, mps,
                messaging_limit, quality)
            return {
                "phone_number_id": sender["phoneNumberId"], "waba_id": sender["wabaId"],
                "business_portfolio_id": portfolio_id, "throughput_mps": mps,
                "messaging_limit": messaging_limit, "quality_score": quality,
            }
        except MetaError:
            logger.warning("Could not refresh sender throughput; using cached/safe capacity", exc_info=True)
            if cached:
                return {key: value for key, value in dict(cached).items() if key != "is_fresh"}
            return {
                "phone_number_id": sender["phoneNumberId"], "waba_id": sender["wabaId"],
                "business_portfolio_id": portfolio_id, "throughput_mps": 20,
                "messaging_limit": "TIER_250", "quality_score": None,
            }

    async def _warm_portfolio(self, portfolio_id: str) -> None:
        if await self.limiter.portfolio_is_warm(portfolio_id):
            return
        rows = await get_store().pool.fetch("""
            select phone, extract(epoch from reserved_at) * 1000 as timestamp_ms
            from whatsapp_portfolio_recipient_reservations
            where business_portfolio_id = $1 and reserved_at > now() - interval '24 hours'
        """, portfolio_id)
        await self.limiter.warm_portfolio(
            portfolio_id, [(row["phone"], float(row["timestamp_ms"])) for row in rows],
        )

    async def _pause_campaign(self, campaign_id: UUID, reason: str) -> None:
        await get_store().pool.execute("""
            update whatsapp_campaigns set state = 'paused', pause_reason = $2 where id = $1
        """, campaign_id, reason)

    async def _pause_sender(self, phone_number_id: str, reason: str) -> None:
        await get_store().pool.execute("""
            update whatsapp_campaigns set state = 'paused', pause_reason = $2
            where phone_number_id = $1 and state in ('queued','running')
        """, phone_number_id, reason)

    async def _maintenance(self) -> None:
        pool = get_store().pool
        await pool.execute("""
            update whatsapp_campaign_recipients set
                status = 'queued', lease_id = null, lease_expires_at = null,
                error = 'Worker lease expired before the send started.', updated_at = now()
            where status = 'leased' and lease_expires_at < now()
        """)
        await pool.execute("""
            update whatsapp_campaign_recipients set
                status = 'unknown', lease_id = null, lease_expires_at = null,
                error = 'Send was interrupted after it started. Check delivery before resending.',
                failed_at = now(), updated_at = now()
            where status = 'sending' and lease_expires_at < now()
        """)
        await pool.execute("""
            update whatsapp_campaigns c set state = 'completed', completed_at = coalesce(completed_at, now())
            where c.state in ('queued','running') and not exists (
                select 1 from whatsapp_campaign_recipients r
                where r.campaign_id = c.id
                  and r.status in ('queued','leased','sending','retry_scheduled')
            )
        """)
        await pool.execute("""
            delete from whatsapp_campaigns
            where state = 'draft' and queued_at is null and created_at < now() - interval '1 hour'
        """)
        loop = asyncio.get_running_loop()
        if loop.time() - self._last_reservation_cleanup >= 3600:
            await pool.execute("""
                delete from whatsapp_portfolio_recipient_reservations
                where reserved_at < now() - interval '48 hours'
            """)
            self._last_reservation_cleanup = loop.time()


async def run_delivery_worker() -> None:
    """Keep delivery isolated so a Redis outage cannot stop webhook onboarding."""
    while True:
        limiter = None
        try:
            limiter = await DistributedRateLimiter.create()
            limits = httpx.Limits(max_connections=500, max_keepalive_connections=200)
            timeout = httpx.Timeout(30, connect=10)
            async with httpx.AsyncClient(timeout=timeout, limits=limits, http2=True) as client:
                await CampaignWorker(limiter, client).run()
        except asyncio.CancelledError:
            raise
        except Exception as error:
            logger.warning(
                "Campaign delivery unavailable (%s); webhook and import workers remain active. Retrying in 5 seconds.",
                error,
            )
            await asyncio.sleep(5)
        finally:
            if limiter:
                await limiter.close()
