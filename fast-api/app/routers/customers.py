import re
from datetime import date
from decimal import Decimal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, HttpUrl

from ..core.security import require_user
from ..database import get_store

router = APIRouter(prefix="/api/customers", tags=["customers"])


class PhoneInput(BaseModel):
    phone: str = Field(min_length=7, max_length=30)
    label: str = Field(default="Mobile", max_length=30)


class ProfilePatch(BaseModel):
    customerType: str = Field(default="", max_length=50)
    tags: list[str] = Field(default_factory=list, max_length=20)
    email: str | None = Field(default=None, max_length=200)
    city: str | None = Field(default=None, max_length=100)
    country: str | None = Field(default=None, max_length=100)
    dateOfBirth: date | None = None
    notes: str | None = Field(default=None, max_length=5000)


class CustomerInput(ProfilePatch):
    name: str = Field(min_length=1, max_length=120)
    profilePictureUrl: HttpUrl | None = None
    phones: list[PhoneInput] = Field(default_factory=list, max_length=10)
    companyName: str | None = Field(default=None, max_length=160)
    erpId: str | None = Field(default=None, max_length=120)
    source: str = Field(default="manual", min_length=1, max_length=40)


class SaleInput(BaseModel):
    productName: str = Field(min_length=1, max_length=200)
    amount: Decimal = Field(ge=0, max_digits=14, decimal_places=2)
    currency: str = Field(default="PKR", min_length=3, max_length=3)
    salesmanName: str | None = Field(default=None, max_length=120)
    soldAt: date
    erpId: str | None = Field(default=None, max_length=120)
    notes: str | None = Field(default=None, max_length=1000)


def _workspace(user: dict) -> str:
    workspace_id = user.get("workspaceId")
    if not workspace_id:
        raise HTTPException(403, "Customer profiles belong to a workspace.")
    return workspace_id


def _clean(value: str | None) -> str | None:
    value = (value or "").strip()
    return value or None


def _phone(value: str) -> str:
    phone = re.sub(r"[\s()+.\-]", "", value).removeprefix("00")
    if not re.fullmatch(r"[1-9][0-9]{6,14}", phone):
        raise HTTPException(400, f"Invalid phone number: {value}")
    return phone


def _tags(values: list[str]) -> list[str]:
    result = []
    seen = set()
    for value in values:
        tag = value.strip()
        key = tag.lower()
        if tag and len(tag) <= 40 and key not in seen:
            result.append(tag)
            seen.add(key)
    return result


def _number(value) -> float:
    return float(value or 0)


def _summary(row) -> dict:
    return {
        "id": str(row["id"]),
        "name": row["name"],
        "profilePictureUrl": row["profile_picture_url"],
        "primaryPhone": row["primary_phone"],
        "email": row["email"],
        "companyName": row["company_name"],
        "customerType": row["customer_type"],
        "tags": list(row["tags"] or []),
        "city": row["city"],
        "country": row["country"],
        "orderCount": int(row["order_count"] or 0),
        "averageOrder": _number(row["average_order"]),
        "totalSales": _number(row["total_sales"]),
        "updatedAt": row["updated_at"].isoformat(),
    }


LIST_SQL = """
select c.*,
       phone.phone as primary_phone,
       coalesce(sales.order_count, 0) as order_count,
       coalesce(sales.average_order, 0) as average_order,
       coalesce(sales.total_sales, 0) as total_sales
from customers c
left join lateral (
  select p.phone from customer_phone_numbers p
  where p.customer_id = c.id
  order by p.is_primary desc, p.created_at, p.phone limit 1
) phone on true
left join lateral (
  select count(*) as order_count, avg(s.amount) as average_order, sum(s.amount) as total_sales
  from customer_sales s where s.customer_id = c.id
) sales on true
where c.workspace_id = $1
  and ($2 = '' or c.name ilike '%' || $2 || '%'
       or coalesce(c.email, '') ilike '%' || $2 || '%'
       or coalesce(c.company_name, '') ilike '%' || $2 || '%'
       or exists (select 1 from customer_phone_numbers p where p.customer_id = c.id and p.phone like '%' || regexp_replace($2, '[^0-9]', '', 'g') || '%'))
order by c.updated_at desc, c.name
limit $3 offset $4
"""


@router.get("")
async def list_customers(
    search: str = Query(default="", max_length=100),
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    user: dict = Depends(require_user),
):
    workspace_id = _workspace(user)
    rows = await get_store().pool.fetch(LIST_SQL, workspace_id, search.strip(), limit + 1, offset)
    return {"customers": [_summary(row) for row in rows[:limit]], "hasMore": len(rows) > limit}


