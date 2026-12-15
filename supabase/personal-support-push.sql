-- Apply after personal-support-messages.sql. Deploy and configure the sender separately.
begin;

create table katheko_support_private.push_devices (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references auth.users(id) on delete cascade,
  device_token text not null check (device_token ~ '^[0-9a-f]+$' and char_length(device_token) between 32 and 512),
  environment text not null check (environment in ('development', 'production')),
  updated_at timestamptz not null default clock_timestamp(),
  unique (device_token, environment)
);
create index support_push_devices_account on katheko_support_private.push_devices (account_id);

create table katheko_support_private.push_outbox (
  id uuid primary key default gen_random_uuid(),
  message_id bigint not null references katheko_support_private.messages(id) on delete cascade,
  device_id uuid not null references katheko_support_private.push_devices(id) on delete cascade,
  recipient_id uuid not null references auth.users(id) on delete cascade,
  available_at timestamptz not null default clock_timestamp(),
  created_at timestamptz not null default clock_timestamp(),
  attempts integer not null default 0,
  unique (message_id, device_id)
);
create index support_push_outbox_available on katheko_support_private.push_outbox (available_at);
alter table katheko_support_private.push_devices enable row level security;
alter table katheko_support_private.push_outbox enable row level security;
revoke all on katheko_support_private.push_devices, katheko_support_private.push_outbox from public, anon, authenticated;

create function katheko_support_private.set_push_device(token text, apns_environment text, enabled boolean)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  caller uuid := auth.uid();
begin
  if caller is null then raise exception 'Sign in required.' using errcode = '42501'; end if;
  if token is null or token !~ '^[0-9a-f]+$' or char_length(token) not between 32 and 512 or apns_environment is null or apns_environment not in ('development','production') then
    raise exception 'Invalid push device.';
  end if;
  if enabled then
    if not katheko_support_private.is_owner()
       and not exists (select 1 from public.katheko_support_access where user_id = caller and active) then
      return false;
    end if;
    insert into katheko_support_private.push_devices as d (account_id, device_token, environment)
      values (caller, token, apns_environment)
      on conflict (device_token, environment) do update
        set account_id = excluded.account_id, updated_at = pg_catalog.clock_timestamp()
        where d.account_id <> excluded.account_id or d.updated_at < pg_catalog.now() - interval '1 day';
  else
    delete from katheko_support_private.push_devices d
      where d.account_id = caller and d.device_token = token and d.environment = apns_environment;
  end if;
  return true;
end;
$$;

create function public.katheko_support_push_device(token text, apns_environment text, enabled boolean)
returns boolean
language sql security invoker set search_path = ''
as $$
  select katheko_support_private.set_push_device(token, apns_environment, enabled);
$$;

create function katheko_support_private.enqueue_message_push() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into katheko_support_private.push_outbox (message_id, device_id, recipient_id)
  select new.id, d.id, d.account_id
  from katheko_support_private.push_devices d
  where (new.from_owner and d.account_id = new.client_id)
    or (not new.from_owner and exists (
      select 1 from auth.users u
      join katheko_support_private.owner_emails o on o.email = lower(u.email)
      where u.id = d.account_id and u.id <> new.client_id and u.confirmation_sent_at is not null
        and u.email_confirmed_at >= u.confirmation_sent_at
    ));
  return new;
end;
$$;
create trigger support_enqueue_message_push after insert on katheko_support_private.messages
for each row execute function katheko_support_private.enqueue_message_push();

create function katheko_support_private.claim_push()
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  batch jsonb;
begin
  delete from katheko_support_private.push_outbox o
    where o.created_at < pg_catalog.now() - interval '1 day'
      or (o.attempts >= 6 and o.available_at < pg_catalog.now());

  with candidates as (
    select o.id
    from katheko_support_private.push_outbox o
    join katheko_support_private.push_devices d on d.id = o.device_id
    join katheko_support_private.messages m on m.id = o.message_id
    join public.katheko_support_access a on a.user_id = m.client_id and a.active
    left join katheko_support_private.message_reads r on r.client_id = m.client_id and r.is_owner <> m.from_owner
    where o.available_at <= pg_catalog.now() and o.attempts < 6 and d.account_id = o.recipient_id
      and coalesce(r.seen_through, 0) < m.id
      and (m.from_owner or exists (
        select 1 from auth.users u
        join katheko_support_private.owner_emails own on own.email = lower(u.email)
        where u.id = o.recipient_id and u.confirmation_sent_at is not null
          and u.email_confirmed_at >= u.confirmation_sent_at
      ))
    order by o.available_at, o.id
    for update of o skip locked limit 25
  ), claimed as (
    update katheko_support_private.push_outbox o
    set available_at = pg_catalog.now() + make_interval(mins => 2 * (o.attempts + 1)),
        attempts = o.attempts + 1
    from candidates c where o.id = c.id
    returning o.id, o.attempts, o.device_id
  )
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'id', c.id, 'attempt', c.attempts, 'token', d.device_token, 'environment', d.environment,
    'device_updated_at', d.updated_at
  )), '[]'::jsonb) into batch
    from claimed c join katheko_support_private.push_devices d on d.id = c.device_id;
  return batch;
end;
$$;

create function katheko_support_private.finish_push(job uuid, attempt integer, device_updated_at timestamptz, drop_device boolean)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  device uuid;
begin
  delete from katheko_support_private.push_outbox o
    where o.id = job and o.attempts = attempt returning o.device_id into device;
  if drop_device and device is not null then
    delete from katheko_support_private.push_devices d where d.id = device and d.updated_at = device_updated_at;
  end if;
end;
$$;

create function public.katheko_support_claim_push() returns jsonb
language sql security invoker set search_path = ''
as $$ select katheko_support_private.claim_push(); $$;

create function public.katheko_support_finish_push(job uuid, attempt integer, device_updated_at timestamptz, drop_device boolean)
returns void
language sql security invoker set search_path = ''
as $$ select katheko_support_private.finish_push(job, attempt, device_updated_at, drop_device); $$;

revoke all on function katheko_support_private.set_push_device(text,text,boolean),
  public.katheko_support_push_device(text,text,boolean), katheko_support_private.enqueue_message_push(),
  katheko_support_private.claim_push(), katheko_support_private.finish_push(uuid,integer,timestamptz,boolean),
  public.katheko_support_claim_push(), public.katheko_support_finish_push(uuid,integer,timestamptz,boolean)
from public, anon, authenticated;
grant execute on function katheko_support_private.set_push_device(text,text,boolean),
  public.katheko_support_push_device(text,text,boolean) to authenticated;
grant usage on schema katheko_support_private to service_role;
grant execute on function katheko_support_private.claim_push(),
  katheko_support_private.finish_push(uuid,integer,timestamptz,boolean),
  public.katheko_support_claim_push(), public.katheko_support_finish_push(uuid,integer,timestamptz,boolean)
to service_role;
commit;
