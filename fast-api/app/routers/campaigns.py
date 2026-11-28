import json
from urllib.parse import urlencode
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from ..core.security import require_user
from ..database import get_store
from ..services.access import accessible_connection, require_role
from ..services.campaign_sheets import MAX_UPLOAD, PHONE_PATTERN, parse_sheet, prepare_rows
from ..services.campaign_templates import (
    FIELDS, TemplateForm, list_templates, public_template, template_by_id, template_parts, template_version,
)
from ..services.campaigns import create_draft, record_opt_out
from ..services.meta import MetaError, graph

router = APIRouter(prefix="/api/whatsapp/campaigns", tags=["campaigns"])


async def campaign_admin(user: dict = Depends(require_user)):
    require_role(user, "admin")
    return user


async def _meta(operation):
    try:
        return await operation
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    except MetaError as error:
        raise HTTPException(502, str(error)) from error


@router.get("/templates")
async def templates(phoneNumberId: str, user=Depends(campaign_admin)):
    sender = await accessible_connection(user, phoneNumberId, include_token=True)
    items = await _meta(list_templates(sender))
    return {"templates": [public_template(item) for item in items]}


@router.get("/library")
async def library(phoneNumberId: str, search: str = Query("", max_length=80), user=Depends(campaign_admin)):
    sender = await accessible_connection(user, phoneNumberId, include_token=True)
    query = {"language": "en_US"}
    if search.strip():
        query["search"] = search.strip()
    # These entries can be copied without collecting URLs, phone numbers or media from the user.
    items = []
    for _ in range(3):
        result = await _meta(graph(f"message_template_library?{urlencode(query)}", sender["accessToken"]))
        items.extend(
            {key: item.get(key) for key in ("name", "language", "body")}
            for item in result.get("data", [])
            if item.get("category") == "UTILITY" and item.get("body") and not item.get("buttons")
            and not item.get("header_param_types")
        )
        paging = result.get("paging") or {}
        after = (paging.get("cursors") or {}).get("after")
        if len(items) >= 24 or not paging.get("next") or not after or after == query.get("after"):
            break
        query["after"] = after
    return {"templates": items[:24]}


@router.post("/templates", status_code=201)
async def create_template(form: TemplateForm, user=Depends(campaign_admin)):
    sender = await accessible_connection(user, form.phoneNumberId, include_token=True)
    try:
        payload = form.meta_payload()
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    result = await _meta(graph(f"{sender['wabaId']}/message_templates", sender["accessToken"], "POST", payload))
    return {key: result.get(key) for key in ("id", "status", "category")}


@router.patch("/templates/{template_id}")
async def edit_template(template_id: str, form: TemplateForm, user=Depends(campaign_admin)):
    sender = await accessible_connection(user, form.phoneNumberId, include_token=True)
    current = await _meta(template_by_id(sender, template_id))
    if not public_template(current)["editable"] or form.libraryName:
        raise HTTPException(409, "This template cannot be edited in the CRM.")
    if form.name != current["name"] or form.language != current["language"] or form.category != current["category"]:
        raise HTTPException(400, "Keep the original name, language and category when editing.")
    try:
        payload = form.meta_payload()
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    async with get_store().pool.acquire() as db, db.transaction():
        await _lock_template(db, sender["wabaId"], template_id)
        busy = await db.fetchval("""
            select exists (
                select 1 from whatsapp_campaigns c join whatsapp_campaign_recipients r on r.campaign_id = c.id
                where c.waba_id = $1 and c.template_id = $2 and c.queued_at is not null
                  and r.status in ('queued','sending')
            )
        """, sender["wabaId"], template_id)
        if busy:
            raise HTTPException(409, "This template is being sent. Duplicate it or wait for the broadcast to finish.")
        await _meta(graph(template_id, sender["accessToken"], "POST", {
            "components": payload["components"], "parameter_format": payload["parameter_format"],
        }))
    refreshed = await _meta(graph(f"{template_id}?fields={FIELDS}", sender["accessToken"]))
    return {"template": public_template(refreshed)}


async def _read_sheet(request: Request, extension: str):
    contents = bytearray()
    async for chunk in request.stream():
        contents.extend(chunk)
        if len(contents) > MAX_UPLOAD:
            raise HTTPException(413, "Upload a spreadsheet smaller than 2 MB.")
    try:
        return await run_in_threadpool(parse_sheet, bytes(contents), extension)
    except ValueError as error:
        raise HTTPException(400, str(error)) from error


@router.post("/spreadsheet")
async def inspect_sheet(request: Request, extension: str, user=Depends(campaign_admin)):
    headers, rows = await _read_sheet(request, extension)
    return {"headers": headers, "rowCount": len(rows)}


