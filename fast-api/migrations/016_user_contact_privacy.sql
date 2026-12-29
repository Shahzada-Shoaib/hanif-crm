begin;

alter table public.crm_users
add column if not exists hide_contact_numbers boolean not null default false;

commit;
