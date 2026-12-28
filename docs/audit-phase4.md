# Phase 4 — System audit and migration readiness (AUDIT ONLY)

> **Changed on 28 Dec 2026:** the app can now read `#general_mesa_squad` directly (read-only) and post approval buttons in `#newsletter-pg`, both off by default. See [slack-review-and-collection.md](slack-review-and-collection.md), which wins where the two differ.

Date: 2026-12-22. No application code, SQL, environment, Slack, Supabase, Anthropic or Vercel state was changed. Evidence labels:
**[T]** = reproduced by running a scratch script against the local PGlite harness (nothing in the repo was modified), **[R]** = read in code/SQL, **[U]** = unverifiable locally, needs real-service evidence.

## A. Executive summary

**Overall: strong local foundation, not ready for production.** Defence in depth is good where it exists (hard-coded channel guards in code *and* in CHECK constraints, SECURITY DEFINER functions with `search_path=''` and revoked grants, approval invalidation, stale-proposal protection, append-only audit). But the audit found **3 High and 10 Medium findings**, one of which (H1) was introduced by my own Phase 3 edit to 3d. Several features are library code with no entry point. Nothing has run against real Supabase Auth, PostgREST, Slack or Anthropic.

Critical: none found. High:
- **H1** Migration 3c and the current 3d cannot coexist (tested): after 3c, every dashboard `automation_settings` update errors.
- **H2** Consent is not a first-class control: it is gated only indirectly by "open request" rows, an `expired` request stops blocking approval, and a "resolved" request carries only free text.
- **H3** Ambiguous Slack sends have no recovery path: the reply matcher permanently ignores that request and the outbox state machine forbids `failed → sent`.

## B. Security audit

