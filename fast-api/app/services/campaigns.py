import asyncio
import json
import logging
from time import monotonic
from uuid import UUID, uuid4

from ..database import get_store
from .campaign_sheets import PHONE_PATTERN
from .campaign_templates import FIELDS, accepted_template_versions, template_version
from .connections import get_connection
from .meta import MetaError, graph

logger = logging.getLogger("uvicorn.error")
WORKER_LOCK = 484923164
CALLBACK_PREFIX = "crm-campaign:"


async def create_draft(user, sender, template, recipients, *, name: str | None = None) -> UUID:
    campaign_id = uuid4()
    async with get_store().pool.acquire() as db, db.transaction():
        await db.execute("""
            insert into whatsapp_campaigns (
                id, workspace_id, company_id, created_by, phone_number_id, waba_id,
                template_id, template_name, template_language, template_version, name, template_category
            ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
        """, campaign_id, user["workspaceId"], sender["companyId"], user["id"], sender["phoneNumberId"],
            sender["wabaId"], str(template["id"]), template["name"], template["language"], template_version(template),
            name, template.get("category"))
        if recipients:
            await db.executemany("""
                insert into whatsapp_campaign_recipients (id, campaign_id, row_number, phone, components)
                values ($1,$2,$3,$4,$5)
            """, [(uuid4(), campaign_id, row["row"], row["phone"], json.dumps(row["components"])) for row in recipients])
        await db.execute("""
            insert into whatsapp_template_registry (
                waba_id, template_id, template_name, language, category, status, version, updated_at
            ) values ($1,$2,$3,$4,$5,$6,$7,now())
            on conflict (waba_id, template_id) do update set
                template_name = excluded.template_name, language = excluded.language,
                category = excluded.category, status = excluded.status,
                version = excluded.version, updated_at = now()
        """, sender["wabaId"], str(template["id"]), template["name"], template["language"],
            template.get("category") or "UTILITY", template.get("status") or "UNKNOWN", template_version(template))
    return campaign_id


async def record_opt_out(company_id: str | None, phone: str) -> None:
    if company_id and PHONE_PATTERN.fullmatch(phone):
        async with get_store().pool.acquire() as db, db.transaction():
            await db.execute("""
                insert into whatsapp_campaign_opt_outs (company_id, phone)
                values ($1,$2) on conflict do nothing
            """, company_id, phone)
            await db.execute("""
                update whatsapp_campaign_recipients r
                set status = 'suppressed', error = 'Recipient opted out.',
                    lease_id = null, lease_expires_at = null, updated_at = now()
                from whatsapp_campaigns c
                where r.campaign_id = c.id and c.company_id = $1 and r.phone = $2
                  and r.status in ('queued','retry_scheduled','leased')
            """, company_id, phone)


async def record_opt_in(company_id: str | None, phone: str) -> None:
    """A Meta user_preferences resume applies to future campaigns only."""
    if company_id and PHONE_PATTERN.fullmatch(phone):
        await get_store().pool.execute("""
            delete from whatsapp_campaign_opt_outs where company_id = $1 and phone = $2
        """, company_id, phone)