@router.post("/preview")
async def preview(request: Request, phoneNumberId: str, templateId: str, extension: str,
                  mapping: str = Query(max_length=4000), user=Depends(campaign_admin)):
    sender = await accessible_connection(user, phoneNumberId, include_token=True)
    template = await _meta(template_by_id(sender, templateId))
    if template["status"] != "APPROVED":
        raise HTTPException(409, "Meta must approve this template before it can be sent.")
    headers, rows = await _read_sheet(request, extension)
    opt_outs = await get_store().pool.fetch(
        "select phone from whatsapp_campaign_opt_outs where company_id = $1", sender["companyId"],
    )
    try:
        parts = template_parts(template)
        recipients, issues = prepare_rows(headers, rows, parts, json.loads(mapping), {row["phone"] for row in opt_outs})
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    draft = await create_draft(user, sender, template, recipients) if recipients else None
    return {
        "draftId": draft, "validCount": len(recipients), "issues": issues,
        "samples": [{key: item[key] for key in ("row", "phone", "message")} for item in recipients[:3]],
    }


class ConfirmSend(BaseModel):
    confirmed: bool


async def _lock_template(db, waba_id: str, template_id: str):
    # Serialize edits and confirmations for the same Meta template.
    await db.execute("select pg_advisory_xact_lock(hashtextextended($1, 0))", f"{waba_id}:{template_id}")


@router.post("/{campaign_id}/send", status_code=202)
async def launch(campaign_id: UUID, confirmation: ConfirmSend, user=Depends(campaign_admin)):
    if not confirmation.confirmed:
        raise HTTPException(400, "Confirm the recipients gave WhatsApp consent before sending.")
    db = get_store().pool
    draft = await db.fetchrow("""
        select * from whatsapp_campaigns
        where id = $1 and workspace_id = $2 and created_by = $3
          and (queued_at is not null or created_at >= now() - interval '1 hour')
    """, campaign_id, user["workspaceId"], user["id"])
    if not draft:
        raise HTTPException(404, "Preview expired. Preview your spreadsheet again.")
    sender = await accessible_connection(user, draft["phone_number_id"], include_token=True)
    if sender["wabaId"] != draft["waba_id"] or sender["companyId"] != draft["company_id"]:
        raise HTTPException(409, "The sending number changed accounts. Preview again.")
    if not draft["queued_at"]:
        async with db.acquire() as transaction, transaction.transaction():
            await _lock_template(transaction, draft["waba_id"], draft["template_id"])
            already_queued = await transaction.fetchval("select queued_at from whatsapp_campaigns where id = $1", campaign_id)
            if already_queued:
                return {"id": campaign_id}
            template = await _meta(template_by_id(sender, draft["template_id"]))
            if template["status"] != "APPROVED" or template_version(template) != draft["template_version"]:
                raise HTTPException(409, "The template changed or is no longer approved. Preview again.")
            updated = await transaction.fetchval("""
                update whatsapp_campaigns set queued_at = now()
                where id = $1 and created_at >= now() - interval '1 hour'
                returning id
            """, campaign_id)
            if not updated:
                raise HTTPException(404, "Preview expired. Preview your spreadsheet again.")
    return {"id": campaign_id}


@router.get("")
async def campaigns(user=Depends(campaign_admin)):
    rows = await get_store().pool.fetch("""
        select c.id, c.template_name, c.template_language, c.queued_at, c.phone_number_id,
            coalesce(n.display_phone, c.phone_number_id) as sender,
            counts.*
        from whatsapp_campaigns c
        left join connections n on n.phone_number_id = c.phone_number_id and n.company_id = c.company_id
        cross join lateral (
            select count(*) as total,
                count(*) filter (where status in ('queued','sending')) as queued,
                count(*) filter (where status = 'accepted') as accepted,
                count(*) filter (where status in ('sent','delivered','read')) as sent,
                count(*) filter (where status in ('delivered','read')) as delivered,
                count(*) filter (where status = 'read') as read,
                count(*) filter (where status = 'failed') as failed,
                count(*) filter (where status = 'unknown') as unknown
            from whatsapp_campaign_recipients where campaign_id = c.id
        ) counts
        where c.workspace_id = $1 and c.queued_at is not null
        order by c.queued_at desc limit 50
    """, user["workspaceId"])
    return {"campaigns": [dict(row) for row in rows]}


@router.get("/{campaign_id}/recipients")
async def recipients(campaign_id: UUID, offset: int = Query(0, ge=0, le=2000), user=Depends(campaign_admin)):
    rows = await get_store().pool.fetch("""
        select r.row_number, r.phone, r.status, r.error
        from whatsapp_campaign_recipients r join whatsapp_campaigns c on c.id = r.campaign_id
        where c.id = $1 and c.workspace_id = $2 and c.queued_at is not null
        order by r.row_number offset $3 limit 51
    """, campaign_id, user["workspaceId"], offset)
    return {"recipients": [dict(row) for row in rows[:50]], "hasMore": len(rows) > 50}


class OptOut(BaseModel):
    phoneNumberId: str
    recipient: str = Field(pattern=PHONE_PATTERN.pattern + "$")


@router.post("/opt-outs")
async def opt_out(body: OptOut, user=Depends(campaign_admin)):
    sender = await accessible_connection(user, body.phoneNumberId)
    await record_opt_out(sender["companyId"], body.recipient)
    return {"ok": True}
