# Phase 5 Remediation Plan (Proposal, Awaiting Approval)

Branch: `remediation/phase5`, created locally from `c7b3a1e`. `main` is untouched. Nothing has been pushed. No code or SQL has been changed yet.

## Baseline SQL Hashes (sha256, first 16 hex)

Every change to a hash below will be logged in `docs/migration-hash-log.md` with the reason and the finding it addresses.

| File | Hash |
|---|---|
| 3a | a95f32293295dd42 |
| 3b | 6d9ee9379fcc6b18 |
| 3c | a29b935f04e5ac0c (stays excluded) |
| 3d | b291903d364fe0aa |
| 3e | 12c79069fab60709 |
| down 3a/3b/3c | 40473e01b4dcc0e8 |
| down 3d | c0ced02476a20818 |
| down 3e | 8986da25d9364cdc |
| preflight 3d / 3e | fa395c08a080bc86 / cc1c0b5325b8df74 |
| verify 3d / 3e | 259df94ae5ae95d2 / 26752a19a0978533 |

## SQL Change Policy (Decision Needed)

| Option | Effect |
|---|---|
| A (recommended) | 3a and 3b stay byte-identical. Defects inside 3d and 3e are fixed in place, because neither was ever applied anywhere. New capability goes into a new migration 3f. All hash changes are logged. |
| B | Never edit 3d or 3e. Every fix goes into 3f as a patch on top. Safest for review, but 3d ships a guard that 3f immediately replaces. |

## Work Plan By Finding

| Finding | Fix | Where | Regression Test |
|---|---|---|---|
| H1 | Keep 3c excluded permanently. Add a guard that tolerates missing columns, so 3c+3d would also work. Document the decision. | 3d guard, preflight | Harness run with m1,m2,3a,3b,3c,3d,3e: settings update works |
| H2 | New `consent_attestations` table (kind: student consent, mentor consent, photo clearance; attester, date, scope, evidence note). `edition_blockers` requires an attestation per people-story. `expired` requests keep blocking. Attestation is a human-only action by a full admin. Fix the Phase 3 wording and add the dashboard control. | 3f, edition page, clarifications page | Approval refused without attestation, with expired request, with revoked attestation |
| H3 | `reconcile_outbox` function: a full admin or the service confirms a Slack timestamp, allows `failed` to `sent` once, writes an audit row. Ambiguous rows are listed on the dashboard. Runbook added. | 3d or 3f, outbox UI, docs | Ambiguous send then reconcile then reply accepted; double reconcile refused |
| M1 | Guard all `automation_settings` columns except an explicit allow-list. | 3d guard | Each column update refused for a full admin |
| M2 | `accept_revision` refuses an empty proposed value for a chosen field and updates `missing_info` only for accepted fields. | 3e | Accept with NULL refused; partial accept keeps other gaps |
| M3 | Publish and approval gate reads a DB setting, enforced in `guard_edition_status`. | 3f | Direct PostgREST status change refused when setting is off |
| M4 | Drop the `publish_events` insert policy. Events are written by a definer function only. | 3f | Direct insert refused |
| M5 | CSP, frame-ancestors, HSTS, Referrer-Policy, Permissions-Policy in `next.config.ts`. Cookie flags noted as a staging check. | `next.config.ts` | Header test, browser suites pass under CSP |
| M6 | Protected-edition list in DB and code covering `december-2026` and `january-2027`. Sample years below 2090 are refused in the staging and sample paths. | 3f, `editorial.ts` | January 2027 sample refused |
| M7 | Server-side `@mesaschool.co` domain check on admin creation and callback, login throttling at app level, written Auth settings checklist for staging. Dashboard settings cannot be verified locally. | `admin/actions.ts`, docs | Unit tests for domain check and throttle |
| M8 | Run summaries (counts only) written to `automation_logs`. Failure alert message builder for `#newsletter-pg` only, off until approved. | `src/lib/logging`, cron route | Log written on success, failure, duplicate |
| M9 | Change FKs to `ON DELETE RESTRICT`. | 3e | Delete of a story with revisions refused cleanly |
| M10 | Rollback ordering 3e, 3d, 3a documented. Rollback 3a tolerates `resolved` rows. Rollback tests run with 3e data present. | down scripts, tests | Rollback with populated data |
| L1 | Escape the closing source tag in the prompt builder. | `newsletter-ai.ts` | Injection string stays inside the block |
| L2 | `revoke truncate` on `admin_audit_log` and `slack_outbox` from `service_role`. | 3d, 3e | Truncate refused |
| L3 | One shared channel constants module with a test across SQL constraints. | `channels.ts` and others | Constant drift test |
| L4 | `apply_clarification` records unique violations and bad timestamps as ignored. | 3e | Concurrent reply test |
| L5 | Length-prefixed hash input; edition checks in `record_revision_failure`. | 3e | Boundary collision test |
| L6 | Pin the Supabase image host via env at build time. | `next.config.ts` | Config test |
| L7 | Confirm the invite or recovery token through a POST button. | `auth/callback` | Browser test |

## Order Of Work

1. H1, M1, M9, L2, L4, L5 (SQL fixes inside 3d and 3e) and the hash log.
2. H2, H3, M3, M4, M6 (new 3f with preflight, verify and rollback).
3. M2, M10, rollback scripts and populated-data rollback tests.
4. M5, M7, M8, L1, L3, L6, L7 (application work).
5. Full run: lint, typecheck, test:digest, test:app, test:db, test:e2e, test:cron, both browser suites.
6. Report with files changed, results and open risks.

## Not In Phase 5

Wiring the notifier, reply reader and regeneration into routes or schedules belongs to Phase 8 and needs the staging environment. Nothing here connects to Slack, Supabase, Anthropic or Vercel.

## Open Questions

| Question | Recommendation |
|---|---|
| SQL change policy A or B | A |
| Consent model: one attestation per people-story per kind, or one per edition | Per story and kind |
| Who may attest | Any full admin, with the attester recorded. Approvers Nidhi and Anshika stay the only Slack approvers |
| Publish gate setting (M3) | DB setting `publishing_enabled`, default false, changeable by service role only |