| # | Sev | Finding | Where | Impact | Remediation |
|---|---|---|---|---|---|
| H1 | High | 3d's `guard_settings_protected` (edited in Phase 3 to cover `request_channel_id`/`approval_channel_id`) references columns that **3c drops**. With 3c applied, any dashboard/anon UPDATE of `automation_settings` fails with `record "new" has no field "request_channel_id"` **[T]**. 3c+3d together were never in a test (harness runs m1,m2,p3a,p3b,p3d,p3e). | `…3d…sql` lines ~34-50; `…3c…sql` | Dashboard settings writes break (fail-closed, but a self-inflicted outage); my Phase 3 report did not flag the 3c interaction. | Preferred: drop 3c permanently (the columns are harmless once guarded). Alternative: make the guard read `to_jsonb(new)->>'request_channel_id'`. Add a 3c+3d test either way. |
| H2 | High | Student/mentor consent: rules are `test: () => false`, so the gap always appears in `missing_info`, but the only *hard* gate is `edition_blockers()` counting requests in `pending/sent/responded` **[R]**. `expired` and `resolved` do not block. `expired` is set inside `apply_clarification` after 14 days; `resolved` is an admin "Mark resolved" with a free-text note. There is **no structured consent record** (who consented, when, evidence). If no request row was ever created (e.g. `NOTIFY_QUEUE_ENABLED` off) nothing blocks. | `…3a…sql` `edition_blockers`; `…3e…sql` 192; `newsletter-ai.ts` 251-255 | A people-story could be approved with consent never positively attested. Also my Phase 3 clarifications page tells admins to attest "on the story page / request panel": only photo clearance has a control; consent does not. | Add a consent/clearance attestation table (attester, date, scope, note) enforced in `edition_blockers`; treat `expired` as still blocking; fix the Phase 3 wording. |
| H3 | High | Ambiguous send (timeout/5xx, or process crash after post) → outbox row `failed` with no `slack_ts`. `apply_clarification` requires `ob.status='sent'` and `ob.slack_ts`, so answers to that (actually delivered) message are ignored as `request_not_announced_here`; `guard_outbox` allows no `failed→sent`; a late `mark_outbox_sent` raises "not in sending state" **[R]**. | `…3d…sql` 118-150, 211-235; `notifier.ts` | A delivered request is dead: the thread looks fine to humans, the system ignores replies, the request stays open and blocks approval indefinitely. | Add an admin/service "reconcile outbox" function (verify a Slack ts, allow `failed→sent` once, audited) plus a runbook; surface ambiguous rows on the dashboard. |
| M1 | Med | Service-controlled settings are **not** guarded: a full admin can set `enabled`, `dry_run`, `schedule_cron`, `timezone`, `window_mode`, `approval_expiry_hours` (1–720 h) directly via the API **[T]**. Only environment, approver IDs, channel IDs (after my fix) and enabling notifications are protected. Today no code reads these, so impact is latent; it becomes real when they are wired. | `…3d…sql` guard; `…02_security_rls…sql` 139,175 | Approval validity can be stretched to 30 days; a future kill switch could be flipped by any full admin. | Guard every column except an explicit allow-list, or revoke UPDATE and use a narrow RPC. |
| M2 | Med | `accept_revision` always sets `missing_info = v.proposed_missing` even when only some fields are accepted, and accepting `short_description`/`full_content`/`external_url` when the proposal's value is NULL **wipes** the field **[R]** (headline is NOT NULL-constrained; others are not). | `…3e…sql` 297-334 | Gaps can be shown as closed though the answer text was not accepted; a ticked field with an empty proposal erases content (UI shows "(empty)" but does not block). | Refuse empty proposed values for a chosen field; update `missing_info` only for accepted fields. |
| M3 | Med | FEATURE_APPROVALS / FEATURE_PUBLISHING are application flags only. A full admin holding a session can call PostgREST directly and change `newsletter_editions.status`; the DB still demands a valid approval **[T: approving without one is refused]**, but "publishing is a separate manual step guarded by flag" is not enforced in the database. | `flags.ts`; `guard_edition_status` | Flag bypass by a full admin who already has a valid approval. | Put the publish gate in an RPC that checks a DB setting; or accept and document. |
| M4 | Med | `publish_events` INSERT policy lets any full admin insert rows (bound only to their own admin_id) **[T]**. | `…3a…sql` policy | Forged "publish" audit entries. | Write publish events only from a definer function/trigger. |
| M5 | Med | No security headers (CSP, frame-ancestors/X-Frame-Options, HSTS, Referrer-Policy) in `next.config.ts`; Supabase SSR cookies are readable by JS by default **[R; U for cookie flags]**. | `next.config.ts` | Clickjacking of confirm buttons; a future XSS could steal sessions. | Add headers; verify cookie flags on a deployed staging site. |
| M6 | Med | `january-2027` (the first real edition) has no protection: only `december-2026` is protected. A test/sample digest with year 2027 passes the production environment guard (year < 2090). | `editorial.ts` 14; `…3d…sql` | Sample content mixing into the real edition. | Add January 2027 to a protected/"needs explicit unlock" list; keep fixtures at 2090+. |
| M7 | Med | Auth hardening unverifiable locally: public sign-up disabled? email domain restricted to `@mesaschool.co`? MFA? Login has no app-level throttling (relies on Supabase). `admin_users` can only be created by service role (good) **[R]**. | `admin/actions.ts` | Unknown account-creation surface. | Collect the evidence in section "Supabase" below. |
| M8 | Med | Logging/monitoring gap: `automation_logs` is never written; the only log is one `console.error(name)`. No failure notification path. | `src/` grep | A failed ingest/notify run is silent. | Write run summaries (counts only) to `automation_logs`; alert on N failures. |
| M9 | Med | FK conflicts with immutability: `story_revisions → stories/editions ON DELETE CASCADE` fires the no-delete trigger, and `admin_audit_log` FKs `ON DELETE SET NULL` fire the append-only trigger. Deleting a story/edition/admin that has revisions or audit rows will error **[R]**. | `…3e…sql` | Cannot remove such records; tooling/rollback surprises. | Use `ON DELETE RESTRICT` and soft-delete (already how the app works). |
| M10 | Med | Rollback of 3a re-adds a `request_status` CHECK without `'resolved'`; fails if 3e produced `resolved` rows (transaction aborts, safe but blocks rollback) **[R]**. | `down_3a_3b_3c_rollback.sql` 80 | Rollback order dead-end. | Test rollback with 3e data present; document order 3e→3d→3a. |
| L1 | Low | `buildUserPrompt` puts source text inside `<untrusted_source>` without escaping a literal `</untrusted_source>`. Mitigated by schema validation, verbatim-quote traceability and privacy scan. | `newsletter-ai.ts` | Prompt-injection breakout from internal source text. | Escape or strip the closing tag. |
| L2 | Low | `service_role` can TRUNCATE `admin_audit_log` and `slack_outbox` (row triggers do not fire) **[T]**; "append-only" holds against dashboard users only. | 3d/3e grants | Audit erasable by the key holder. | `revoke truncate`; keep the key server-only. |
| L3 | Low | Channel IDs duplicated in 4 source files and 3 SQL constraints (hard-coded). | `channels.ts`, `client.ts`, `ingest.ts`, `parse-digest.ts` | Drift risk. | Single constant + test. |
| L4 | Low | `apply_clarification`: a unique-violation from two concurrent replies, or a malformed `message_at`, raises instead of being audited as ignored; `v_at` unused. | `…3e…sql` | Noisy retry, no data loss (idempotent). | Catch and record. |
| L5 | Low | `story_content_hash` concatenates fields with `|` (ambiguous boundaries); fine for staleness, not for integrity. `record_revision_failure` does not check closed/protected editions. | `…3e…sql` | Minor. | Length-prefix; add edition checks. |
| L6 | Low | `images.remotePatterns` allows any `*.supabase.co` project. | `next.config.ts` | Hot-linking others' storage. | Pin the project host. |
| L7 | Low | Invite/recovery callback consumes a one-time token on GET (email scanners can burn it). | `auth/callback/route.ts` | Support friction. | Confirm via POST button. |

