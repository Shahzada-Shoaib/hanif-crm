from collections.abc import Iterator
import logging
from .campaigns import record_delivery, record_opt_out
from .connections import get_connection
from .message_parser import digits
from .webhook_events import (
    save_account_update,
    save_contacts,
    save_history,
    save_live_messages,
)

logger = logging.getLogger("uvicorn.error")


async def ingest(body: dict) -> set[str]:
    """Send every Meta change to its small, dedicated handler."""
    onboarding_jobs = set()
    for entry, change in _changes(body):
        waba_id = await _handle_change(entry, change)
        if waba_id:
            onboarding_jobs.add(waba_id)
    return onboarding_jobs


def _changes(body: dict) -> Iterator[tuple[dict, dict]]:
    for entry in body.get("entry", []):
        for change in entry.get("changes", []):
            yield entry, change


async def _handle_change(entry: dict, change: dict) -> str | None:
    value = change.get("value") or {}
    field = _field_name(change, value)

    if field == "account_update":
        return await save_account_update(entry, value)

    metadata = value.get("metadata") or {}
    phone_id = str(metadata.get("phone_number_id", ""))
    if not phone_id.isdigit():
        return None

    business_phone = digits(metadata.get("display_phone_number"))

    if field in ("messages", "smb_message_echoes"):
        connection = await get_connection(phone_id)
        if field == "messages":
            await _handle_campaign_events(value, phone_id, connection)
        if not connection:
            logger.warning(
                "Ignoring WhatsApp %s event for unimported phone number ID %s",
                field,
                phone_id,
            )
            return None
        await save_live_messages(value, field, phone_id, business_phone)
        return None

    if field == "history":
        await save_history(value, phone_id, business_phone)
        return None

    if field == "smb_app_state_sync":
        await save_contacts(value, phone_id)
    return None


async def _handle_campaign_events(value: dict, phone_id: str, connection: dict | None) -> None:
    for status in value.get("statuses", []):
        if status.get("id") and status.get("status") in ("sent", "delivered", "read", "failed"):
            errors = status.get("errors") or []
            reason = None
            if errors and status["status"] == "failed":
                reason = (errors[0].get("error_data") or {}).get("details") or errors[0].get("message") or errors[0].get("title")
            await record_delivery(phone_id, status, str(reason) if reason else None)
    if not connection:
        return
    for message in value.get("messages", []):
        text = (message.get("text") or {}).get("body") or (message.get("button") or {}).get("text") or ""
        if text.strip().casefold() in ("stop", "unsubscribe", "opt out"):
            await record_opt_out(connection.get("companyId"), str(message.get("from") or ""))


def _field_name(change: dict, value: dict) -> str:
    if change.get("field"):
        return str(change["field"])
    if isinstance(value.get("messages"), list):
        return "messages"
    return ""
