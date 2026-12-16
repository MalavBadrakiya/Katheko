-- Use a short-lived, single-use request token in the pg_net transport.
begin;

create table katheko_support_private.push_dispatch_nonces (
  digest bytea primary key,
  expires_at timestamptz not null
);
alter table katheko_support_private.push_dispatch_nonces enable row level security;
revoke all on table katheko_support_private.push_dispatch_nonces from public, anon, authenticated;

create function katheko_support_private.dispatch_digest(supplied text)
returns bytea language sql stable set search_path = ''
as $$
  select sha256(convert_to(decrypted_secret || supplied, 'UTF8'))
  from vault.decrypted_secrets where name = 'katheko_push_dispatch';
$$;

create or replace function katheko_support_private.authorise_dispatch(supplied text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  delete from katheko_support_private.push_dispatch_nonces
    where digest = katheko_support_private.dispatch_digest(supplied)
      and expires_at > statement_timestamp();
  return found;
end;
$$;

create or replace function katheko_support_private.schedule_dispatch(function_url text, check_now boolean default false)
returns bigint language plpgsql set search_path = ''
as $$
declare
  nonce text;
begin
  delete from katheko_support_private.push_dispatch_nonces where expires_at <= statement_timestamp();

  if not check_now and not exists (
    select 1 from katheko_support_private.push_outbox
    where available_at <= statement_timestamp() and attempts < 6
  ) then return null; end if;

  nonce := gen_random_uuid()::text || gen_random_uuid()::text;
  insert into katheko_support_private.push_dispatch_nonces (digest, expires_at)
    values (katheko_support_private.dispatch_digest(nonce), statement_timestamp() + interval '2 minutes');

  return net.http_post(
    url := function_url,
    headers := jsonb_build_object('Content-Type', 'application/json', 'X-Katheko-Push-Secret', nonce),
    body := '{}'::jsonb,
    timeout_milliseconds := 25000
  );
end;
$$;

revoke all on function katheko_support_private.dispatch_digest(text) from public, anon, authenticated;
commit;