Verified OK **[R]/[T]**: cron route fails closed (secret ≥24 chars, constant-time compare, 401/503 before any work, counts-only response); service client is `server-only`; no secret in `NEXT_PUBLIC_*`; every admin page/action calls `requireAdmin`/`requireFullAdmin` and the DB re-checks (editor and anon refused **[T]**); accept/discard require confirm; stale proposals preserve admin edits **[T]**; `admin_users` has no write policy; edition delete/insert to `automation_settings` denied to dashboard **[T]**; direct approve without approval refused **[T]**.

## C. Migration readiness

**Live today:** 1, 2. **Proposed, never applied:** 3a, 3b, (3c), 3d, 3e. Order: preflight → 3a → verify → 3b → verify → **(3c: do not apply, see H1)** → 3d → verify → 3e → verify, each separately approved.

| Step | Depends on | Key checks before applying | Backup / rollback risk |
|---|---|---|---|
| 3a | live schema 1+2 | `preflight_readonly.sql`; no existing objects; settings row=1; December fingerprint `304ab5484aaf853a` | Additive + one CHECK replacement; rollback loses ingested digests |
| 3b | 3a | triggers absent; `guard_edition_status` replaced (publish gate) | Replaces a live function: snapshot it first |
| 3c | 3a | **skip** (H1) | Destructive (drops 2 columns) |
| 3d | 3a, 3b | `preflight_3d`: no year ≥ 2090 rows; settings row exists; then **set `environment`** correctly (`production` default; a staging DB must be set to `staging` or it rejects sample data) | Adds columns to live tables; rollback destroys outbox history (guarded by `app.confirm_backup`) |
| 3e | 3a, 3b, 3d | `preflight_3e` | Rollback drops audit+answers (guarded) |

Re-read from scratch: all SECURITY DEFINER functions set `search_path=''` and revoke from `public/anon/authenticated` except the intended ones; `edition_blockers`/`has_valid_edition_approval` are executable by `authenticated` (read-only, fine); RLS is enabled on every new table with admin-select policies only; no unhandled `GRANT ALL` to anon. December 2026 is protected by slug in 3a/3d/3e functions; no migration rewrites its rows. Unexercised: PGlite is not Supabase (roles, `auth.uid()`, extensions, PostgREST schema cache and `pg_net`/Realtime behaviour differ). Verify scripts assert presence of constraints/grants, not behaviour.

## D. Integration readiness

