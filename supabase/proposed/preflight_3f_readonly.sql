-- READ-ONLY preflight for migration 3f. Run each statement separately in the Supabase SQL editor (it shows only the last result).
-- 1. 3a, 3b, 3d and 3e must already be applied. Expected: ok = true.
select (to_regclass('public.slack_digests') is not null and to_regclass('public.slack_outbox') is not null and to_regclass('public.admin_audit_log') is not null and exists (select 1 from pg_trigger where tgname='stories_lock' and not tgisinternal)) as ok;
-- 2. Nothing 3f creates may already exist. Expected: 0.
select count(*) as already_exists from (
  select 1 from pg_tables where schemaname='public' and tablename in ('protected_editions','consent_attestations','outbox_reconciliations')
  union all select 1 from pg_proc where pronamespace='public'::regnamespace and proname in ('attest_consent','revoke_attestation','publish_edition','reconcile_outbox','reconcile_outbox_service','reconcile_outbox_core','guard_protected_editions','guard_locked_edition','guard_attestation','guard_approval_flag','guard_publish_events','guard_reconciliation')
  union all select 1 from information_schema.columns where table_schema='public' and table_name='automation_settings' and column_name in ('approvals_enabled','publishing_enabled')) t;
-- 3. Informational: failed sends with an unknown outcome that would need reconciling. Expected: 0 on a fresh production database.
select count(*) as unreconciled_failed_sends from public.slack_outbox where status = 'failed' and slack_ts is null;
-- 4. Informational: editions that are approved or published but would be BLOCKED by the new attestation rules. Expected: 0 (the December seed is published or draft and is not re-checked).
select count(*) as editions_newly_blocked from public.newsletter_editions e where e.status in ('approved') and e.slug <> 'december-2026' and cardinality(public.edition_blockers(e.id)) > 0;
-- 5. january-2027 must not already exist (3f locks it; an existing row stays but no new digest or edition can be added). Expected: 0.
select ((select count(*) from public.newsletter_editions where slug = 'january-2027') + (select count(*) from public.slack_digests where edition_key = '2027-01')) as january_2027_rows;
-- 6. December 2026 fingerprint is checked outside SQL: node scripts/verify-december-readonly.mjs 304ab5484aaf853a
