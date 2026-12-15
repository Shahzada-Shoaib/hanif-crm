import json
import hmac
import hashlib
import logging
from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import PlainTextResponse
from ..core.config import setting
from ..core.security import valid_webhook_signature
from ..database import get_store

router = APIRouter(tags=["webhook"])
logger = logging.getLogger("uvicorn.error")


def _log_debug_payload(body: dict) -> None:
    if setting("WHATSAPP_WEBHOOK_DEBUG_PAYLOAD").strip().lower() in ("true", "1", "yes"):
        logger.info("WhatsApp webhook debug payload:\n%s", json.dumps(body, indent=2, ensure_ascii=False))
        return

    phone_id = setting("WHATSAPP_WEBHOOK_DEBUG_PHONE_ID").strip()
    if not phone_id.isdigit():
        return

    matching_entries = []
    for entry in body.get("entry", []):
        changes = [
            change for change in entry.get("changes", [])
            if str(((change.get("value") or {}).get("metadata") or {}).get("phone_number_id", "")) == phone_id
        ]
        if changes:
            matching_entries.append({**entry, "changes": changes})

    if matching_entries:
        payload = {**body, "entry": matching_entries}
        logger.info("WhatsApp webhook debug payload for phone ID %s:\n%s", phone_id, json.dumps(payload, indent=2, ensure_ascii=False))


@router.get("/api/whatsapp/webhook")
@router.get("/webhook")
async def verify(
    mode: str | None = Query(None, alias="hub.mode"),
    token: str | None = Query(None, alias="hub.verify_token"),
    challenge: str | None = Query(None, alias="hub.challenge"),
):
    configured = setting("WHATSAPP_VERIFY_TOKEN")
    if configured and mode == "subscribe" and hmac.compare_digest(token or "", configured):
        logger.info("WhatsApp webhook verification succeeded")
        return PlainTextResponse(challenge or "")
    logger.warning("WhatsApp webhook verification failed (mode=%s)", mode)
    raise HTTPException(403, "Verification failed")


@router.post("/api/whatsapp/webhook")
@router.post("/webhook")
async def receive(request: Request):
    raw = await request.body()
    logger.info("WhatsApp webhook received (%s bytes)", len(raw))
    if not setting("META_APP_SECRET"):
        logger.error("WhatsApp webhook rejected: META_APP_SECRET is not configured")
        raise HTTPException(503, "Webhook signing is not configured.")
    if not valid_webhook_signature(raw, request.headers.get("x-hub-signature-256", "")):
        logger.warning("WhatsApp webhook rejected: invalid signature")
        raise HTTPException(401, "Invalid signature.")
    try:
        body = json.loads(raw)
    except ValueError as error:
        logger.warning("WhatsApp webhook rejected: invalid JSON")
        raise HTTPException(400, "Invalid JSON.") from error
    if body.get("object") != "whatsapp_business_account":
        logger.info("WhatsApp webhook response: ignored (object=%s)", body.get("object"))
        return {"status": "ignored"}
    _log_debug_payload(body)
    event_hash = hashlib.sha256(raw).hexdigest()
    await get_store().pool.execute("""
        insert into whatsapp_webhook_events (event_hash, payload)
        values ($1,$2::jsonb) on conflict do nothing
    """, event_hash, raw.decode("utf-8"))
    logger.info("WhatsApp webhook response: queued")
    return {"status": "queued"}
