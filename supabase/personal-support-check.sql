begin;
insert into auth.users (id, email, email_confirmed_at, confirmation_sent_at) values
  ('b1b8a5e4-1b97-4dc9-8f34-892ac3137e01','support-owner-check@example.invalid', now(), now() - interval '1 minute'),
  ('b1b8a5e4-1b97-4dc9-8f34-892ac3137e02','support-member-check@example.invalid', now(), now() - interval '1 minute'),
  ('b1b8a5e4-1b97-4dc9-8f34-892ac3137e03','support-other-check@example.invalid', now(), now() - interval '1 minute'),
  ('b1b8a5e4-1b97-4dc9-8f34-892ac3137e04','support-unconfirmed-check@example.invalid', null, now()),
  ('b1b8a5e4-1b97-4dc9-8f34-892ac3137e05','support-autoconfirmed-check@example.invalid', now(), null);
insert into katheko_support_private.owner_emails values
  ('support-owner-check@example.invalid'), ('support-unconfirmed-check@example.invalid'), ('support-autoconfirmed-check@example.invalid');

set local role authenticated;
select set_config('request.jwt.claim.sub','b1b8a5e4-1b97-4dc9-8f34-892ac3137e04',true);
do $$
begin
  if public.katheko_support_is_owner() then raise exception 'Unconfirmed owner'; end if;
end;
$$;

select set_config('request.jwt.claim.sub','b1b8a5e4-1b97-4dc9-8f34-892ac3137e05',true);
do $$
begin
  if public.katheko_support_is_owner() then raise exception 'Owner without email challenge'; end if;
end;
$$;

select set_config('request.jwt.claim.sub','b1b8a5e4-1b97-4dc9-8f34-892ac3137e01',true);
do $$
begin
  if not public.katheko_support_is_owner() then raise exception 'Owner missing'; end if;
  if public.katheko_support_find_client('  SUPPORT-MEMBER-CHECK@example.invalid  ') <>
    'b1b8a5e4-1b97-4dc9-8f34-892ac3137e02'::uuid then raise exception 'Lookup mismatch'; end if;
end;
$$;
select public.katheko_support_set_access('b1b8a5e4-1b97-4dc9-8f34-892ac3137e02',true);
insert into public.katheko_support_entries (user_id,kind,title,body,resource_url) values
  ('b1b8a5e4-1b97-4dc9-8f34-892ac3137e02','reflection','Review','Example note',null),
  ('b1b8a5e4-1b97-4dc9-8f34-892ac3137e02','resource','Reading','Example resource','https://example.invalid/');

select set_config('request.jwt.claim.sub','b1b8a5e4-1b97-4dc9-8f34-892ac3137e02',true);
do $$
begin
  if not (public.katheko_support_read()->>'active')::boolean
   or jsonb_array_length(public.katheko_support_read()->'entries') <> 2 then
    raise exception 'Member content unavailable';
  end if;
  begin
    insert into public.katheko_support_entries (user_id,kind,title,body)
    values (auth.uid(),'reflection','Unexpected','Example note');
    raise exception 'Non-owner published';
  exception when insufficient_privilege then null;
  end;
end;
$$;

select set_config('request.jwt.claim.sub','b1b8a5e4-1b97-4dc9-8f34-892ac3137e03',true);
do $$
begin
  if public.katheko_support_read() <> '{"active":false,"entries":[]}'::jsonb
    or exists (select 1 from public.katheko_support_entries) then
    raise exception 'Other account can see private data';
  end if;
  begin
    perform public.katheko_support_find_client('support-member-check@example.invalid');
    raise exception 'Non-owner could look up a client';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.katheko_support_set_access(auth.uid(),true);
    raise exception 'Non-owner could grant access';
  exception when insufficient_privilege then null;
  end;
end;
$$;

select set_config('request.jwt.claim.sub','b1b8a5e4-1b97-4dc9-8f34-892ac3137e01',true);
select public.katheko_support_set_access('b1b8a5e4-1b97-4dc9-8f34-892ac3137e02',false);
select set_config('request.jwt.claim.sub','b1b8a5e4-1b97-4dc9-8f34-892ac3137e02',true);
do $$
begin
  if public.katheko_support_read() <> '{"active":false,"entries":[]}'::jsonb then
    raise exception 'Revoked account kept access';
  end if;
end;
$$;
reset role;
set local role anon;
do $$
begin
  if has_function_privilege('public.katheko_support_read()', 'execute')
    or has_table_privilege('public.katheko_support_entries', 'select') then
    raise exception 'Anonymous access exists';
  end if;
end;
$$;
rollback;