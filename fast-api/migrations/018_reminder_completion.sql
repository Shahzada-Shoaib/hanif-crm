alter table public.follow_up_reminders
  add column if not exists completed_at_by_user jsonb not null default '{}';
