import asyncio
import json

from fastapi import APIRouter, Depends, Request
from fastapi.responses import StreamingResponse

from ..core.security import require_user
from ..services.users import create_user, list_users, reset_user_password, set_contact_number_privacy, set_user_companies, set_user_status, settings_subscribers

router = APIRouter(prefix="/api/users", tags=["users"])


@router.get("")
async def users(user: dict = Depends(require_user)):
    return {"users": await list_users(user)}


@router.post("", status_code=201)
async def add_user(request: Request, user: dict = Depends(require_user)):
    return {"user": await create_user(user, await request.json())}


@router.get("/events")
async def user_events(user: dict = Depends(require_user)):
    queue = asyncio.Queue()
    settings_subscribers.setdefault(user["id"], set()).add(queue)
    return StreamingResponse(
        _settings_events(user, queue),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.patch("/{user_id}")
async def update_user(user_id: str, request: Request, user: dict = Depends(require_user)):
    return {"user": await set_user_status(user, user_id, str((await request.json()).get("status") or ""))}


@router.put("/{user_id}/companies")
async def update_user_companies(user_id: str, request: Request, user: dict = Depends(require_user)):
    body = await request.json()
    return {"user": await set_user_companies(user, user_id, body.get("companyIds") or [])}


@router.put("/{user_id}/contact-privacy")
async def update_contact_privacy(user_id: str, request: Request, user: dict = Depends(require_user)):
    body = await request.json()
    return {"user": await set_contact_number_privacy(user, user_id, body.get("hideContactNumbers") is True)}


@router.put("/{user_id}/password")
async def update_user_password(user_id: str, request: Request, user: dict = Depends(require_user)):
    await reset_user_password(user, user_id, (await request.json()).get("password"))
    return {"ok": True}


async def _settings_events(current_user: dict, queue: asyncio.Queue):
    try:
        yield f"event: user_settings\ndata: {json.dumps(current_user)}\n\n"
        while True:
            try:
                user = await asyncio.wait_for(queue.get(), 15)
                yield f"event: user_settings\ndata: {json.dumps(user)}\n\n"
            except asyncio.TimeoutError:
                yield ": keep-alive\n\n"
    finally:
        settings_subscribers.get(current_user["id"], set()).discard(queue)
