create or replace function katheko_support_private.is_owner()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from auth.users u
    join katheko_support_private.owner_emails o on o.email = lower(u.email)
    where u.id = auth.uid()
      and u.confirmation_sent_at is not null
      and u.email_confirmed_at >= u.confirmation_sent_at
  );
$$;