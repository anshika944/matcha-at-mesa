-- READ-ONLY preflight for migration 3e. Run each statement separately in the Supabase SQL editor (it shows only the last result).
-- 1. 3a, 3b and 3d must already be applied. Expected: ok = true.
select (to_regclass('public.slack_digests') is not null and to_regclass('public.slack_outbox') is not null and exists (select 1 from pg_trigger where tgname='stories_lock' and not tgisinternal)) as ok;
-- 2. Nothing 3e creates may already exist. Expected: 0.
select count(*) as already_exists from (
  select 1 from pg_tables where schemaname='public' and tablename in ('slack_reply_audit','request_responses','story_revisions','admin_audit_log')
  union all select 1 from pg_proc where pronamespace='public'::regnamespace and proname in ('story_content_hash','apply_clarification','list_regeneration_work','create_revision_proposal','record_revision_failure','accept_revision','discard_revision','guard_revision','guard_audit_log','revision_is_current')) t;
-- 3. Missing-content request rows must carry the 3d columns. Expected: 3.
select count(*) as request_columns from information_schema.columns where table_schema='public' and table_name='missing_content_requests' and column_name in ('request_key','digest_item_ref','outbox_id');
-- 4. December 2026 fingerprint is checked outside SQL: node scripts/verify-december-readonly.mjs 304ab5484aaf853a
