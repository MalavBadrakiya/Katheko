-- Apply after the Personal Support chat retention migrations.
begin;

create table katheko_support_private.owner_habit_shares (
  client_id uuid not null references auth.users(id) on delete cascade,
  habit_id text not null,
  primary key (client_id, habit_id)
);
create table katheko_support_private.owner_drafts (
  id uuid primary key,
  client_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('reflection', 'resource')),
  title text not null check (char_length(btrim(title)) between 1 and 120),
  body text not null check (char_length(btrim(body)) between 1 and 5000),
  resource_url text check (resource_url is null
    or (kind = 'resource' and char_length(resource_url) <= 2048 and resource_url ~* '^https://[^[:space:]]+$')),
  updated_at timestamptz not null default now(),
  published_entry_id uuid references public.katheko_support_entries(id) on delete cascade
);
create index owner_drafts_by_client on katheko_support_private.owner_drafts(client_id, updated_at desc);
alter table katheko_support_private.owner_habit_shares enable row level security;
alter table katheko_support_private.owner_drafts enable row level security;
revoke all on katheko_support_private.owner_habit_shares, katheko_support_private.owner_drafts from public, anon, authenticated;

create function katheko_support_private.verified_account(account uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from auth.users
    where id = account and not is_anonymous and email_confirmed_at is not null
  );
$$;

create function katheko_support_private.owner_sharing(habit text, enabled boolean)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  caller uuid := auth.uid();
begin
  if not katheko_support_private.verified_account(caller) then
    raise exception 'Verified account required.' using errcode = '42501';
  end if;
  if enabled then
    if not exists (
      select 1 from public.user_state s
      cross join lateral pg_catalog.jsonb_array_elements(
        case when jsonb_typeof(s.data->'habits') = 'array' then s.data->'habits' else '[]'::jsonb end
      ) h
      where s.user_id = caller and h->>'id' = habit
    ) then raise exception 'Habit not found.'; end if;
    insert into katheko_support_private.owner_habit_shares values (caller, habit)
      on conflict do nothing;
  elsif enabled is false then
    delete from katheko_support_private.owner_habit_shares where client_id = caller and habit_id = habit;
  end if;
  return coalesce((
    select jsonb_agg(habit_id) from katheko_support_private.owner_habit_shares where client_id = caller
  ), '[]'::jsonb);
end;
$$;

create function katheko_support_private.owner_workspace(operation text, account uuid, options jsonb)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  row_data record;
  draft katheko_support_private.owner_drafts;
  published_id uuid;
  draft_id uuid;
  member_timezone text;
  member_today text;
  search_text text := lower(left(btrim(coalesce(options->>'search', '')), 254));
  page_offset integer := greatest(0, least(1000000, coalesce((options->>'offset')::integer, 0)));
