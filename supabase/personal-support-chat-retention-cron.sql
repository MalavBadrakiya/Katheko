-- Schedule the database-side cleanup after applying personal-support-chat-retention.sql.
begin;

create extension if not exists pg_cron with schema pg_catalog;

select cron.schedule(
  'katheko-support-chat-retention',
  '25 3 * * *',
  'select katheko_support_private.purge_expired_support_chats();'
);

commit;
