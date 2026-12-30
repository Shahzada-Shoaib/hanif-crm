begin;

create table public.follow_up_reminders (
  id uuid primary key default gen_random_uuid(),
  workspace_id text not null references public.workspaces(id) on delete cascade,
  company_id text not null references public.companies(id) on delete cascade,
  phone_number_id text not null,
  contact text not null,
  note text not null,
  due_at timestamptz not null,
  creator_id text not null references public.crm_users(id),
  recipients text[] not null,
  dismissed text[] not null default '{}'
);

create index reminder_workspace_due on public.follow_up_reminders(workspace_id, due_at);
alter table public.follow_up_reminders enable row level security;

commit;
