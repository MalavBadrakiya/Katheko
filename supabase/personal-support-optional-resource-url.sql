alter table public.katheko_support_entries
  drop constraint katheko_support_entries_check,
  add constraint katheko_support_entries_resource_url_check
  check (resource_url is null or (
    kind = 'resource' and char_length(resource_url) <= 2048
    and resource_url ~* '^https://[^[:space:]]+$'
  ));