async def record_delivery(phone_id: str, status: dict, reason: str | None) -> None:
    callback = status.get("biz_opaque_callback_data")
    message_id = str(status["id"])
    delivery_status = status["status"]
    try:
        row_id = UUID(callback.removeprefix(CALLBACK_PREFIX)) if isinstance(callback, str) and callback.startswith(CALLBACK_PREFIX) else None
    except ValueError:
        row_id = None
    updated = await get_store().pool.execute("""
        update whatsapp_campaign_recipients as r
        set status = $1, meta_message_id = $2, error = $5,
            sent_at = case when $1 = 'sent' then now() else r.sent_at end,
            delivered_at = case when $1 = 'delivered' then now() else r.delivered_at end,
            read_at = case when $1 = 'read' then now() else r.read_at end,
            failed_at = case when $1 = 'failed' then now() else r.failed_at end,
            updated_at = now()
        from whatsapp_campaigns as c
        where r.campaign_id = c.id and c.phone_number_id = $3 and c.queued_at is not null
          and (r.meta_message_id = $2 or (r.id = $4 and r.meta_message_id is null))
          and case $1
            when 'sent' then r.status in ('sending','accepted','held_for_quality_assessment','unknown')
            when 'delivered' then r.status in ('sending','accepted','held_for_quality_assessment','unknown','sent','failed')
            when 'read' then r.status <> 'read'
            when 'failed' then r.status in ('sending','accepted','held_for_quality_assessment','unknown','sent')
          end
    """, delivery_status, message_id, phone_id, row_id, reason)
    if updated == "UPDATE 0":
        return
    errors = status.get("errors") or []
    code = errors[0].get("code") if delivery_status == "failed" and errors else None
    logger.info("Broadcast delivery %s | message_id=%s | meta_code=%s", delivery_status, message_id, code)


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
                            delay = 15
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
    if not sender or sender["wabaId"] != row["waba_id"] or sender["companyId"] != row["company_id"]:
        await _fail_queued_recipients(db, row["id"], "The sending number is disconnected or has changed accounts.")
        return True
    if row["workspace_status"] != "active":
        await _fail_queued_recipients(db, row["id"], "This workspace is disabled.")
        return True
    if row["opted_out"]:
        await _finish(db, row["recipient_id"], "failed", error="Recipient opted out.")
        return True

    access_token = sender["accessToken"]
    try:
        approval, current_versions, category = await _current_template(row, access_token, versions)
    except MetaError as error:
        if (error.http_status or 0) >= 500 or error.code in (None, 1, 2, 4, 17, 32, 613, 80008):
            # No message was sent. Leave the recipient queued so the worker can check again.
            return False
        await _fail_queued_recipients(db, row["id"], str(error))
        return True

    if approval != "APPROVED" or row["template_version"] not in current_versions:
        await _fail_queued_recipients(
            db, row["id"], "The template changed or is no longer approved. Review it before creating a new broadcast.",
        )
        return True

    await _send_recipient(db, row, access_token, category)
    return True


async def _current_template(row, access_token, versions):
    template_id = row["template_id"]
    cache_key = (row["waba_id"], template_id)
    cached = versions.get(cache_key)
    if cached:
        expires_at, approval, current_versions, category = cached
        if expires_at > monotonic():
            return approval, current_versions, category

    template = await graph(f"{template_id}?fields={FIELDS}", access_token)
    approval = template.get("status")
    current_versions = accepted_template_versions(template)
    category = template.get("category")
    versions[cache_key] = (monotonic() + 20, approval, current_versions, category)
    return approval, current_versions, category


async def _send_recipient(db, row, access_token, category):
    recipient_id = row["recipient_id"]
    await _finish(db, recipient_id, "sending")
    template = {
        "name": row["template_name"],
        "language": {"code": row["template_language"]},
    }
    components = json.loads(row["components"])
    if components:
        template["components"] = components

    resource = "marketing_messages" if category == "MARKETING" else "messages"
    endpoint = f"{row['phone_number_id']}/{resource}"
    payload = {
        "messaging_product": "whatsapp",
        "recipient_type": "individual",
        "to": row["phone"],
        "type": "template",
        "template": template,
        "biz_opaque_callback_data": f"{CALLBACK_PREFIX}{recipient_id}",
    }
    try:
        response = await graph(endpoint, access_token, "POST", payload)
    except MetaError as error:
        logger.warning("Broadcast send error | campaign_id=%s | recipient_id=%s | http_status=%s | meta_code=%s",
                       row["id"], recipient_id, error.http_status, error.code)
        if (error.http_status or 0) >= 500 or error.code in (None, 1, 2):
            # Meta may have accepted the message. Retrying automatically could send it twice.
            await _finish(db, recipient_id, "unknown", error="Meta did not confirm the send. Check delivery before resending.")
        else:
            await _finish(db, recipient_id, "failed", error=str(error))
        return

    messages = response.get("messages")
    message_id = messages[0].get("id") if messages else None
    if message_id:
        await _finish(db, recipient_id, "accepted", message_id)
        logger.info("Broadcast accepted | campaign_id=%s | recipient_id=%s | message_id=%s", row["id"], recipient_id, message_id)
    else:
        await _finish(db, recipient_id, "unknown", error="Meta returned no message ID. Check delivery before resending.")
        logger.warning("Broadcast response missing message ID | campaign_id=%s | recipient_id=%s", row["id"], recipient_id)


async def _fail_queued_recipients(db, campaign_id, reason):
    await db.execute("""
        update whatsapp_campaign_recipients set status = 'failed', error = $2, updated_at = now()
        where campaign_id = $1 and status = 'queued'
    """, campaign_id, reason)


async def _finish(db, recipient_id, status, message_id=None, error=None):
    await db.execute("""
        update whatsapp_campaign_recipients
        set status = $2, meta_message_id = $3, error = $4, updated_at = now()
        where id = $1 and status in ('queued', 'sending')
    """, recipient_id, status, message_id, error)
