import json
from typing import Literal
from urllib.parse import urlencode
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field, ValidationError
from starlette.datastructures import UploadFile
from starlette.concurrency import run_in_threadpool

from ..core.config import setting
from ..core.security import require_user
from ..database import get_store
from ..services.access import accessible_connection, require_role
from ..services.campaign_analytics import marketing_template_analytics
from ..services.campaign_media import (
    MEDIA_LIMITS, download_template_image, read_header_media, template_image_url, upload_broadcast_header,
    upload_template_sample,
)
from ..services.campaign_sheets import MAX_UPLOAD, PHONE_PATTERN, parse_sheet, prepare_rows
from ..services.campaign_import_storage import freeze_upload, object_size, presigned_upload
from ..services.campaign_templates import (
    FIELDS, TemplateForm, accepted_template_versions, list_templates, public_template, template_by_id,
    template_component, template_parts,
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


def _is_multipart(request: Request):
    return request.headers.get("content-type", "").split(";", 1)[0] == "multipart/form-data"


def _multipart(request: Request):
    length = request.headers.get("content-length", "")
    if not length.isdigit():
        raise HTTPException(411, "A content length is required for file uploads.")
    if int(length) > max(MEDIA_LIMITS.values()) + MAX_UPLOAD + 128 * 1024:
        raise HTTPException(413, "This upload exceeds the spreadsheet and header size limits.")
    return request.form(max_files=2, max_fields=1, max_part_size=64 * 1024)


async def _template_request(request: Request, user: dict):
    async def prepare(data, file=None):
        form = TemplateForm.model_validate(data)
        sender = await accessible_connection(user, form.phoneNumberId, include_token=True)
        payload = form.meta_payload()
        media = await read_header_media(file, "NONE" if form.libraryName else form.headerFormat)
        return form, sender, payload, media

    try:
        if _is_multipart(request):
            async with _multipart(request) as uploads:
                value = uploads.get("template")
                if not isinstance(value, str):
                    raise ValueError("Upload the template details with the sample file.")
                return await prepare(json.loads(value), uploads.get("header"))
        return await prepare(await request.json())
    except ValidationError as error:
        raise HTTPException(422, error.errors()[0]["msg"]) from error
    except json.JSONDecodeError as error:
        raise HTTPException(400, "Invalid template details.") from error
    except ValueError as error:
        raise HTTPException(400, str(error)) from error


async def _attach_sample(payload, sender, media):
    if media:
        handle = await _meta(upload_template_sample(sender, media))
        payload["components"][0]["example"] = {"header_handle": [handle]}


@router.post("/templates", status_code=201)
async def create_template(request: Request, user=Depends(campaign_admin)):
    _, sender, payload, media = await _template_request(request, user)
    await _attach_sample(payload, sender, media)
    result = await _meta(graph(f"{sender['wabaId']}/message_templates", sender["accessToken"], "POST", payload))
    return {key: result.get(key) for key in ("id", "status", "category")}


@router.patch("/templates/{template_id}")
async def edit_template(template_id: str, request: Request, user=Depends(campaign_admin)):
    form, sender, payload, media = await _template_request(request, user)
    current = await _meta(template_by_id(sender, template_id))
    if not public_template(current)["editable"] or form.libraryName:
        raise HTTPException(409, "This template cannot be edited in the CRM.")
    if form.name != current["name"] or form.language != current["language"] or form.category != current["category"]:
        raise HTTPException(400, "Keep the original name, language and category when editing.")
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
        await _attach_sample(payload, sender, media)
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
    return await _parse_sheet(bytes(contents), extension)


async def _parse_sheet(contents: bytes, extension: str):
    try:
        return await run_in_threadpool(parse_sheet, contents, extension)
    except ValueError as error:
        raise HTTPException(400, str(error)) from error


@router.post("/spreadsheet")
async def inspect_sheet(request: Request, extension: str, user=Depends(campaign_admin)):
    headers, rows = await _read_sheet(request, extension)
    return {"headers": headers, "rowCount": len(rows)}


async def _read_broadcast_upload(request: Request, extension: str, header_kind: str, *, header_required: bool):
    if not _is_multipart(request):
        await read_header_media(None, header_kind, required=header_required)
        headers, rows = await _read_sheet(request, extension)
        return headers, rows, None

    async with _multipart(request) as uploads:
        spreadsheet = uploads.get("spreadsheet")
        if not isinstance(spreadsheet, UploadFile):
            raise ValueError("Choose a spreadsheet for this broadcast.")
        contents = await spreadsheet.read(MAX_UPLOAD + 1)
        if len(contents) > MAX_UPLOAD:
            raise HTTPException(413, "Upload a spreadsheet smaller than 2 MB.")
        headers, rows = await _parse_sheet(contents, extension)
        media = await read_header_media(uploads.get("header"), header_kind, required=header_required)
        return headers, rows, media


@router.post("/preview")
async def preview(
    request: Request,
    phoneNumberId: str,
    templateId: str,
    extension: str,
    mapping: str = Query(max_length=4000),
    user=Depends(campaign_admin),
    campaignName: str = Query("", max_length=120),
):
    sender = await accessible_connection(user, phoneNumberId, include_token=True)
    template = await _meta(template_by_id(sender, templateId))
    if template["status"] != "APPROVED":
        raise HTTPException(409, "Meta must approve this template before it can be sent.")
    header = template_component(template, "HEADER")
    header_kind = (header.get("format") or "NONE").upper()
    sample_url = template_image_url(header)
    try:
        parts = template_parts(template)
        headers, rows, media = await _read_broadcast_upload(request, extension, header_kind, header_required=not sample_url)
    except ValueError as error:
        raise HTTPException(400, str(error)) from error

    opt_out_rows = await get_store().pool.fetch(
        "select phone from whatsapp_campaign_opt_outs where company_id = $1", sender["companyId"],
    )
    opted_out_phones = {row["phone"] for row in opt_out_rows}
    try:
        column_mapping = json.loads(mapping)
        recipients, issues = prepare_rows(headers, rows, parts, column_mapping, opted_out_phones)
    except ValueError as error:
        raise HTTPException(400, str(error)) from error

    if not recipients:
        return {"draftId": None, "validCount": 0, "issues": issues, "samples": []}

    image_url = sample_url if media is None else None
    if image_url:
        media = await _meta(download_template_image(image_url))
    if media:
        header_component = await _meta(upload_broadcast_header(sender, media, header_kind))
        for recipient in recipients:
            recipient["components"].insert(0, header_component)

    draft_id = await create_draft(user, sender, template, recipients, name=campaignName.strip() or None)
    return {
        "draftId": draft_id, "validCount": len(recipients), "issues": issues, "headerImageUrl": image_url,
        "samples": [{key: item[key] for key in ("row", "phone", "message")} for item in recipients[:3]],
    }


class ConfirmSend(BaseModel):
    confirmed: bool


async def _lock_template(db, waba_id: str, template_id: str):
    # Serialize edits and confirmations for the same Meta template.
    await db.execute("select pg_advisory_xact_lock(hashtextextended($1, 0))", f"{waba_id}:{template_id}")


class LargeImportCreate(BaseModel):
    phoneNumberId: str
    templateId: str
    campaignName: str = Field(default="", max_length=120)
    fileName: str = Field(min_length=1, max_length=255)
    fileSize: int = Field(gt=0)


class LargeImportMapping(BaseModel):
    mapping: dict[str, int]
    campaignName: str = Field(default="", max_length=120)


@router.post("/imports", status_code=201)
async def create_large_import(body: LargeImportCreate, user=Depends(campaign_admin)):
    extension = body.fileName.rsplit(".", 1)[-1].lower() if "." in body.fileName else ""
    if extension not in ("csv", "xlsx"):
        raise HTTPException(400, "Upload an .xlsx or UTF-8 .csv file.")
    try:
        maximum = int(setting("CAMPAIGN_IMPORT_MAX_BYTES", default=str(250 * 1024 * 1024)))
    except ValueError as error:
        raise HTTPException(500, "CAMPAIGN_IMPORT_MAX_BYTES must be an integer.") from error
    if body.fileSize > maximum:
        raise HTTPException(413, f"Large imports are limited to {maximum // (1024 * 1024)} MB.")

    sender = await accessible_connection(user, body.phoneNumberId, include_token=True)
    template = await _meta(template_by_id(sender, body.templateId))
    if template["status"] != "APPROVED":
        raise HTTPException(409, "Meta must approve this template before it can be used.")
    header = template_component(template, "HEADER")
    header_kind = (header.get("format") or "NONE").upper()
    header_component = None
    if header_kind != "NONE":
        sample_url = template_image_url(header)
        if not sample_url:
            raise HTTPException(409, "Large imports currently require a text template or an approved template image.")
        media = await _meta(download_template_image(sample_url))
        header_component = await _meta(upload_broadcast_header(sender, media, header_kind))

    import_id = uuid4()
    object_key = f"campaign-imports/{user['workspaceId']}/{import_id}.{extension}"
    try:
        upload_url = await presigned_upload(object_key, "application/octet-stream")
    except Exception as error:
        raise HTTPException(503, "Campaign object storage is unavailable.") from error
    await get_store().pool.execute("""
        insert into whatsapp_campaign_imports (
            id, workspace_id, company_id, created_by, phone_number_id, waba_id,
            template_id, campaign_name, file_name, extension, object_key,
            declared_size, template, header_component
        ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb)
    """, import_id, user["workspaceId"], sender["companyId"], user["id"],
        sender["phoneNumberId"], sender["wabaId"], str(template["id"]), body.campaignName.strip() or None,
        body.fileName, extension, object_key, body.fileSize, json.dumps(template), json.dumps(header_component))
    return {"id": import_id, "uploadUrl": upload_url, "expiresIn": 900}


@router.post("/imports/{import_id}/complete", status_code=202)
async def complete_large_import(import_id: UUID, user=Depends(campaign_admin)):
    row = await get_store().pool.fetchrow("""
        select object_key, declared_size, status from whatsapp_campaign_imports
        where id = $1 and workspace_id = $2 and created_by = $3
    """, import_id, user["workspaceId"], user["id"])
    if not row:
        raise HTTPException(404, "Campaign import not found.")
    if row["status"] != "uploading":
        return {"id": import_id, "status": row["status"]}
    try:
        stored_size = await object_size(row["object_key"])
    except Exception as error:
        raise HTTPException(409, "Upload the spreadsheet before completing the import.") from error
    if stored_size != row["declared_size"]:
        raise HTTPException(409, "The uploaded spreadsheet size does not match the selected file.")
    try:
        frozen_key = await freeze_upload(row["object_key"])
    except Exception as error:
        raise HTTPException(503, "Could not finalize the campaign upload.") from error
    await get_store().pool.execute("""
        update whatsapp_campaign_imports set object_key = $2, status = 'uploaded', updated_at = now()
        where id = $1 and status = 'uploading'
    """, import_id, frozen_key)
    return {"id": import_id, "status": "uploaded"}


@router.get("/imports/{import_id}")
async def large_import_status(import_id: UUID, user=Depends(campaign_admin)):
    row = await get_store().pool.fetchrow("""
        select id, status, headers, row_count, valid_count, issue_count,
            issues, samples, campaign_id, error
        from whatsapp_campaign_imports
        where id = $1 and workspace_id = $2 and created_by = $3
    """, import_id, user["workspaceId"], user["id"])
    if not row:
        raise HTTPException(404, "Campaign import not found.")
    return dict(row)


@router.post("/imports/{import_id}/prepare", status_code=202)
async def prepare_large_import(import_id: UUID, body: LargeImportMapping, user=Depends(campaign_admin)):
    row = await get_store().pool.fetchrow("""
        select status, headers, template from whatsapp_campaign_imports
        where id = $1 and workspace_id = $2 and created_by = $3
    """, import_id, user["workspaceId"], user["id"])
    if not row:
        raise HTTPException(404, "Campaign import not found.")
    if row["status"] != "awaiting_mapping":
        raise HTTPException(409, "Wait for spreadsheet inspection to finish.")
    template = row["template"] if isinstance(row["template"], dict) else json.loads(row["template"])
    headers = row["headers"] if isinstance(row["headers"], list) else json.loads(row["headers"])
    try:
        prepare_rows(headers, [], template_parts(template), body.mapping, set())
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    await get_store().pool.execute("""
        update whatsapp_campaign_imports
        set mapping = $2::jsonb, campaign_name = $3, status = 'processing', updated_at = now()
        where id = $1 and status = 'awaiting_mapping'
    """, import_id, json.dumps(body.mapping), body.campaignName.strip() or None)
    return {"id": import_id, "status": "processing"}


@router.post("/{campaign_id}/send", status_code=202)
async def launch(campaign_id: UUID, confirmation: ConfirmSend, user=Depends(campaign_admin)):
    if not confirmation.confirmed:
        raise HTTPException(400, "Confirm the recipients gave WhatsApp consent before sending.")
    pool = get_store().pool
    draft = await pool.fetchrow("""
        select * from whatsapp_campaigns
        where id = $1 and workspace_id = $2 and created_by = $3
          and (queued_at is not null or created_at >= now() - interval '1 hour')
    """, campaign_id, user["workspaceId"], user["id"])
    if not draft:
        raise HTTPException(404, "Preview expired. Preview your spreadsheet again.")
    sender = await accessible_connection(user, draft["phone_number_id"], include_token=True)
    if sender["wabaId"] != draft["waba_id"] or sender["companyId"] != draft["company_id"]:
        raise HTTPException(409, "The sending number changed accounts. Preview again.")
    if draft["queued_at"]:
        return {"id": campaign_id}

    template_id = draft["template_id"]
    async with pool.acquire() as db, db.transaction():
        await _lock_template(db, draft["waba_id"], template_id)
        # Another request may have queued this broadcast while we waited for the lock.
        queued_at = await db.fetchval("select queued_at from whatsapp_campaigns where id = $1", campaign_id)
        if queued_at:
            return {"id": campaign_id}

        template = await _meta(template_by_id(sender, template_id))
        if template["status"] != "APPROVED" or draft["template_version"] not in accepted_template_versions(template):
            raise HTTPException(409, "The template changed or is no longer approved. Preview again.")

        queued_id = await db.fetchval("""
            update whatsapp_campaigns
            set queued_at = now(), state = 'queued', pause_reason = null, completed_at = null
            where id = $1 and created_at >= now() - interval '1 hour'
            returning id
        """, campaign_id)
        if not queued_id:
            raise HTTPException(404, "Preview expired. Preview your spreadsheet again.")

    return {"id": campaign_id}


@router.get("")
async def campaigns(
    user=Depends(campaign_admin), offset: int = Query(0, ge=0),
    status: Literal["all", "active", "finished"] = "all",
    search: str = Query("", max_length=120),
):
    rows = await get_store().pool.fetch("""
        select c.id, coalesce(c.name, c.template_name) as name, c.template_name, c.template_category,
            c.template_language, c.queued_at, c.phone_number_id,
            coalesce(n.display_phone, c.phone_number_id) as sender, company.name as company_name,
            progress.status as campaign_status, c.state as lifecycle_state, c.pause_reason,
            counts.*
        from whatsapp_campaigns c
        left join connections n on n.phone_number_id = c.phone_number_id and n.company_id = c.company_id
        left join companies company on company.id = c.company_id
        cross join lateral (
            select coalesce(sum(total), 0)::bigint as total,
                coalesce(sum(queued + leased + sending + retry_scheduled), 0)::bigint as queued,
                coalesce(sum(accepted + held_for_quality_assessment), 0)::bigint as accepted,
                coalesce(sum(sent + delivered + read), 0)::bigint as sent,
                coalesce(sum(delivered + read), 0)::bigint as delivered,
                coalesce(sum(read), 0)::bigint as read,
                coalesce(sum(failed), 0)::bigint as failed,
                coalesce(sum(unknown), 0)::bigint as unknown,
                coalesce(sum(suppressed), 0)::bigint as suppressed,
                coalesce(sum(cancelled), 0)::bigint as cancelled
            from whatsapp_campaign_counter_shards where campaign_id = c.id
        ) counts
        cross join lateral (select case
            when c.state in ('queued','running','paused') then 'active'
            else 'finished'
        end as status) progress
        where c.workspace_id = $1 and c.queued_at is not null
          and ($3 = 'all' or progress.status = $3)
          and ($4 = '' or strpos(lower(coalesce(c.name, '')), lower($4)) > 0
                       or strpos(lower(c.template_name), lower($4)) > 0)
        order by c.queued_at desc, c.id offset $2 limit 51
    """, user["workspaceId"], offset, status, search.strip())
    return {"campaigns": [dict(row) for row in rows[:50]], "hasMore": len(rows) > 50}


@router.get("/{campaign_id}/marketing-analytics")
async def marketing_analytics(campaign_id: UUID, user=Depends(campaign_admin)):
    campaign = await get_store().pool.fetchrow("""
        select phone_number_id, waba_id, company_id, template_id
        from whatsapp_campaigns
        where id = $1 and workspace_id = $2 and queued_at is not null and template_category = 'MARKETING'
    """, campaign_id, user["workspaceId"])
    if not campaign:
        raise HTTPException(404, "Marketing broadcast not found.")
    sender = await accessible_connection(user, campaign["phone_number_id"], include_token=True)
    if sender["wabaId"] != campaign["waba_id"] or sender["companyId"] != campaign["company_id"]:
        raise HTTPException(409, "The sending number changed accounts.")
    return await _meta(marketing_template_analytics(campaign["waba_id"], campaign["template_id"], sender["accessToken"]))


@router.get("/{campaign_id}/recipients")
async def recipients(
    campaign_id: UUID,
    after: int = Query(0, ge=0),
    user=Depends(campaign_admin),
    status: Literal[
        "total", "queued", "accepted", "sent", "delivered", "read",
        "failed", "unknown", "suppressed", "cancelled",
    ] = "total",
    phone: str = Query("", pattern=r"^[0-9]{0,15}$"),
):
    statuses = {
        "total": None,
        "queued": ["queued", "leased", "sending", "retry_scheduled"],
        "accepted": ["accepted", "held_for_quality_assessment"],
        "sent": ["sent", "delivered", "read"],
        "delivered": ["delivered", "read"],
    }
    rows = await get_store().pool.fetch("""
        select r.row_number, r.phone, r.status, r.error, greatest(r.updated_at, c.queued_at) as updated_at
        from whatsapp_campaign_recipients r join whatsapp_campaigns c on c.id = r.campaign_id
        where c.id = $1 and c.workspace_id = $2 and c.queued_at is not null
          and r.row_number > $3
          and ($4::text[] is null or r.status = any($4::text[]))
          and ($5 = '' or r.phone like $5 || '%')
        order by r.row_number limit 51
    """, campaign_id, user["workspaceId"], after, statuses.get(status, [status]), phone)
    return {"recipients": [dict(row) for row in rows[:50]], "hasMore": len(rows) > 50}


async def _campaign_control(campaign_id: UUID, workspace_id: str, state: str, allowed: tuple[str, ...]):
    pool = get_store().pool
    async with pool.acquire() as db, db.transaction():
        campaign = await db.fetchrow("""
            select id, state from whatsapp_campaigns
            where id = $1 and workspace_id = $2 and queued_at is not null
            for update
        """, campaign_id, workspace_id)
        if not campaign:
            raise HTTPException(404, "Broadcast not found.")
        if campaign["state"] not in allowed:
            raise HTTPException(409, f"Broadcast cannot move from {campaign['state']} to {state}.")
        await db.execute("""
            update whatsapp_campaigns set state = $2,
                pause_reason = case when $2 = 'paused' then 'Paused by an administrator.' else null end,
                completed_at = case when $2 = 'cancelled' then now() else completed_at end
            where id = $1
        """, campaign_id, state)
        if state == "cancelled":
            await db.execute("""
                update whatsapp_campaign_recipients
                set status = 'cancelled', lease_id = null, lease_expires_at = null,
                    error = 'Campaign cancelled.', updated_at = now()
                where campaign_id = $1 and status in ('queued','retry_scheduled','leased')
            """, campaign_id)
    return {"id": campaign_id, "state": state}


@router.post("/{campaign_id}/pause")
async def pause_campaign(campaign_id: UUID, user=Depends(campaign_admin)):
    return await _campaign_control(campaign_id, user["workspaceId"], "paused", ("queued", "running"))


@router.post("/{campaign_id}/resume")
async def resume_campaign(campaign_id: UUID, user=Depends(campaign_admin)):
    return await _campaign_control(campaign_id, user["workspaceId"], "queued", ("paused",))


@router.post("/{campaign_id}/cancel")
async def cancel_campaign(campaign_id: UUID, user=Depends(campaign_admin)):
    return await _campaign_control(campaign_id, user["workspaceId"], "cancelled", ("queued", "running", "paused"))


class OptOut(BaseModel):
    phoneNumberId: str
    recipient: str = Field(pattern=PHONE_PATTERN.pattern + "$")


@router.post("/opt-outs")
async def opt_out(body: OptOut, user=Depends(campaign_admin)):
    sender = await accessible_connection(user, body.phoneNumberId)
    await record_opt_out(sender["companyId"], body.recipient)
    return {"ok": True}