async def _replace_phones(db, workspace_id: str, customer_id: UUID, phones: list[PhoneInput]) -> None:
    normalized = []
    seen = set()
    for item in phones:
        phone = _phone(item.phone)
        if phone in seen:
            continue
        seen.add(phone)
        normalized.append((phone, item.label.strip() or "Mobile"))
    await db.execute("delete from customer_phone_numbers where customer_id = $1", customer_id)
    if normalized:
        try:
            await db.executemany(
                """insert into customer_phone_numbers (id, workspace_id, customer_id, phone, label, is_primary)
                   values ($1,$2,$3,$4,$5,$6)""",
                [(uuid4(), workspace_id, customer_id, phone, label, index == 0) for index, (phone, label) in enumerate(normalized)],
            )
        except Exception as error:
            raise HTTPException(409, "A phone number already belongs to another customer.") from error


async def _write_customer(db, customer_id: UUID, workspace_id: str, body: CustomerInput, *, create: bool) -> None:
    values = (
        body.name.strip(), str(body.profilePictureUrl) if body.profilePictureUrl else None,
        _clean(body.email), _clean(body.companyName), body.customerType.strip(), _tags(body.tags),
        body.dateOfBirth, _clean(body.city), _clean(body.country), _clean(body.notes),
        _clean(body.erpId), body.source.strip().lower(),
    )
    try:
        if create:
            await db.execute(
                """insert into customers (
                     id, workspace_id, name, profile_picture_url, email, company_name, customer_type,
                     tags, date_of_birth, city, country, notes, erp_id, source
                   ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)""",
                customer_id, workspace_id, *values,
            )
        else:
            changed = await db.execute(
                """update customers set
                     name=$3, profile_picture_url=$4, email=$5, company_name=$6, customer_type=$7,
                     tags=$8, date_of_birth=$9, city=$10, country=$11, notes=$12, erp_id=$13,
                     source=$14, updated_at=now()
                   where id=$1 and workspace_id=$2""",
                customer_id, workspace_id, *values,
            )
            if changed == "UPDATE 0":
                raise HTTPException(404, "Customer not found.")
    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(409, "This ERP customer ID is already in use.") from error
    await _replace_phones(db, workspace_id, customer_id, body.phones)


@router.post("", status_code=201)
async def create_customer(body: CustomerInput, user: dict = Depends(require_user)):
    workspace_id = _workspace(user)
    customer_id = uuid4()
    async with get_store().pool.acquire() as db, db.transaction():
        await _write_customer(db, customer_id, workspace_id, body, create=True)
    return {"id": customer_id}


@router.put("/{customer_id}")
async def update_customer(customer_id: UUID, body: CustomerInput, user: dict = Depends(require_user)):
    workspace_id = _workspace(user)
    async with get_store().pool.acquire() as db, db.transaction():
        await _write_customer(db, customer_id, workspace_id, body, create=False)
    return {"id": customer_id}


@router.patch("/{customer_id}")
async def patch_customer(customer_id: UUID, body: ProfilePatch, user: dict = Depends(require_user)):
    workspace = _workspace(user)
    db = get_store().pool
    changes = body.model_dump(exclude_unset=True)
    if not changes:
        raise HTTPException(400, "No profile changes supplied.")
    if "customerType" in changes:
        name = body.customerType.strip()
        if name and not await db.fetchval(
            "select 1 from customer_types where workspace_id=$1 and name=$2", workspace, name
        ):
            raise HTTPException(400, "Choose an existing customer type.")
        changes["customerType"] = name
    if "tags" in changes:
        changes["tags"] = _tags(body.tags)

    # Only fields declared on ProfilePatch can be included in the update.
    columns = {"customerType": "customer_type", "dateOfBirth": "date_of_birth"}
    assignments = [f"{columns.get(key, key)}=${i}" for i, key in enumerate(changes, 3)]
    result = await db.execute(
        f"update customers set {', '.join(assignments)}, updated_at=now() where id=$1 and workspace_id=$2",
        customer_id, workspace, *changes.values(),
    )
    if result == "UPDATE 0":
        raise HTTPException(404, "Customer not found.")
    return changes


@router.get("/by-phone/{phone}")
async def customer_profile_by_phone(phone: str, user: dict = Depends(require_user)):
    workspace_id = _workspace(user)
    customer_id = await get_store().pool.fetchval(
        "select customer_id from customer_phone_numbers where workspace_id=$1 and phone=$2",
        workspace_id, _phone(phone),
    )
    if not customer_id:
        raise HTTPException(404, "Customer profile not found.")
    return await customer_profile(customer_id, user)