- **Supabase (staging first):** separate project; set `automation_settings.environment='staging'` via SQL after 3d; confirm Auth sign-ups disabled, email provider/domain, MFA policy, redirect URLs; run 3a→3e on staging with sample (2090+) data; re-run the browser suites pointed at it. Read-only evidence for production (queries only, results as counts/booleans): `supabase_migrations.schema_migrations`; `pg_policies`, `information_schema.role_table_grants`, `pg_trigger`, `pg_proc` (+ `proacl`) for `public`; `automation_settings` row (columns present, no secrets); counts of editions by slug/year/status; `admin_users` (count + roles, no emails if you prefer); `storage.buckets`; Auth settings screenshot.
- **Slack:** reader needs only `groups:history` + `groups:read` (the channel is private); **do not grant `channels:history`/`channels:read`**: `#general_mesa_squad` is public, so a public-history scope would let the token read it and the only barrier would be client code. Notifier (separate app) needs only `chat:write`; no `chat:write.public`, `users:read`, `reactions:*`, `files:*`, `im:*`, `mpim:*`. Never invite either bot to `#general_mesa_squad`. Current scopes of the existing token: **[U]**.
- **Anthropic:** key as a server env var only, budget cap and call limit are in code **[R]**; real model output quality/injection behaviour **[U]**; needs approval of spend.
- **Vercel:** no `vercel.json`/cron configured; env vars to define; keep all flags off; Vercel Cron runs UTC, while the monthly `13 11 20 * *` intent and Asia/Kolkata are not implemented in code (the `timezone` setting is unread) **[R]**.
- **Auth/email:** invite/recovery template must point at `/admin/auth/callback`; official `@mesaschool.co` addresses only (not enforced in code/DB, M7).

## E. End-to-end workflow matrix

| Step | Status |
|---|---|
| 1 Collect from #newsletter-pg | Reader implemented, read-only dry run done earlier on real Slack; DB write path local-tested. **Requires real-service verification** |
| 2 Parse/validate digest | Implemented, locally tested (184 tests) |
| 3 Identify missing info | Implemented, locally tested (mock AI; real model **[U]**) |
| 4 Request clarification | Outbox + messages implemented, tested on a fake Slack. **Not integrated**: no notifier route/cron, no real poster wiring |
| 5 Validate responses | `apply_clarification` + grammar tested. **Not integrated**: no reply-reading entry point (library only) |
| 6 Generate proposals | `regenerate.ts` tested with mock AI. **Not integrated**: no job/route |
| 7 Review in dashboard | Implemented, locally tested incl. browser. Real Auth **[U]** |
| 8 Accept/discard | Implemented, tested. Defects M2 |
| 9 Final approval | Slack decision sync implemented (cron route, needs 3a); dashboard approval implemented. Consent gating H2 |
| 10 Publish | Manual admin action implemented/tested; flag-only separation (M3) |
| 11 Status notifications | Only the missing-info message exists. No approval/publish/failure notifications **(not implemented)**; no failure alerting (M8) |
Manual today: running migrations, setting environment, creating admins, enabling flags, wiring a notifier job, consent attestation, ambiguous-send reconciliation.
Implemented but unconnected: notifier, poster, clarify sync/regenerate, `automation_settings.enabled/dry_run/schedule_cron/timezone/window_mode`, `automation_logs`, `request/approval_channel_id`.

## F. Go / No-Go

| Target | Verdict |
|---|---|
| Staging integration (separate Supabase project, sample data, mock AI, no Slack) | **Conditional GO** — after excluding 3c and agreeing the fixes for H2/M2 (cheap to fix before first rehearsal) |
| Migration application (staging) | **Conditional GO** after fixes above and a staging rehearsal including rollbacks with data present. **Production: NO-GO** until staging proves 3a→3e and rollback, a backup is taken, and the read-only evidence in D is reviewed |
| Real Slack integration | **NO-GO** for the notifier (H3, no scopes verified, no wiring). Read-only reading of #newsletter-pg stays as-is with `groups:*` scopes only |
| Production deployment | **NO-GO** (M5 headers, M8 monitoring, M7 Auth unverified, no schedule) |
| Production activation | **NO-GO** — also requires explicit approval for the routine, flags, Anthropic spend |

Suggested fix order once you approve: H1 (exclude 3c) → H2 consent attestation + blockers → H3 reconcile path → M1/M2/M4/M9 SQL hardening → M5/M8 app work → staging rehearsal.
