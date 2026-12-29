-- READ-ONLY preflight for migration 3h. Run each statement separately in the Supabase SQL editor (it shows only the last result).
-- 1. 3d to 3g must already be applied. Expected: ok = true.
select (to_regclass('public.slack_outbox') is not null and to_regclass('public.attestation_events') is not null and exists (select 1 from pg_proc where pronamespace='public'::regnamespace and proname='reconcile_outbox_core') and exists (select 1 from pg_proc where pronamespace='public'::regnamespace and proname='consent_requirements')) as ok;
-- 2. Nothing 3h creates may already exist. Expected: 0.
select count(*) as already_exists from (
  select 1 from pg_proc where pronamespace='public'::regnamespace and proname in ('record_source_change','acknowledge_source_change','edition_source_changes','digest_workflow_facts','trg_digest_collector','trg_outbox_adopt_thread')
  union all select 1 from information_schema.columns where table_schema='public' and table_name='slack_digests' and column_name in ('collected_by','thread_pending')
  union all select 1 from information_schema.columns where table_schema='public' and table_name='digest_item_sources' and column_name in ('source_state','source_ack_at')) t;
-- 3. Informational: existing outbox rows all have a thread and the one old kind. Expected: 0.
select count(*) as outbox_rows_not_in_old_shape from public.slack_outbox where kind <> 'missing_info_request' or thread_ts is null;
-- 4. Informational: unsent messages that 3h would leave untouched. Expected: any number; they keep the old rules.
select count(*) as unsent_outbox_rows from public.slack_outbox where status in ('queued','sending');
-- 5. The source channel must exist in slack_channels. Expected: 1.
select count(*) as source_channel_rows from public.slack_channels where slack_channel_id = 'C04RK5MMX18';
-- 6. December 2026 fingerprint is checked outside SQL: node scripts/verify-december-readonly.mjs 304ab5484aaf853a
