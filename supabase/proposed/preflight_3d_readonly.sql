-- READ-ONLY preflight for migration 3d. Run each statement separately in the Supabase SQL editor (it shows only the last result).
-- 1. 3a and 3b must already be applied. Expected: ok = true.
select (to_regclass('public.slack_digests') is not null and exists (select 1 from pg_trigger where tgname='stories_lock' and not tgisinternal)) as ok;
-- 2. Nothing 3d creates may already exist. Expected: 0.
select count(*) as already_exists from (
  select 1 from pg_tables where schemaname='public' and tablename='slack_outbox'
  union all select 1 from pg_proc where pronamespace='public'::regnamespace and proname in ('ensure_requests','enqueue_outbox','claim_outbox','mark_outbox_sent','mark_outbox_failed','guard_outbox','guard_sample_edition','guard_sample_digest','guard_settings_protected','guard_environment_data','forbid_outbox_delete')
  union all select 1 from information_schema.columns where table_schema='public' and ((table_name='automation_settings' and column_name in ('environment','notifications_enabled')) or (table_name='newsletter_editions' and column_name='is_sample') or (table_name='missing_content_requests' and column_name in ('request_key','digest_item_ref','outbox_id')))) t;
-- 3. The settings row must exist (the guards read it). Expected: 1.
select count(*) as settings_rows from public.automation_settings where id = 1;
-- 4. A PRODUCTION database must contain no edition with year >= 2090 (3d would refuse them anyway). Expected: 0.
select count(*) as sample_like_editions from public.newsletter_editions where year >= 2090;
-- 5. December 2026 fingerprint is checked outside SQL: node scripts/verify-december-readonly.mjs 304ab5484aaf853a
-- 6. Informational only (Phase 5): the 3d settings guard works whether or not the old request_channel_id / approval_channel_id columns exist (3c stays excluded).
select column_name from information_schema.columns where table_schema='public' and table_name='automation_settings' and column_name in ('request_channel_id','approval_channel_id');