begin
  if not katheko_support_private.is_owner() then
    raise exception 'Owner access required.' using errcode = '42501';
  end if;
  draft_id := (options->>'draft_id')::uuid;
  if operation = 'accounts' then
    return (
      select coalesce(jsonb_agg(to_jsonb(member)), '[]'::jsonb)
      from (
        select u.id, u.email, coalesce(nullif(p.display_name, ''), u.email, 'Account') as name,
          (u.email_confirmed_at is not null) as verified, coalesce(a.active, false) as support_active,
          exists (select 1 from katheko_support_private.messages m
                  where m.client_id = u.id and not m.from_owner and m.id > coalesce(r.seen_through, 0)
                    and (m.expires_at is null or m.expires_at > statement_timestamp())) as unread
        from auth.users u
        left join public.profiles p on p.id = u.id
        left join public.katheko_support_access a on a.user_id = u.id
        left join katheko_support_private.message_reads r on r.client_id = u.id and r.is_owner
        where u.id <> caller and not u.is_anonymous
          and (search_text = '' or strpos(lower(coalesce(u.email, '')), search_text) > 0
            or strpos(lower(coalesce(p.display_name, '')), search_text) > 0)
        order by lower(coalesce(nullif(p.display_name, ''), u.email, '')), u.id
        limit 50 offset page_offset
      ) member
    );
  end if;
  select u.id, u.email, coalesce(nullif(p.display_name, ''), u.email, 'Account') as name,
    (u.email_confirmed_at is not null) as verified, coalesce(a.active, false) as support_active
  into row_data
  from auth.users u
  left join public.profiles p on p.id = u.id
  left join public.katheko_support_access a on a.user_id = u.id
  where u.id = account and not u.is_anonymous and u.id <> caller;
  if not found then raise exception 'Account unavailable.'; end if;

  case operation
    when 'client' then
      select n.name into member_timezone from public.user_state s join pg_catalog.pg_timezone_names n
        on n.name = s.data->>'timezone' where s.user_id = account;
      member_timezone := coalesce(member_timezone, 'Europe/London');
      member_today := (statement_timestamp() at time zone member_timezone)::date::text;
      return to_jsonb(row_data) || jsonb_build_object(
        'timezone', member_timezone,
        'habits', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', h->'id', 'title', h->'title', 'symbol', h->'symbol', 'type', h->'type',
            'weeklyTarget', h->'weeklyTarget', 'targetHistory', h->'targetHistory',
            'startDate', h->'startDate', 'archived', h->'archived', 'archivedAt', h->'archivedAt',
            'logs', coalesce((
              select jsonb_object_agg(day, logged)
              from pg_catalog.jsonb_each(
                case when jsonb_typeof(h->'logs') = 'object' then h->'logs' else '{}'::jsonb end
              ) as l(day, logged)
              where day ~ '^\d{4}-\d{2}-\d{2}$' and day <= member_today and jsonb_typeof(logged) = 'boolean'
            ), '{}'::jsonb)
          ) order by h->>'title', h->>'id')
          from public.user_state s
          cross join lateral pg_catalog.jsonb_array_elements(
            case when jsonb_typeof(s.data->'habits') = 'array' then s.data->'habits' else '[]'::jsonb end
          ) h
          join katheko_support_private.owner_habit_shares share
            on share.client_id = s.user_id and share.habit_id = h->>'id'
          where s.user_id = account and row_data.verified
        ), '[]'::jsonb),
        'drafts', coalesce((
          select jsonb_agg(to_jsonb(d) - 'client_id' - 'published_entry_id' order by d.updated_at desc)
          from katheko_support_private.owner_drafts d where d.client_id = account and d.published_entry_id is null
        ), '[]'::jsonb),
        'published', coalesce((
          select jsonb_agg(to_jsonb(e) - 'user_id' order by e.created_at desc)
          from public.katheko_support_entries e where e.user_id = account
        ), '[]'::jsonb)
      );
    when 'save_draft' then
      insert into katheko_support_private.owner_drafts as d (id, client_id, kind, title, body, resource_url)
      values (draft_id, account, options->>'kind', btrim(options->>'title'), btrim(options->>'body'),
        nullif(btrim(options->>'resource_url'), ''))
      on conflict (id) do update set kind = excluded.kind, title = excluded.title, body = excluded.body,
        resource_url = excluded.resource_url, updated_at = statement_timestamp()
        where d.client_id = account and d.published_entry_id is null;
      if not found then raise exception 'Draft unavailable.'; end if;
      return jsonb_build_object('id', draft_id);
    when 'publish' then
      select * into draft from katheko_support_private.owner_drafts
        where id = draft_id and client_id = account for update;
      if not found then raise exception 'Draft unavailable.'; end if;
      if draft.published_entry_id is not null then
        return jsonb_build_object('id', draft.published_entry_id);
      end if;
      perform 1 from public.katheko_support_access where user_id = account and active for share;
      if not row_data.verified or not found then raise exception 'Active Personal Support is required to publish.'; end if;
      insert into public.katheko_support_entries (user_id, kind, title, body, resource_url)
      values (account, draft.kind, draft.title, draft.body, draft.resource_url) returning id into published_id;
      update katheko_support_private.owner_drafts set published_entry_id = published_id where id = draft_id;
      return jsonb_build_object('id', published_id);
    when 'discard_draft' then
      delete from katheko_support_private.owner_drafts where id = draft_id and client_id = account and published_entry_id is null;
      return '{}'::jsonb;
    else
      raise exception 'Unknown workspace operation.';
  end case;
