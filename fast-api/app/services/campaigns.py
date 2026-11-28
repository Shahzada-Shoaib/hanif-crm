import asyncio
import json
import logging
from time import monotonic
from uuid import UUID, uuid4

from ..database import get_store
from .campaign_sheets import PHONE_PATTERN
from .campaign_templates import FIELDS, template_version
from .connections import get_connection
from .meta import MetaError, graph

logger = logging.getLogger(__name__)
WORKER_LOCK = 484923164
CALLBACK_PREFIX = "crm-campaign:"


async def create_draft(user, sender, template, recipients) -> UUID:
    campaign_id = uuid4()
    async with get_store().pool.acquire() as db, db.transaction():
        await db.execute("""
            insert into whatsapp_campaigns (
                id, workspace_id, company_id, created_by, phone_number_id, waba_id,
                template_id, template_name, template_language, template_version
            ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        """, campaign_id, user["workspaceId"], sender["companyId"], user["id"], sender["phoneNumberId"],
            sender["wabaId"], str(template["id"]), template["name"], template["language"], template_version(template))
        await db.executemany("""
            insert into whatsapp_campaign_recipients (id, campaign_id, row_number, phone, components)
            values ($1,$2,$3,$4,$5)
        """, [(uuid4(), campaign_id, row["row"], row["phone"], json.dumps(row["components"])) for row in recipients])
    return campaign_id


async def record_opt_out(company_id: str | None, phone: str) -> None:
    if company_id and PHONE_PATTERN.fullmatch(phone):
        await get_store().pool.execute("""
            insert into whatsapp_campaign_opt_outs (company_id, phone)
            values ($1,$2) on conflict do nothing
        """, company_id, phone)


async def record_delivery(phone_id: str, status: dict, reason: str | None) -> None:
    callback = status.get("biz_opaque_callback_data")
    message_id = str(status["id"])
    try:
        row_id = UUID(callback.removeprefix(CALLBACK_PREFIX)) if isinstance(callback, str) and callback.startswith(CALLBACK_PREFIX) else None
    except ValueError:
        row_id = None
    await get_store().pool.execute("""
        update whatsapp_campaign_recipients as r
        set status = $1, meta_message_id = $2, error = $5, updated_at = now()
        from whatsapp_campaigns as c
        where r.campaign_id = c.id and c.phone_number_id = $3 and c.queued_at is not null
          and (r.meta_message_id = $2 or (r.id = $4 and r.meta_message_id is null))
          and case $1
            when 'sent' then r.status in ('sending','accepted','unknown')
            when 'delivered' then r.status in ('sending','accepted','unknown','sent','failed')
            when 'read' then r.status <> 'read'
            when 'failed' then r.status in ('sending','accepted','unknown','sent')
          end
    """, status["status"], message_id, phone_id, row_id, reason)


async def run_worker() -> None:
    versions: dict = {}
    next_cleanup = 0.0
    while True:
        delay = 1
        try:
            async with get_store().pool.acquire() as db:
                if await db.fetchval("select pg_try_advisory_lock($1)", WORKER_LOCK):
                    try:
                        now = monotonic()
                        if now >= next_cleanup:
                            await db.execute("""
                                delete from whatsapp_campaigns
                                where queued_at is null and created_at < now() - interval '1 hour'
                            """)
                            await db.execute("""
                                update whatsapp_campaign_recipients
                                set status = 'unknown', error = 'Send was interrupted. Check delivery before sending again.',
                                    updated_at = now()
                                where status = 'sending' and updated_at < now() - interval '2 minutes'
                            """)
                            versions = {key: value for key, value in versions.items() if value[0] > now}
                            next_cleanup = now + 30
                        if await _send_next(db, versions):
                            delay = 0.25
                    finally:
                        await db.execute("select pg_advisory_unlock($1)", WORKER_LOCK)
        except Exception:
            logger.exception("Campaign worker could not process the queue")
            delay = 5
        await asyncio.sleep(delay)


async def _send_next(db, versions) -> bool:
    row = await db.fetchrow("""
        select c.*, r.id as recipient_id, r.phone, r.components,
            w.status as workspace_status,
            exists (select 1 from whatsapp_campaign_opt_outs o
                    where o.company_id = c.company_id and o.phone = r.phone) as opted_out
        from whatsapp_campaign_recipients r
        join whatsapp_campaigns c on c.id = r.campaign_id
        join workspaces w on w.id = c.workspace_id
        where c.queued_at is not null and r.status = 'queued'
        order by c.queued_at, r.row_number
        limit 1
    """)
    if not row:
        return False
    sender = await get_connection(row["phone_number_id"], include_token=True)
    failure = None
    if not sender or sender["wabaId"] != row["waba_id"] or sender["companyId"] != row["company_id"]:
        failure = "The sending number is disconnected or has changed accounts."
    elif row["workspace_status"] != "active":
        failure = "This workspace is disabled."
    elif row["opted_out"]:
        await _finish(db, row["recipient_id"], "failed", error="Recipient opted out.")
        return True
    else:
        try:
            key = (row["waba_id"], row["template_id"])
            cached = versions.get(key)
            if not cached or cached[0] <= monotonic():
                template = await graph(f"{row['template_id']}?fields={FIELDS}", sender["accessToken"])
                cached = (monotonic() + 20, template.get("status"), template_version(template))
                versions[key] = cached
            if cached[1] != "APPROVED" or cached[2] != row["template_version"]:
                failure = "The template changed or is no longer approved. Review it before creating a new broadcast."
        except MetaError as error:
            if (error.http_status or 0) >= 500 or error.code in (None, 1, 2, 4, 17, 32, 613, 80008):
                return False
            failure = str(error)
    if failure:
        await db.execute("""
            update whatsapp_campaign_recipients set status = 'failed', error = $2, updated_at = now()
            where campaign_id = $1 and status = 'queued'
        """, row["id"], failure)
        return True

    recipient_id = row["recipient_id"]
    await _finish(db, recipient_id, "sending")
    template = {"name": row["template_name"], "language": {"code": row["template_language"]}}
    components = json.loads(row["components"])
    if components:
        template["components"] = components
    try:
        response = await graph(f"{row['phone_number_id']}/messages", sender["accessToken"], "POST", {
            "messaging_product": "whatsapp", "recipient_type": "individual", "to": row["phone"],
            "type": "template", "template": template,
            "biz_opaque_callback_data": f"{CALLBACK_PREFIX}{recipient_id}",
        })
        message_id = (response.get("messages") or [{}])[0].get("id")
        if message_id:
            await _finish(db, recipient_id, "accepted", message_id)
        else:
            await _finish(db, recipient_id, "unknown", error="Meta returned no message ID. Check delivery before resending.")
    except MetaError as error:
        if (error.http_status or 0) >= 500 or error.code in (None, 1, 2):
            await _finish(db, recipient_id, "unknown", error="Meta did not confirm the send. Check delivery before resending.")
        else:
            await _finish(db, recipient_id, "failed", error=str(error))
    return True


async def _finish(db, recipient_id, status, message_id=None, error=None):
    await db.execute("""
        update whatsapp_campaign_recipients
        set status = $2, meta_message_id = $3, error = $4, updated_at = now()
        where id = $1 and status in ('queued', 'sending')
    """, recipient_id, status, message_id, error)
