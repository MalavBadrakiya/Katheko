-- Apply after owner-workspace.sql and deploy the matching Edge Function.
begin;

create extension if not exists pg_net with schema extensions;

-- Scheduler requests contain a scoped secret until pg_net dispatches them.
revoke all on table net.http_request_queue, net._http_response from public, anon, authenticated;

do $setup$
begin
  if not exists (select 1 from vault.secrets where name = 'katheko_push_dispatch') then
    perform vault.create_secret(gen_random_uuid()::text || gen_random_uuid()::text, 'katheko_push_dispatch',
      'Authenticates the private Kathēkō push scheduler');
  end if;
end;
$setup$;

create function katheko_support_private.authorise_dispatch(supplied text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select sha256(convert_to(decrypted_secret, 'UTF8')) = sha256(convert_to(supplied, 'UTF8'))
    from vault.decrypted_secrets
    where name = 'katheko_push_dispatch'
  ), false);
$$;

create function public.katheko_support_authorise_dispatch(supplied text)
returns boolean language sql security invoker set search_path = ''
as $$ select katheko_support_private.authorise_dispatch(supplied); $$;

-- Skips the outbound request when there is no work. A manual health check can
-- request a dispatch even when the queue is empty.
create function katheko_support_private.schedule_dispatch(function_url text, check_now boolean default false)
returns bigint language plpgsql set search_path = ''
as $$
declare
  dispatch_secret text;
begin
  if not check_now and not exists (
    select 1 from katheko_support_private.push_outbox
    where available_at <= statement_timestamp() and attempts < 6
  ) then return null; end if;

  select decrypted_secret into strict dispatch_secret from vault.decrypted_secrets where name = 'katheko_push_dispatch';
  return net.http_post(
    url := function_url,
    headers := jsonb_build_object('Content-Type', 'application/json', 'X-Katheko-Push-Secret', dispatch_secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 25000
  );
end;
$$;

revoke all on function katheko_support_private.authorise_dispatch(text),
  public.katheko_support_authorise_dispatch(text),
  katheko_support_private.schedule_dispatch(text, boolean)
from public, anon, authenticated;
grant execute on function katheko_support_private.authorise_dispatch(text),
  public.katheko_support_authorise_dispatch(text) to service_role;

create function katheko_support_private.claim_push_for(environments text[])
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
      and d.environment = any(environments)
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

create function public.katheko_support_claim_push_for(environments text[])
returns jsonb language sql security invoker set search_path = ''
as $$ select katheko_support_private.claim_push_for(environments); $$;

create or replace function katheko_support_private.claim_push()
returns jsonb language sql security definer set search_path = ''
as $$ select katheko_support_private.claim_push_for(array['development','production']); $$;

revoke all on function katheko_support_private.claim_push_for(text[]),
  public.katheko_support_claim_push_for(text[]) from public, anon, authenticated;
grant execute on function katheko_support_private.claim_push_for(text[]),
  public.katheko_support_claim_push_for(text[]) to service_role;

commit;