end;
$$;

create function public.katheko_owner_workspace(operation text, account uuid default null, options jsonb default '{}'::jsonb)
returns jsonb language sql security invoker set search_path = ''
as $$ select katheko_support_private.owner_workspace(operation, account, options); $$;

create function public.katheko_owner_sharing(habit text default null, enabled boolean default null)
returns jsonb language sql security invoker set search_path = ''
as $$ select katheko_support_private.owner_sharing(habit, enabled); $$;

revoke all on function katheko_support_private.verified_account(uuid),
  katheko_support_private.owner_workspace(text, uuid, jsonb), katheko_support_private.owner_sharing(text, boolean),
  public.katheko_owner_workspace(text, uuid, jsonb), public.katheko_owner_sharing(text, boolean) from public, anon, authenticated;
grant execute on function katheko_support_private.owner_workspace(text, uuid, jsonb),
  katheko_support_private.owner_sharing(text, boolean), public.katheko_owner_workspace(text, uuid, jsonb),
  public.katheko_owner_sharing(text, boolean) to authenticated;

-- A conversation belongs to a registered account. Premium status only governs coaching content.
alter table katheko_support_private.messages
  add column is_support boolean not null default true,
  add column expires_at timestamptz,
  drop constraint messages_client_id_fkey,
  add foreign key (client_id) references auth.users(id) on delete cascade;
alter table katheko_support_private.message_reads
  drop constraint message_reads_client_id_fkey,
  add foreign key (client_id) references auth.users(id) on delete cascade;

update katheko_support_private.messages m
set expires_at = a.support_ended_at + interval '90 days'
from public.katheko_support_access a
where a.user_id = m.client_id and not a.active and a.support_ended_at is not null;

create index support_messages_expiry on katheko_support_private.messages(expires_at)
  where expires_at is not null;

create or replace function katheko_support_private.track_support_end()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if not new.active then new.support_ended_at := clock_timestamp(); end if;
  elsif old.active and not new.active then
    new.support_ended_at := clock_timestamp();
    new.chat_purged_at := null;
    update katheko_support_private.messages
      set expires_at = new.support_ended_at + interval '90 days'
      where client_id = new.user_id and is_support and expires_at is null;
  elsif not old.active and new.active then
    new.support_ended_at := null;
    new.chat_purged_at := null;
  end if;
  return new;
end;
$$;

create or replace function katheko_support_private.purge_expired_support_chats()
returns integer language plpgsql set search_path = ''
as $$
declare purged integer;
begin
  delete from katheko_support_private.messages m where m.id in (
    select id from katheko_support_private.messages
    where expires_at <= statement_timestamp() order by expires_at limit 1000 for update skip locked
  );
  get diagnostics purged = row_count;
  return purged;
end;
$$;

