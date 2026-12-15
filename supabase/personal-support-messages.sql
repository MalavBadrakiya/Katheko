-- Apply after the Personal Support migrations. This file is for staging review.
begin;

create table katheko_support_private.messages (
  id bigint generated always as identity primary key,
  client_id uuid not null references public.katheko_support_access(user_id) on delete cascade,
  from_owner boolean not null,
  message_key uuid not null,
  body text not null check (char_length(btrim(body)) between 1 and 2000),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  unique (client_id, from_owner, message_key)
);
create index support_message_thread on katheko_support_private.messages (client_id, id desc);

create table katheko_support_private.message_reads (
  client_id uuid not null references public.katheko_support_access(user_id) on delete cascade,
  is_owner boolean not null,
  seen_through bigint not null,
  primary key (client_id, is_owner)
);
alter table katheko_support_private.messages enable row level security;
alter table katheko_support_private.message_reads enable row level security;
revoke all on katheko_support_private.messages, katheko_support_private.message_reads
  from public, anon, authenticated;

create function katheko_support_private.message_api(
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
begin
  if caller is null then
    raise exception 'Sign in required.' using errcode = '42501';
  end if;

  if operation = 'status' then
    select pg_catalog.jsonb_build_object(
      'owner', viewer_is_owner,
      'threads', coalesce(pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'id', a.user_id,
          'name', case when viewer_is_owner then coalesce(nullif(p.display_name, ''), u.email) else 'Malav' end,
          'unread', exists (
            select 1 from katheko_support_private.messages m
            where m.client_id = a.user_id and m.from_owner <> viewer_is_owner
              and m.id > coalesce(r.seen_through, 0)
          )
        ) order by coalesce(p.display_name, u.email), a.user_id
      ), '[]'::jsonb)
    ) into result from public.katheko_support_access a
      join auth.users u on u.id = a.user_id
      left join public.profiles p on p.id = a.user_id
      left join katheko_support_private.message_reads r
        on r.client_id = a.user_id and r.is_owner = viewer_is_owner
    where a.active and (viewer_is_owner or a.user_id = caller);
    return result;
  end if;

  if not viewer_is_owner and requested_client is distinct from caller then
    raise exception 'Conversation unavailable.' using errcode = '42501';
  end if;
  -- Serialise changes to a thread with access revocation and with concurrent sends.
  perform 1 from public.katheko_support_access a
    where a.user_id = thread_id and a.active
    for update;
  if not found then
    raise exception 'Conversation unavailable.' using errcode = '42501';
  end if;

  case operation
    when 'read' then
      with page as (
        select id, from_owner, body, created_at
        from katheko_support_private.messages
        where client_id = thread_id and (before_id is null or id < before_id)
        order by id desc limit 50
      )
      select pg_catalog.jsonb_build_object(
        'messages', coalesce((select pg_catalog.jsonb_agg(to_jsonb(p) order by p.id) from page p), '[]'::jsonb),
        'older', exists (
          select 1 from katheko_support_private.messages old
          where old.client_id = thread_id and old.id < (select min(p.id) from page p)
        )
      ) into result;
      return result;
    when 'seen' then
      select m.id into delivered_through from katheko_support_private.messages m
        where m.client_id = thread_id and m.id = through_id;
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
      select id into inserted_id from katheko_support_private.messages
        where client_id = thread_id and from_owner = viewer_is_owner and message_key = request_key;
      if inserted_id is null then
        insert into katheko_support_private.messages (client_id, from_owner, message_key, body)
        values (thread_id, viewer_is_owner, request_key, btrim(message_body))
        returning id into inserted_id;
      end if;
      return pg_catalog.jsonb_build_object('id', inserted_id);
    else
      raise exception 'Unknown message operation.';
  end case;
end;
$$;

create function public.katheko_support_messages(
  operation text, client_id uuid default null, body text default null, message_key uuid default null,
  seen_through bigint default null, before_id bigint default null
) returns jsonb
language sql security invoker set search_path = ''
as $$
  select katheko_support_private.message_api(operation, client_id, body, message_key, seen_through, before_id);
$$;

revoke all on function katheko_support_private.message_api(text, uuid, text, uuid, bigint, bigint),
  public.katheko_support_messages(text, uuid, text, uuid, bigint, bigint) from public, anon, authenticated;
grant execute on function katheko_support_private.message_api(text, uuid, text, uuid, bigint, bigint),
  public.katheko_support_messages(text, uuid, text, uuid, bigint, bigint) to authenticated;

commit;
