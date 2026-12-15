-- Apply after the Personal Support messaging and push migrations.
begin;

alter table public.katheko_support_access
  add column support_ended_at timestamptz,
  add column chat_purged_at timestamptz;

-- Previous access records did not track when support ended.
update public.katheko_support_access
  set support_ended_at = pg_catalog.clock_timestamp()
  where not active;

create index support_pending_chat_retention on public.katheko_support_access (support_ended_at)
  where not active and chat_purged_at is null;

create function katheko_support_private.clear_support_chat(thread_id uuid)
returns void
language plpgsql set search_path = ''
as $$
begin
  delete from katheko_support_private.message_reads where client_id = thread_id;
  -- Message deletion also clears queued push notifications for the thread.
  delete from katheko_support_private.messages where client_id = thread_id;
end;
$$;

create function katheko_support_private.track_support_end()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if not new.active then
      new.support_ended_at := pg_catalog.clock_timestamp();
    end if;
  elsif old.active and not new.active then
    new.support_ended_at := pg_catalog.clock_timestamp();
    new.chat_purged_at := null;
  elsif not old.active and new.active then
    -- The daily job may not have run since this thread became eligible.
    if old.chat_purged_at is null
      and old.support_ended_at <= pg_catalog.clock_timestamp() - interval '90 days' then
      perform katheko_support_private.clear_support_chat(old.user_id);
    end if;
    new.support_ended_at := null;
    new.chat_purged_at := null;
  end if;
  return new;
end;
$$;

create trigger track_support_end
  before insert or update of active on public.katheko_support_access
  for each row execute function katheko_support_private.track_support_end();

create function katheko_support_private.purge_expired_support_chats()
returns integer
language plpgsql set search_path = ''
as $$
declare
  thread_id uuid;
  purged integer := 0;
begin
  for thread_id in
    select user_id from public.katheko_support_access
      where not active and chat_purged_at is null
        and support_ended_at <= pg_catalog.statement_timestamp() - interval '90 days'
      order by support_ended_at
      limit 250
      for update skip locked
  loop
    perform katheko_support_private.clear_support_chat(thread_id);
    update public.katheko_support_access set chat_purged_at = pg_catalog.statement_timestamp()
      where user_id = thread_id;
    purged := purged + 1;
  end loop;
  return purged;
end;
$$;

revoke all on function katheko_support_private.clear_support_chat(uuid),
  katheko_support_private.track_support_end(),
  katheko_support_private.purge_expired_support_chats() from public, anon, authenticated;

commit;
