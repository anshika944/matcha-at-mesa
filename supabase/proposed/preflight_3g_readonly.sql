-- READ-ONLY preflight for migration 3g. Run each statement separately in the Supabase SQL editor (it shows only the last result).
-- 1. 3f must already be applied. Expected: ok = true.
select (to_regclass('public.consent_attestations') is not null and to_regclass('public.outbox_reconciliations') is not null and exists (select 1 from pg_proc where pronamespace='public'::regnamespace and proname='reconcile_outbox_core')) as ok;
-- 2. Nothing 3g creates may already exist. Expected: 0.
select count(*) as already_exists from (
  select 1 from pg_tables where schemaname='public' and tablename = 'attestation_events'
  union all select 1 from pg_proc where pronamespace='public'::regnamespace and proname in ('consent_norm','consent_quote_hashes','consent_quotes_unclear','consent_story_text','attestation_review','consent_requirements','edition_attestation_report','attest_consent_core','reattest_consent','flag_attestations','guard_attestation_events')
  union all select 1 from information_schema.columns where table_schema='public' and table_name='consent_attestations' and column_name in ('person_label','attribution','publication_use','bound_hash','version_no','supersedes_id')) t;
-- 3. Informational: attestations recorded under 3f. They have no content binding, so 3g will show them as "requires review" until re-attested. Expected: 0 on a database where 3f was never used.
select count(*) as unbound_attestations from public.consent_attestations where status = 'active';
-- 4. Informational: a message already requeued twice would break the one-requeue index. Expected: 0.
select count(*) as outbox_rows_requeued_more_than_once from (select outbox_id from public.outbox_reconciliations where action = 'confirmed_not_delivered' group by outbox_id having count(*) > 1) t;
-- 5. December 2026 fingerprint is checked outside SQL: node scripts/verify-december-readonly.mjs 304ab5484aaf853a
