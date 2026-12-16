begin;

create table if not exists public.customers (
  id uuid primary key,
  workspace_id text not null references public.workspaces(id) on delete cascade,
  erp_id text,
  name text not null,
  profile_picture_url text,
  email text,
  company_name text,
  customer_type text not null default 'customer',
  tags text[] not null default '{}',
  date_of_birth date,
  city text,
  country text,
  notes text,
  source text not null default 'manual',
  assigned_user_id text references public.crm_users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists customers_workspace_erp_id_idx
on public.customers (workspace_id, erp_id)
where erp_id is not null and erp_id <> '';

create index if not exists customers_workspace_name_idx
on public.customers (workspace_id, lower(name), updated_at desc);

create table if not exists public.customer_phone_numbers (
  id uuid primary key,
  workspace_id text not null references public.workspaces(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  phone text not null check (phone ~ '^[1-9][0-9]{6,14}$'),
  label text not null default 'Mobile',
  is_primary boolean not null default false,
  created_at timestamptz not null default now(),
  unique (workspace_id, phone),
  unique (customer_id, phone)
);

create index if not exists customer_phone_numbers_customer_idx
on public.customer_phone_numbers (customer_id, is_primary desc, created_at);

create table if not exists public.customer_sales (
  id uuid primary key,
  workspace_id text not null references public.workspaces(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  erp_id text,
  product_name text not null,
  amount numeric(14,2) not null check (amount >= 0),
  currency text not null default 'PKR' check (currency ~ '^[A-Z]{3}$'),
  salesman_name text,
  sold_at date not null,
  notes text,
  created_at timestamptz not null default now()
);

create unique index if not exists customer_sales_workspace_erp_id_idx
on public.customer_sales (workspace_id, erp_id)
where erp_id is not null and erp_id <> '';

create index if not exists customer_sales_customer_date_idx
on public.customer_sales (customer_id, sold_at desc, created_at desc);

-- Seed profiles for people who already have an inbox conversation. One person
-- becomes one workspace customer even if they chatted with multiple channels.
insert into public.customers (id, workspace_id, name, source, created_at, updated_at)
select md5(company.workspace_id || ':' || conversation.contact_id)::uuid,
       company.workspace_id,
       max(conversation.contact_name),
       'whatsapp',
       to_timestamp(min(conversation.created_at) / 1000.0),
       to_timestamp(max(conversation.updated_at) / 1000.0)
from public.conversations conversation
join public.connections connection on connection.phone_number_id = conversation.phone_number_id
join public.companies company on company.id = connection.company_id
group by company.workspace_id, conversation.contact_id
on conflict (id) do nothing;

insert into public.customer_phone_numbers (id, workspace_id, customer_id, phone, label, is_primary)
select md5('phone:' || company.workspace_id || ':' || conversation.contact_id)::uuid,
       company.workspace_id,
       md5(company.workspace_id || ':' || conversation.contact_id)::uuid,
       conversation.contact_id,
       'WhatsApp',
       true
from public.conversations conversation
join public.connections connection on connection.phone_number_id = conversation.phone_number_id
join public.companies company on company.id = connection.company_id
group by company.workspace_id, conversation.contact_id
on conflict (workspace_id, phone) do nothing;

create or replace function public.ensure_crm_customer_from_conversation()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_workspace_id text;
  v_customer_id uuid;
begin
  select company.workspace_id into v_workspace_id
  from public.connections connection
  join public.companies company on company.id = connection.company_id
  where connection.phone_number_id = new.phone_number_id;

  if v_workspace_id is null then
    return new;
  end if;

  select customer_id into v_customer_id
  from public.customer_phone_numbers
  where workspace_id = v_workspace_id and phone = new.contact_id;

  if v_customer_id is null then
    v_customer_id := md5(v_workspace_id || ':' || new.contact_id)::uuid;
    insert into public.customers (id, workspace_id, name, source)
    values (v_customer_id, v_workspace_id, coalesce(new.contact_name, ''), 'whatsapp')
    on conflict (id) do update
    set name = case when excluded.name <> '' then excluded.name else public.customers.name end,
        updated_at = now();

    insert into public.customer_phone_numbers (id, workspace_id, customer_id, phone, label, is_primary)
    values (md5('phone:' || v_workspace_id || ':' || new.contact_id)::uuid,
            v_workspace_id, v_customer_id, new.contact_id, 'WhatsApp', true)
    on conflict (workspace_id, phone) do nothing;
  elsif coalesce(new.contact_name, '') <> '' then
    update public.customers
    set name = new.contact_name, updated_at = now()
    where id = v_customer_id and (name = '' or source = 'whatsapp');
  end if;
  return new;
end
$$;

drop trigger if exists conversations_ensure_customer on public.conversations;
create trigger conversations_ensure_customer
after insert or update of contact_name on public.conversations
for each row execute function public.ensure_crm_customer_from_conversation();

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.customers, public.customer_phone_numbers, public.customer_sales from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on table public.customers, public.customer_phone_numbers, public.customer_sales from authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select, insert, update, delete on table public.customers, public.customer_phone_numbers, public.customer_sales to service_role;
  end if;
end
$$;

commit;
