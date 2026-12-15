begin;

create or replace function public.sync_crm_conversation_contact_name()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  update public.conversations
  set contact_name = case
        when trim(coalesce(new.name, '')) <> '' then new.name
        else public.conversations.contact_name
      end,
      updated_at = greatest(updated_at, new.timestamp)
  where phone_number_id = new.phone_number_id
    and contact_id = new.contact_id;
  return new;
end
$$;

-- Restore inbox names that still exist on previously deleted contact rows.
update public.conversations as conversation
set contact_name = contact.name,
    updated_at = greatest(conversation.updated_at, contact.timestamp)
from public.contacts as contact
where conversation.phone_number_id = contact.phone_number_id
  and conversation.contact_id = contact.contact_id
  and trim(contact.name) <> ''
  and conversation.contact_name is distinct from contact.name;

commit;
