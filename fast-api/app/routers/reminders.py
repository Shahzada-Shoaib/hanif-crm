import json
from datetime import datetime, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import AwareDatetime, BaseModel, Field

from ..core.security import require_user
from ..database import get_store
from ..services.access import accessible_connection, require_role
from .customers import _phone

router = APIRouter(prefix="/api/reminders", tags=["reminders"])


class Reminder(BaseModel):
    phoneNumberId: str
    contact: str | None = Field(default=None, max_length=30)
    note: str = Field(min_length=1, max_length=500)
    dueAt: AwareDatetime
    recipient: str = "self"
    notifyMe: bool = True


@router.post("", status_code=201)
async def create(body: Reminder, user: dict = Depends(require_user)):
    require_role(user, "admin", "user")
    if user["role"] == "admin" and body.recipient.strip() in ("", "self"):
        raise HTTPException(400, "Select a user or All.")
    if body.recipient != "self" and user["role"] != "admin":
        raise HTTPException(403, "Only admins can assign reminders.")
    if not body.note.strip() or body.dueAt <= datetime.now(timezone.utc):
        raise HTTPException(400, "Add a note and choose a future time.")

    connection = await accessible_connection(user, body.phoneNumberId)
    company = connection["companyId"]
    db = get_store().pool
    recipients = [user["id"]] if body.notifyMe or user["role"] == "user" else []
    contact = (body.contact or "").strip()
    if body.recipient != "self":
        rows = await db.fetch("""
            select u.id from crm_users u join user_company_access a on a.user_id=u.id
            where u.workspace_id=$1 and a.company_id=$2 and u.status='active'
              and u.role='user' and ($3::text='all' or u.id=$3)
        """, user["workspaceId"], company, body.recipient)
        if not rows:
            raise HTTPException(400, "No eligible users for this inbox.")
        recipients.extend(row["id"] for row in rows)

    await db.execute("""
        insert into follow_up_reminders
          (workspace_id, company_id, phone_number_id, contact, note, due_at, creator_id, recipients)
        values ($1,$2,$3,$4,$5,$6,$7,$8)
    """, user["workspaceId"], company, body.phoneNumberId, _phone(contact) if contact else "",
        body.note.strip(), body.dueAt, user["id"], recipients)
    return {"ok": True}


VISIBLE = """
    r.workspace_id=$1 and ($3::boolean or (
        $2=any(r.recipients) and exists (
            select 1 from user_company_access a where a.user_id=$2 and a.company_id=r.company_id
        ) and exists (
            select 1 from connections c
            where c.phone_number_id=r.phone_number_id and c.company_id=r.company_id
        )
    ))
"""


def scope(user):
    require_role(user, "admin", "user")
    return user["workspaceId"], user["id"], user["role"] == "admin"


def reminder_view(row, user, names, admins):
    item = dict(row)
    recipients = item.pop("recipients")
    creator = item.pop("creator_id")
    completed = json.loads(item.pop("completion"))
    assigned = recipients
    if item["creatorRole"] == "admin" and len(recipients) > 1:
        # The creator opted into notifications, not a second task.
        assigned = [uid for uid in recipients if uid != creator]

    item["completed"] = all(uid in completed for uid in assigned)
    item["canComplete"] = user["id"] in assigned and user["id"] not in completed
    if user["role"] == "admin":
        notified = set(recipients) | (admins - {creator})
        item["notifyTo"] = sorted(names[uid] for uid in notified if uid in names)
        item["progress"] = [
            {"name": names.get(uid, "Former user"), "completedAt": completed.get(uid)}
            for uid in assigned
        ]
    return item


@router.get("")
async def reminders(user: dict = Depends(require_user)):
    db = get_store().pool
    rows = await db.fetch(f"""
        select r.id, r.contact, r.note, r.due_at as "dueAt", r.due_at <= now() as due,
               r.phone_number_id as "phoneNumberId", u.display_name as creator,
               u.role as "creatorRole", r.creator_id, r.recipients,
               r.completed_at_by_user::text as completion, $2=any(r.dismissed) as dismissed,
               (r.creator_id <> $2 or $2=any(r.recipients)) as "notifyMe"
        from follow_up_reminders r join crm_users u on u.id=r.creator_id
        where {VISIBLE} and ($3 or not (r.completed_at_by_user ? $2))
        order by r.due_at
    """, *scope(user))
    team = []
    if rows and user["role"] == "admin":
        team = await db.fetch("select id, display_name, role from crm_users where workspace_id=$1", user["workspaceId"])
    names = {member["id"]: member["display_name"] for member in team}
    admins = {member["id"] for member in team if member["role"] == "admin"}
    return [reminder_view(row, user, names, admins) for row in rows]


@router.patch("/{reminder_id}/complete")
async def complete(reminder_id: UUID, user: dict = Depends(require_user)):
    result = await get_store().pool.execute(f"""
        update follow_up_reminders r
        set completed_at_by_user = completed_at_by_user || jsonb_build_object($2::text, now())
        where {VISIBLE} and r.id=$4 and $2=any(r.recipients)
          and (not $3 or (r.creator_id=$2 and cardinality(r.recipients)=1))
          and not (r.completed_at_by_user ? $2)
    """, *scope(user), reminder_id)
    if result != "UPDATE 1":
        raise HTTPException(404, "Pending assignment not found.")
    return {"ok": True}


@router.patch("/{reminder_id}/dismiss")
async def dismiss(reminder_id: UUID, user: dict = Depends(require_user)):
    result = await get_store().pool.execute(f"""
        update follow_up_reminders r set dismissed=array_append(dismissed,$2)
        where {VISIBLE} and r.id=$4 and r.due_at <= now()
          and not ($2=any(r.dismissed))
    """, *scope(user), reminder_id)
    if result != "UPDATE 1":
        raise HTTPException(404, "Due reminder not found.")
    return {"ok": True}
