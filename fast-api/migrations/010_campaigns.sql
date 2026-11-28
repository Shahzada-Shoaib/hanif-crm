begin;

create table public.whatsapp_campaigns (
  id uuid primary key,
  workspace_id text not null references public.workspaces(id) on delete cascade,
  company_id text not null references public.companies(id) on delete cascade,
  created_by text references public.crm_users(id) on delete set null,
  phone_number_id text not null,
  waba_id text not null,
  template_id text not null,
  template_name text not null,
  template_language text not null,
  template_version text not null,
  created_at timestamptz not null default now(),
  queued_at timestamptz
);

create table public.whatsapp_campaign_recipients (
  id uuid primary key,
  campaign_id uuid not null references public.whatsapp_campaigns(id) on delete cascade,
  row_number integer not null,
  phone text not null,
  components jsonb not null,
  status text not null default 'queued' check (status in (
    'queued', 'sending', 'accepted', 'sent', 'delivered', 'read', 'failed', 'unknown'
  )),
  updated_at timestamptz not null default now(),
  meta_message_id text,
  error text,
  unique (campaign_id, phone)
);

create index whatsapp_campaigns_workspace on public.whatsapp_campaigns (workspace_id, queued_at desc);
create index whatsapp_campaign_recipients_queue on public.whatsapp_campaign_recipients (campaign_id, row_number)
where status = 'queued';
create index whatsapp_campaign_recipients_message on public.whatsapp_campaign_recipients (meta_message_id)
where meta_message_id is not null;

create table public.whatsapp_campaign_opt_outs (
  company_id text not null references public.companies(id) on delete cascade,
  phone text not null,
  primary key (company_id, phone)
);

commit;