@router.get("/{customer_id}")
async def customer_profile(customer_id: UUID, user: dict = Depends(require_user)):
    workspace_id = _workspace(user)
    customer = await get_store().pool.fetchrow(
        "select * from customers where id=$1 and workspace_id=$2", customer_id, workspace_id,
    )
    if not customer:
        raise HTTPException(404, "Customer not found.")
    phones = await get_store().pool.fetch(
        "select id, phone, label, is_primary from customer_phone_numbers where customer_id=$1 order by is_primary desc, created_at", customer_id,
    )
    sales = await get_store().pool.fetch(
        """select id, erp_id, product_name, amount, currency, salesman_name, sold_at, notes
           from customer_sales where customer_id=$1 order by sold_at desc, created_at desc limit 100""", customer_id,
    )
    stats = await get_store().pool.fetchrow(
        """select count(*) as order_count, coalesce(sum(amount),0) as total_sales,
                  coalesce(avg(amount),0) as average_order, coalesce(max(amount),0) as highest_order,
                  coalesce(min(amount),0) as lowest_order, max(sold_at) as last_order_date
           from customer_sales where customer_id=$1""", customer_id,
    )
    phone_values = [row["phone"] for row in phones]
    conversations = []
    campaign = {"total": 0, "read": 0, "delivered": 0, "failed": 0}
    if phone_values:
        conversations = await get_store().pool.fetch(
            """select cv.phone_number_id, cv.contact_id, cv.contact_name, cv.last_message_body,
                      cv.last_message_direction, cv.last_message_at, cv.unread_count, cv.status
               from conversations cv
               join connections cn on cn.phone_number_id=cv.phone_number_id
               join companies co on co.id=cn.company_id
               where co.workspace_id=$1 and cv.contact_id=any($2::text[])
               order by cv.last_message_at desc limit 10""", workspace_id, phone_values,
        )
        campaign_row = await get_store().pool.fetchrow(
            """select count(*) as total,
                      count(*) filter (where r.status='read') as read,
                      count(*) filter (where r.status in ('delivered','read')) as delivered,
                      count(*) filter (where r.status in ('failed','unknown')) as failed
               from whatsapp_campaign_recipients r
               join whatsapp_campaigns c on c.id=r.campaign_id
               where c.workspace_id=$1 and r.phone=any($2::text[])""", workspace_id, phone_values,
        )
        campaign = {key: int(campaign_row[key] or 0) for key in campaign}
    return {
        "customer": {
            "id": str(customer["id"]), "name": customer["name"],
            "profilePictureUrl": customer["profile_picture_url"], "email": customer["email"],
            "companyName": customer["company_name"], "customerType": customer["customer_type"],
            "tags": list(customer["tags"] or []), "dateOfBirth": customer["date_of_birth"],
            "city": customer["city"], "country": customer["country"], "notes": customer["notes"],
            "erpId": customer["erp_id"], "source": customer["source"],
            "createdAt": customer["created_at"].isoformat(), "updatedAt": customer["updated_at"].isoformat(),
            "phones": [{"id": str(row["id"]), "phone": row["phone"], "label": row["label"], "isPrimary": row["is_primary"]} for row in phones],
        },
        "stats": {
            "orderCount": int(stats["order_count"] or 0), "totalSales": _number(stats["total_sales"]),
            "averageOrder": _number(stats["average_order"]), "highestOrder": _number(stats["highest_order"]),
            "lowestOrder": _number(stats["lowest_order"]), "lastOrderDate": stats["last_order_date"],
        },
        "sales": [
            {"id": str(row["id"]), "erpId": row["erp_id"], "productName": row["product_name"],
             "amount": _number(row["amount"]), "currency": row["currency"], "salesmanName": row["salesman_name"],
             "soldAt": row["sold_at"], "notes": row["notes"]}
            for row in sales
        ],
        "conversations": [
            {"phoneNumberId": row["phone_number_id"], "contactId": row["contact_id"],
             "contactName": row["contact_name"], "lastMessage": row["last_message_body"],
             "direction": row["last_message_direction"], "lastMessageAt": row["last_message_at"],
             "unreadCount": row["unread_count"], "status": row["status"]}
            for row in conversations
        ],
        "campaigns": campaign,
    }


@router.post("/{customer_id}/sales", status_code=201)
async def add_sale(customer_id: UUID, body: SaleInput, user: dict = Depends(require_user)):
    workspace_id = _workspace(user)
    exists = await get_store().pool.fetchval(
        "select exists(select 1 from customers where id=$1 and workspace_id=$2)", customer_id, workspace_id,
    )
    if not exists:
        raise HTTPException(404, "Customer not found.")
    sale_id = uuid4()
    try:
        await get_store().pool.execute(
            """insert into customer_sales (
                 id, workspace_id, customer_id, erp_id, product_name, amount, currency, salesman_name, sold_at, notes
               ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)""",
            sale_id, workspace_id, customer_id, _clean(body.erpId), body.productName.strip(), body.amount,
            body.currency.upper(), _clean(body.salesmanName), body.soldAt, _clean(body.notes),
        )
    except Exception as error:
        raise HTTPException(409, "This ERP sale ID is already in use.") from error
    await get_store().pool.execute("update customers set updated_at=now() where id=$1", customer_id)
    return {"id": sale_id}
