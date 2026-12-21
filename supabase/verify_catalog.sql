-- READ-ONLY. Paste into the Supabase SQL editor. Every row should show ok = true.
-- Confirms the structural objects the HTTP API cannot introspect (indexes, FKs, triggers, policies).
with actual as (
  select 'tables with RLS enabled'        as check, 12 as expected, (select count(*) from pg_tables where schemaname='public' and rowsecurity) as actual
  union all select 'foreign keys',           24,   (select count(*) from pg_constraint c join pg_namespace n on n.oid=c.connamespace where n.nspname='public' and c.contype='f')
  union all select 'check constraints',      26,   (select count(*) from pg_constraint c join pg_namespace n on n.oid=c.connamespace where n.nspname='public' and c.contype='c')
  union all select 'indexes (incl. PK/unique)', 44, (select count(*) from pg_indexes where schemaname='public')
  union all select 'triggers',               12,   (select count(*) from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and not t.tgisinternal)
  union all select 'RLS policies on public tables', 29, (select count(*) from pg_policies where schemaname='public')
  union all select 'storage policies (newsletter-media)', 4, (select count(*) from pg_policies where schemaname='storage' and policyname like 'media_bucket_admin_%')
  union all select 'storage buckets (newsletter-media, slack-imports)', 2, (select count(*) from storage.buckets where id in ('newsletter-media','slack-imports'))
  union all select 'anon column grants on newsletter_stories exclude source_reference', 0, (select count(*) from information_schema.column_privileges where table_schema='public' and table_name='newsletter_stories' and grantee='anon' and column_name='source_reference')
)
select check, expected, actual, (expected = actual) as ok from actual;
