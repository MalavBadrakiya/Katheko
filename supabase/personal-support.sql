begin;

create schema katheko_support_private;
revoke all on schema katheko_support_private from public, anon, authenticated;
grant usage on schema katheko_support_private to authenticated;

create table katheko_support_private.owner_emails (
  email text primary key check (email = lower(btrim(email)))
);
alter table katheko_support_private.owner_emails enable row level security;
revoke all on katheko_support_private.owner_emails from public, anon, authenticated;

create function katheko_support_private.is_owner()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from auth.users u
    join katheko_support_private.owner_emails o on o.email = lower(u.email)
    where u.id = auth.uid() and u.email_confirmed_at is not null
  );
$$;

create function public.katheko_support_is_owner()
returns boolean
language sql stable security invoker set search_path = ''
as $$
  select katheko_support_private.is_owner();
$$;

create table public.katheko_support_access (
  user_id uuid primary key references auth.users (id) on delete cascade,
  active boolean not null default true
);

create table public.katheko_support_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.katheko_support_access (user_id) on delete cascade,
  kind text not null check (kind in ('reflection', 'resource')),
  title text not null check (char_length(btrim(title)) between 1 and 120),
  body text not null check (char_length(btrim(body)) between 1 and 5000),
  resource_url text check (
    kind = 'resource' and char_length(resource_url) <= 2048
    and resource_url ~* '^https://[^[:space:]]+$'
  ),
  created_at timestamptz not null default now()
);
create index on public.katheko_support_entries (user_id, created_at desc, id desc);

alter table public.katheko_support_access enable row level security;
alter table public.katheko_support_entries enable row level security;

revoke all on public.katheko_support_access,
  public.katheko_support_entries from public, anon, authenticated;
grant select on public.katheko_support_access,
  public.katheko_support_entries to authenticated;
grant insert (user_id, active), update (active) on public.katheko_support_access to authenticated;
grant insert (user_id, kind, title, body, resource_url)
  on public.katheko_support_entries to authenticated;

create policy support_access_read on public.katheko_support_access
  for select to authenticated using (
    user_id = (select auth.uid()) or (select public.katheko_support_is_owner())
  );

create policy support_access_owner_insert on public.katheko_support_access
  for insert to authenticated with check ((select public.katheko_support_is_owner()));

create policy support_access_owner_update on public.katheko_support_access
  for update to authenticated
  using ((select public.katheko_support_is_owner()))
  with check ((select public.katheko_support_is_owner()));

create policy support_entries_read on public.katheko_support_entries
  for select to authenticated using (
    user_id = (select auth.uid()) and exists (
      select 1 from public.katheko_support_access a
      where a.user_id = katheko_support_entries.user_id and a.active
    )
  );

create policy support_entries_owner_publish on public.katheko_support_entries
  for insert to authenticated with check (
    (select public.katheko_support_is_owner()) and exists (
      select 1 from public.katheko_support_access a
      where a.user_id = katheko_support_entries.user_id and a.active
    )
  );

create function public.katheko_support_set_access(client_id uuid, enabled boolean)
returns void
language sql security invoker set search_path = ''
as $$
  insert into public.katheko_support_access (user_id, active)
  values (client_id, enabled)
  on conflict (user_id) do update set active = excluded.active;
$$;

create function public.katheko_support_read()
returns jsonb
language sql stable security invoker set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'active', exists (
      select 1 from public.katheko_support_access where user_id = auth.uid() and active
    ),
    'entries', coalesce((
      select pg_catalog.jsonb_agg(to_jsonb(entry) order by entry.created_at desc, entry.id desc)
      from (
        select id, kind, title, body, resource_url, created_at
        from public.katheko_support_entries
        where user_id = auth.uid()
      ) entry
    ), '[]'::jsonb)
  );
$$;

-- Privileged lookups stay in the non-exposed schema.
create function katheko_support_private.find_client(account_email text)
returns uuid
language plpgsql stable security definer set search_path = ''
as $$
declare
  client_id uuid;
begin
  if not katheko_support_private.is_owner() then
    raise exception 'Support owner access required.' using errcode = '42501';
  end if;
  select u.id into strict client_id
  from auth.users u
  where lower(u.email) = lower(btrim(account_email)) and u.email_confirmed_at is not null;
  return client_id;
exception
  when no_data_found or too_many_rows then
    raise exception 'No unique confirmed account matches that email.';
end;
$$;

create function public.katheko_support_find_client(account_email text)
returns uuid
language sql stable security invoker set search_path = ''
as $$
  select katheko_support_private.find_client(account_email);
$$;

revoke all on function public.katheko_support_read(), public.katheko_support_is_owner(),
  katheko_support_private.is_owner(),
  public.katheko_support_set_access(uuid, boolean), public.katheko_support_find_client(text),
  katheko_support_private.find_client(text)
  from public, anon, authenticated;
grant execute on function public.katheko_support_read(), public.katheko_support_is_owner(),
  katheko_support_private.is_owner(),
  public.katheko_support_set_access(uuid, boolean), public.katheko_support_find_client(text),
  katheko_support_private.find_client(text)
  to authenticated;

commit;

-- Seed the authorised, verified sign-in email separately in the production database.
