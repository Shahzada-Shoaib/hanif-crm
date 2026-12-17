from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Request

from ..core.security import require_user
from ..database import get_store
from ..services.access import require_role

router = APIRouter(prefix="/api/customer-catalog", tags=["customer-catalog"])


def _workspace(user: dict) -> str:
    workspace_id = user.get("workspaceId")
    if not workspace_id:
        raise HTTPException(403, "Customer labels belong to a workspace.")
    return workspace_id


def _name(value: object, *, max_len: int) -> str:
    name = str(value or "").strip()
    if not 1 <= len(name) <= max_len:
        raise HTTPException(400, f"Name must be between 1 and {max_len} characters.")
    return name


def _row(row) -> dict:
    return {"id": str(row["id"]), "name": row["name"], "createdAt": row["created_at"].isoformat()}


@router.get("")
async def list_catalog(user: dict = Depends(require_user)):
    workspace_id = _workspace(user)
    types = await get_store().pool.fetch(
        "select id, name, created_at from customer_types where workspace_id=$1 order by lower(name)",
        workspace_id,
    )
    tags = await get_store().pool.fetch(
        "select id, name, created_at from customer_tags where workspace_id=$1 order by lower(name)",
        workspace_id,
    )
    return {"types": [_row(row) for row in types], "tags": [_row(row) for row in tags]}


@router.post("/types", status_code=201)
async def create_type(request: Request, user: dict = Depends(require_user)):
    require_role(user, "admin", "user")
    workspace_id = _workspace(user)
    name = _name((await request.json()).get("name"), max_len=50)
    try:
        row = await get_store().pool.fetchrow(
            """insert into customer_types (id, workspace_id, name)
               values ($1,$2,$3)
               returning id, name, created_at""",
            uuid4(), workspace_id, name,
        )
    except Exception as error:
        raise HTTPException(409, "This customer type already exists.") from error
    return {"type": _row(row)}


@router.delete("/types/{type_id}")
async def delete_type(type_id: UUID, user: dict = Depends(require_user)):
    require_role(user, "admin")
    workspace_id = _workspace(user)
    deleted = await get_store().pool.execute(
        "delete from customer_types where id=$1 and workspace_id=$2",
        type_id, workspace_id,
    )
    if deleted == "DELETE 0":
        raise HTTPException(404, "Customer type not found.")
    return {"ok": True}


@router.post("/tags", status_code=201)
async def create_tag(request: Request, user: dict = Depends(require_user)):
    require_role(user, "admin", "user")
    workspace_id = _workspace(user)
    name = _name((await request.json()).get("name"), max_len=40)
    try:
        row = await get_store().pool.fetchrow(
            """insert into customer_tags (id, workspace_id, name)
               values ($1,$2,$3)
               returning id, name, created_at""",
            uuid4(), workspace_id, name,
        )
    except Exception as error:
        raise HTTPException(409, "This customer tag already exists.") from error
    return {"tag": _row(row)}


@router.delete("/tags/{tag_id}")
async def delete_tag(tag_id: UUID, user: dict = Depends(require_user)):
    require_role(user, "admin")
    workspace_id = _workspace(user)
    deleted = await get_store().pool.execute(
        "delete from customer_tags where id=$1 and workspace_id=$2",
        tag_id, workspace_id,
    )
    if deleted == "DELETE 0":
        raise HTTPException(404, "Customer tag not found.")
    return {"ok": True}
