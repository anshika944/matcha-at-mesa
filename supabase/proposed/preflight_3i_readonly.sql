-- READ-ONLY preflight for migration 3i. Run each statement separately in the Supabase SQL editor (it shows only the last result).
-- 1. 3h must already be applied. Expected: ok = true.
select (exists (select 1 from information_schema.columns where table_schema='public' and table_name='slack_digests' and column_name='thread_pending') and exists (select 1 from pg_proc where pronamespace='public'::regnamespace and proname='digest_workflow_facts')) as ok;
-- 2. Nothing 3i creates may already exist. Expected: 0.
select count(*) as already_exists from (
  select 1 from pg_tables where schemaname='public' and tablename='slack_interactions'
  union all select 1 from pg_proc where pronamespace='public'::regnamespace and proname in ('apply_slack_button','publish_slack_approved','guard_slack_interactions')) t;
-- 3. Both approvers need a full admin account with their Slack user id, or the button refuses them. Expected: 2.
select count(*) as approvers_with_admin_account from public.admin_users where role = 'admin' and slack_user_id in ('U0C3CJ4NT52','U0B2DH0MZ2A');
-- 4. The approver allow-list. Expected: true.
select (select admin_slack_ids from public.automation_settings where id = 1) @> array['U0C3CJ4NT52','U0B2DH0MZ2A'] and cardinality((select admin_slack_ids from public.automation_settings where id = 1)) = 2 as only_two_approvers;
-- 5. December 2026 fingerprint is checked outside SQL: node scripts/verify-december-readonly.mjs 304ab5484aaf853a