create or replace function katheko_support_private.message_api(
  operation text, requested_client uuid, message_body text, request_key uuid, through_id bigint, before_id bigint
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  viewer_is_owner boolean := katheko_support_private.is_owner();
  thread_id uuid := case when viewer_is_owner then requested_client else caller end;
  result jsonb;
  delivered_through bigint;
  inserted_id bigint;
  providing_support boolean;
begin
  if not katheko_support_private.verified_account(caller) then
    raise exception 'Verified account required.' using errcode = '42501';
  end if;

  if operation = 'status' then
    if not viewer_is_owner then
      return jsonb_build_object('owner', false, 'threads', jsonb_build_array(jsonb_build_object(
        'id', caller, 'name', 'Malav', 'unread', exists (
          select 1 from katheko_support_private.messages m
          left join katheko_support_private.message_reads r on r.client_id = m.client_id and not r.is_owner
          where m.client_id = caller and m.from_owner and m.id > coalesce(r.seen_through, 0)
            and (m.expires_at is null or m.expires_at > statement_timestamp())
        )
      )));
    end if;
    return jsonb_build_object('owner', true, 'threads', coalesce((
      select jsonb_agg(to_jsonb(thread) - 'latest_id' order by unread desc, latest_id desc)
      from (
        select u.id, coalesce(nullif(p.display_name, ''), u.email, 'Account') as name,
          max(m.id) as latest_id, bool_or(not m.from_owner and m.id > coalesce(r.seen_through, 0)) as unread
        from katheko_support_private.messages m
        join auth.users u on u.id = m.client_id and u.email_confirmed_at is not null and not u.is_anonymous
        left join public.profiles p on p.id = u.id
        left join katheko_support_private.message_reads r on r.client_id = u.id and r.is_owner
        where m.expires_at is null or m.expires_at > statement_timestamp()
        group by u.id, p.display_name, r.seen_through
        order by unread desc, latest_id desc limit 100
      ) thread
    ), '[]'::jsonb));
  end if;

  if (not viewer_is_owner and requested_client is distinct from caller)
    or (viewer_is_owner and requested_client = caller)
    or not katheko_support_private.verified_account(thread_id) then
    raise exception 'Conversation unavailable.' using errcode = '42501';
  end if;

  case operation
    when 'read' then
      with page as (
        select id, from_owner, body, created_at
        from katheko_support_private.messages
        where client_id = thread_id and (before_id is null or id < before_id)
          and (expires_at is null or expires_at > statement_timestamp())
        order by id desc limit 50
      )
      select jsonb_build_object(
        'messages', coalesce((select jsonb_agg(to_jsonb(p) order by p.id) from page p), '[]'::jsonb),
        'older', exists (select 1 from katheko_support_private.messages m
          where client_id = thread_id and id < (select min(id) from page)
            and (expires_at is null or expires_at > statement_timestamp()))
      ) into result;
      return result;
    when 'seen' then
      select id into delivered_through from katheko_support_private.messages
        where client_id = thread_id and id = through_id and (expires_at is null or expires_at > statement_timestamp());
      if delivered_through is not null then
        insert into katheko_support_private.message_reads as r (client_id, is_owner, seen_through)
        values (thread_id, viewer_is_owner, delivered_through)
        on conflict (client_id, is_owner) do update
          set seen_through = greatest(excluded.seen_through, r.seen_through);
      end if;
      return '{}'::jsonb;
    when 'send' then
      if request_key is null or message_body is null or char_length(btrim(message_body)) not between 1 and 2000 then
        raise exception 'Enter a message of up to 2,000 characters.';
      end if;
      -- Serialise sends for this thread. Lock the access row so ending paid support
      -- also sees messages sent immediately before the end.
      perform pg_advisory_xact_lock(hashtextextended('katheko-contact:' || thread_id::text, 0));
      select active into providing_support from public.katheko_support_access where user_id = thread_id for share;
      select id into inserted_id from katheko_support_private.messages
        where client_id = thread_id and from_owner = viewer_is_owner and message_key = request_key;
      if inserted_id is null then
        if not viewer_is_owner and (
          select count(*) from katheko_support_private.messages
          where client_id = thread_id and not from_owner and created_at > statement_timestamp() - interval '1 minute'
        ) >= 30 then raise exception 'Please wait a minute before sending another message.'; end if;
        insert into katheko_support_private.messages (client_id, from_owner, message_key, body, is_support)
        values (thread_id, viewer_is_owner, request_key, btrim(message_body), coalesce(providing_support, false))
        returning id into inserted_id;
      end if;
      return jsonb_build_object('id', inserted_id);
    else
      raise exception 'Unknown message operation.';
  end case;
end;
$$;

create or replace function katheko_support_private.set_push_device(token text, apns_environment text, enabled boolean)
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
    if not katheko_support_private.verified_account(caller) then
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

create or replace function katheko_support_private.claim_push()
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
    left join katheko_support_private.message_reads r on r.client_id = m.client_id and r.is_owner <> m.from_owner
    where o.available_at <= pg_catalog.now() and o.attempts < 6 and d.account_id = o.recipient_id
      and (m.expires_at is null or m.expires_at > statement_timestamp())
      and katheko_support_private.verified_account(o.recipient_id)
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

commit;
