# Matcha at Mesa — pre-activation runbook

> **Channel policy updated 2026-12-24.** `#general_mesa_squad` (C04RK5MMX18) is now the READ-ONLY content source, read by the app with `SLACK_READER_TOKEN`. `#newsletter-pg` (C0CN3CL9Y1Z) is the only channel the app writes to, with `SLACK_NOTIFIER_TOKEN`. Statements below that say the app never reads `#general_mesa_squad`, or that one bot token is used, describe the earlier design. See `slack-architecture.md` section 0.


Status: **prepared, nothing activated.** No Slack message has been posted, the routine is untouched and paused, no migration is applied, no admin account exists, no AI call has been made, publishing is off.

## 1. Slack boundaries (verified in code and tests)
- The bot reader is **locked to C0CN3CL9Y1Z** and is GET-only with four read methods; constructing it for any other channel (including C04RK5MMX18) throws (`ingest.test.mjs`). Every request URL in the tests is asserted to target only the digest channel.
- There is no Slack-posting code anywhere and deliberately no flag for it.
- Digests are accepted only from user `U0ARV4NN000` / app `A08SF47R6P4`; replies from other apps are dropped; TEST-/FIXTURE- digests are rejected by the parser and by database constraints.
- Marking `C04RK5MMX18` as `connector_digest` (migration 3a, change D1) is **metadata in `slack_channels.access_method` only**. No application code reads that column (grep: zero hits in `src/` and `scripts/`); it grants nothing and cannot add the bot to a channel — Slack membership is controlled in Slack, and the bot token is never used against that channel.
- Live read-only check performed today against `#newsletter-pg` with `npm run ingest:dry-run`: 6 messages scanned, history complete, 0 digests (5 system messages, 1 non-digest message), 0 untrusted roots. This confirms the read path, token, channel lock and pagination. It does **not** validate real ingestion: no genuine digest exists yet.

## 2. Migration review (supabase/proposed/, none applied)
Order: **preflight → 3a → 3b → (3c optional, separate approval)**. Each file is now a single `begin; … commit;` transaction, so an error leaves nothing applied. They are not idempotent: do not run one twice.

| File | What it does | Risk |
|---|---|---|
| `preflight_readonly.sql` | Read-only checks (see below) | none |
| 3a | New tables (digests, items, sources, invalidations, publish events); new columns; unique index on `(edition_id, dedupe_key)`; replaces one CHECK on editions with a superset; `story_approvals.admin_id` nullable (Slack-identified decisions); approval guard trigger; service-role-only RPCs `ingest_digest`, `create_drafts`, `apply_slack_decision`; RLS (admin select only) and grants; data changes D1/D2 | Medium: data changes D1 (source channel metadata) and D2 (newsletter channel, approver IDs, 168 h expiry) |
| 3b | Replaces `guard_edition_status()` (the publish gate); adds triggers on stories/sections/editions (content version bump, approval withdrawal, published = read-only, December protected from dashboard edits); `rollback_published_edition` RPC | **Higher: changes security behaviour of the live publish gate.** Needs 3a. |
| 3c | Drops `automation_settings.request_channel_id` and `approval_channel_id`; raises an exception (and rolls back) if either holds a value | Low, destructive |

Live read-only compatibility check (counts only, today): automation_settings has 1 row; both channel rows exist; both 3c columns empty (0 values); 0 duplicate `dedupe_key`s (the new unique index can be created); no digest tables yet; no admin accounts yet; `admin_slack_ids` currently empty.

**Finding to know about:** the live `december-2026` row has status `draft` (the public site renders it from the seed file, `NEWSLETTER_DATA_SOURCE=seed`). Because it is not `published`, 3b's "published editions are read-only" lock alone would not have protected it, so 3b now also blocks any dashboard (signed-in) write to the `december-2026` edition, its sections and its stories (tested). Do not switch `NEWSLETTER_DATA_SOURCE` to `supabase` unless you deliberately publish December first; as a draft it would not appear publicly.

3c dependency check: `request_channel_id` / `approval_channel_id` appear only in the original schema, in 3c, in the DB test and in docs. No application code, RLS policy or workflow reads them.

### Execution (only after you approve each step)
1. Supabase dashboard → SQL editor → run `supabase/proposed/preflight_readonly.sql`; confirm every "expect" line.
2. Run `20261216000003a_digest_ingestion_additive.sql`.
3. Run `20261216000003b_content_invalidation_and_rollback.sql`.
4. (Optional, separate approval) run `20261216000003c_drop_redundant_channel_columns.sql`.
5. Re-run `npm run test:db` locally (unchanged), then confirm in the SQL editor: `select count(*) from public.slack_digests;` → 0, and `select slug,status from public.newsletter_editions;` → December unchanged.
Rollback: before applying, take a Supabase backup/point-in-time marker; the migrations contain no rollback script because they are additive except 3b's function replacement and 3c's drop.

## 3. Configuration (`npm run check:config` prints SET/MISSING/ON/OFF only, never values)
| Variable | State | Needed when |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY` | SET locally | always; also set in hosting (secret key server-only) |
| `NEXT_PUBLIC_SITE_URL` | not set locally | **set in hosting** |
| `SLACK_BOT_TOKEN` | SET locally | when `SLACK_INGEST_ENABLED=1`; server only |
| `SLACK_SIGNING_SECRET` | not used | no inbound Slack endpoint exists |
| `SLACK_TRUSTED_APP_IDS` | default `A08SF47R6P4` | leave unset |
| `SLACK_INGEST_ENABLED`, `DB_INGEST_ENABLED`, `FEATURE_APPROVALS`, `FEATURE_PUBLISHING` | all OFF | switch on in the order in section 7 |
| `AI_PROVIDER` | mock | `anthropic` only after you approve |
| `ANTHROPIC_API_KEY`, `AI_MAX_CALLS_PER_RUN`, `AI_USD_PER_MTOK_INPUT/OUTPUT` | unset | only for real AI |
| `CRON_SECRET` | unset | no scheduled endpoint exists; required before one is added |
Admin authentication uses Supabase Auth (email + password, no public registration, `proxy.ts` guards `/admin`). Hosting must hold the same variables; never put secrets in `NEXT_PUBLIC_*` (the check script flags it).

## 4. Admin accounts (not created)
Needed from you: official email address for **Nidhi (Slack U0B2DH0MZ2A)** and **Anshika (Slack U0C3CJ4NT52)**, their full names, and the role (`admin` can approve/publish; `editor` cannot). After migration 3a and your approval:
```
node scripts/create-admin.mjs --email <nidhi-email> --name "Nidhi <surname>" --role admin --slack U0B2DH0MZ2A
node scripts/create-admin.mjs --email <anshika-email> --name "Anshika <surname>" --role admin --slack U0C3CJ4NT52
```
No password is printed: each person receives an emailed set-password link (setup steps in section 12). The Slack ID on the admin row is what lets a dashboard approval count as an authorised approval; a Slack-thread decision works with or without an account.

## 5. AI readiness
Verified by tests with mocks and an injected fake `fetch` — **the real Anthropic API has never been called.**
- Provider selection: `mock` unless `AI_PROVIDER=anthropic`; anthropic without a key throws before any call.
- Rate limits: 429/503/529 are retried up to twice, honouring `retry-after` (capped at 30 s); retries count against the per-run call budget (`AI_MAX_CALLS_PER_RUN`, default 25). Other errors are thrown with the status only; the response body is never echoed.
- Usage and cost: calls, retries, input/output tokens and (only if you supply your own per-million-token prices) an estimated cost are included in each pipeline report. No source text is logged.
- Output must pass strict Zod validation (one retry on malformed output); privacy pre-filter runs before any text leaves the server; every claim must trace to a quoted source (numbers compared without thousands separators, unknown sources rejected); drafts are saved as editable `draft` stories, never approved or published.
- To activate: provide `ANTHROPIC_API_KEY` in the hosting/server environment (not in chat), set `AI_PROVIDER=anthropic`, optionally the two price variables, and approve the spend. First run with `AI_MAX_CALLS_PER_RUN` small.

## 6. First genuine digest — validation procedure (all read-only until step 8)
1. Wait for the existing paused routine to produce a digest (you resume it; I do not).
2. Read the root message in `#newsletter-pg` (`node scripts/inspect-digest-channel.mjs`). Confirm the poster is `U0ARV4NN000` and app `A08SF47R6P4`, and there is no `bot_id`/`subtype`.
3. Fetch the full thread (the dry run does this with complete pagination; incomplete pagination fails closed).
4. `npm run ingest:dry-run` with `SLACK_INGEST_ENABLED=1` (DB flag off). It writes nothing; any write attempt throws.
5. Check the report: `would_ingest` = 1, expected item count, `rejected_invalid`/`rejected_test`/`incomplete_end_missing` = 0, duplicate counts = 0, source references present.
6. Confirm no TEST/FIXTURE or malformed entries were accepted.
7. Send the report to the owners for review.
8. Only after your explicit approval: apply migrations 3a/3b, create admin accounts, then set `DB_INGEST_ENABLED=1` and run ingestion (mock AI first).
Until this has happened with a real digest, real ingestion is **not validated**.

## 7. Safe activation order (each line needs your approval)
1. Apply migrations (section 2). 2. Create admins (section 4). 3. First genuine digest dry run (section 6). 4. `SLACK_INGEST_ENABLED=1`, `DB_INGEST_ENABLED=1` → "Sync from Slack" on the edition page (mock AI). 5. `FEATURE_APPROVALS=1` → admins review; Nidhi/Anshika decide in the digest thread; decisions sync via the same button. 6. Real AI (section 5). 7. `FEATURE_PUBLISHING=1` only when ready to publish manually. 8. Scheduler/hosting cron only with `CRON_SECRET` and your approval.

## 8. Actions that still require your explicit approval
Apply 3a · apply 3b · apply 3c · provide admin emails and approve account creation · supply the Anthropic key and approve AI spend · resume the Claude routine · enable each flag · deploy/host · create a scheduler · publish an edition · any Slack post (none are implemented or planned) · switch `NEWSLETTER_DATA_SOURCE` away from `seed`.

---

## 9. Real-browser dashboard verification (local, isolated)

**Environment actually used.** No Supabase CLI, no Docker and no staging project exist on this machine, so **local Supabase was NOT started.** Production was not used as a substitute. Instead `scripts/local-test-backend.mjs` runs the project's real migrations 1, 2, 3a and 3b inside PGlite (in-process Postgres, real roles and RLS) and exposes the small subset of the Supabase login (GoTrue) and REST (PostgREST) protocol that the dashboard uses, on `127.0.0.1:54399`. It is a stand-in, not Supabase: row-level security, triggers and RPCs are real Postgres, but the HTTP layer and the login service are my own test code, so Supabase-specific behaviour (real JWT/cookie lifetimes, Storage, PostgREST edge cases) is **not** verified by it. The Next.js dev server (`127.0.0.1:3100`, own build folder `.next-local-test`) is started with every Supabase, Slack and AI variable overridden (`SLACK_BOT_TOKEN`, `ANTHROPIC_API_KEY` empty, mock AI, ingestion flags off), so `.env.local` credentials are never used. Browser: Microsoft Edge driven by `playwright-core` (`npm run test:browser`). Test accounts (`@local.test`) exist only in that in-memory database.

**Result: 38 of 38 browser steps pass** after the fixes below. Steps exercised by real clicks and form submissions: unauthenticated redirect; wrong password; a valid user without an admin row; admin login; edition list with Manage and Preview; section filters; story creation (browser validation and server validation); story editing and persistence; unsafe-link and empty-headline rejection; draft preview; source verification; image clearance; missing-content response and resolution; editor restrictions; rejection with and without a reason; request changes; story approvals; blockers; approval by an admin without an approver Slack ID (refused); edition approval not publishing; stale approval after an edit; re-approval; expired approval (shown and unusable); fresh approval by the second approver; publish confirmation (wrong slug refused, exact slug works); published edition read-only; rollback with audit row; December 2026 offering no controls and byte-identical afterwards; forced database failure showing the error page and recovering; slow load showing the Loading state; unknown edition; sign-out; no unexpected console errors.
Publishing and rollback were performed only inside that throwaway local database. Slack was not touched, Anthropic was not called, nothing production was read or written.

**Bugs found by the browser run and fixed**
1. Admin draft preview crashed (Zod error) for any "Inside Mesa" story without a category — i.e. every dashboard-created or pipeline-created story. The same mapper feeds the public page, so publishing such an edition would have broken it. Fixed in `src/lib/newsletter/db-mapper.ts` (fallback "Update").
2. Edition approvals were shown as "outdated: content changed" immediately after approving, and the Publish form could disappear: the content hash was built from the whole edition row (status, version, timestamps). Fixed in `contentHash` (only reader-visible fields) plus a regression test; the page now also passes the content version.
3. A database outage while checking admin access was reported as "forbidden" and signed users out. It now raises the admin error page (sign-in shows "temporarily unavailable").
4. No error or not-found screens existed in the admin area. Added `src/app/admin/error.tsx`, `not-found.tsx`, `(protected)/loading.tsx`.
5. The "already decided" message told people to "withdraw" a decision with no such control; reworded to "Edit the content to make a new decision."
6. Dev server blocked its own resources on `127.0.0.1` (added `allowedDevOrigins`, dev only), and the build folder can now be redirected with `NEXT_DIST_DIR` so a test server cannot collide with another dev server.

**Not covered by the browser run:** real Supabase Auth/Storage, the Slack sync button with real data (flag off), image upload (no upload UI exists), real-device/mobile layouts, and anything needing production credentials.

**Run it yourself:** `npm run test:browser` (first run compiles for about a minute; requires Microsoft Edge).

## 10. Real Supabase read-only probe (2026-12-16)

Run with `node scripts/probe-supabase-readonly.mjs` (read-only, refuses local URLs, prints no secrets).

| Check | Result |
|---|---|
| Connectivity (secret key) | OK |
| Migrations 1 and 2 | Applied (core tables, RLS, storage buckets present) |
| Migrations 3a/3b/3c | NOT applied: `slack_digests`, `digest_items`, `digest_item_sources`, `approval_invalidations`, `publish_events` and all six RPCs are missing |
| `admin_users` | Empty: no admin exists |
| December 2026 edition | Present, status `draft`, untouched |
| RLS: publishable key reads draft edition | Blocked (returns no rows): correct |
| Storage | `newsletter-media` (public), `slack-imports` (private) exist |
| Public signup | **ENABLED** (`disable_signup=false`). Must be disabled in Supabase Dashboard > Authentication > Providers/Sign In before admin creation |
| NEXT_PUBLIC_SITE_URL, CRON_SECRET | Not set (hosting step) |
| ANTHROPIC_API_KEY | Present, unused (AI_PROVIDER=mock) |

Not verified against real Supabase: login, admin RLS paths, RPC behaviour (RPCs not deployed), dashboard writes.
Nothing was written to production by this probe.

## 11. Execution checklist (2026-12-16)

Status words: COMPLETE · TESTED LOCALLY · VERIFIED AGAINST PRODUCTION (read-only) · AWAITING MY APPROVAL · BLOCKED.

| Item | Status |
|---|---|
| Real Supabase reachable, migrations 1+2 present, RLS blocks anon from the draft edition | VERIFIED AGAINST PRODUCTION (read-only REST) |
| Preflight (REST equivalents): settings row, both channel rows, 3c columns NULL, no dedupe collisions, December draft with 10 stories | VERIFIED AGAINST PRODUCTION (read-only). Checks needing the SQL editor (trigger names, pg catalog) still to run |
| Migrations 3a / 3b / 3c | AWAITING MY APPROVAL (one at a time) |
| Rollback script `supabase/proposed/down_3a_3b_3c_rollback.sql` | COMPLETE, **untested** (not run in PGlite or production) |
| December fingerprint `node scripts/verify-december-readonly.mjs` (baseline `304ab5484aaf853a`: status draft, 4 sections, 10 stories) | COMPLETE; run before and after each migration |
| Admin accounts (Nidhi, Anshika) | BLOCKED: need official emails + approval; disable public signup first |
| Disable public signup (Supabase Dashboard > Authentication) | AWAITING MY ACTION (probe shows it enabled) |
| AI audit: key read only from `ANTHROPIC_API_KEY` in server code; no client file references secrets; no NEXT_PUBLIC secret; `.env*.local` git-ignored; no key logging; default `mock` | COMPLETE (code audit). Real API call: AWAITING MY APPROVAL |
| Cron endpoint `GET /api/cron/ingest` (Bearer `CRON_SECRET` min 24 chars, fails closed; 503 unless `SLACK_INGEST_ENABLED=1`; counts-only responses; no schedule registered) | TESTED LOCALLY (auth unit test) only; not deployed |
| Slack ingestion, approvals, parser, mock AI, dashboard | TESTED LOCALLY (PGlite / fakes / stand-in); not real Slack or Supabase |
| Vercel deploy, scheduler, routine resume, flags, publishing, seed→DB switch | AWAITING MY APPROVAL |

### Hosting notes (Vercel)
Suitable for this App Router app (server actions, route handlers, `proxy.ts`). The cron route sets `maxDuration = 300`, which needs a paid plan; otherwise run ingestion from another scheduler. Set in Vercel (Production only): `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `NEXT_PUBLIC_SITE_URL`, `SLACK_BOT_TOKEN`, `CRON_SECRET` (32+ random chars; Vercel sends it as `Authorization: Bearer`), `NEWSLETTER_DATA_SOURCE=seed`, `AI_PROVIDER=mock`, all feature flags unset. Never set `NEXT_DIST_DIR`. No cron schedule is in `vercel.json`; add one only on approval. Rollback: Vercel Instant Rollback; turning flags off stops ingestion immediately. Monitoring: Vercel logs, the `automation_logs` table, an uptime check on the public site, alert on non-200 from the cron.

### Approval packets (each needs its own yes)
1. **Apply 3a**: run preflight in the SQL editor, record the December fingerprint, paste the 3a file (single transaction), re-run the fingerprint, run `supabase/verify_catalog.sql`. Impact: 5 new tables, new columns, 5 functions, `approvals_guard` trigger, two metadata UPDATEs. Rollback: down script, 3a section (clean while no digests exist).
2. **Apply 3b** (after 3a verified): publish gate replaced, published editions read-only, edits invalidate approvals, December dashboard-write protection. Rollback: down script 3b section plus re-creating the old `guard_edition_status`.
3. **Apply 3c** (optional): drops two NULL columns.
4. **Create two admin accounts** (needs emails): `node scripts/create-admin.mjs --email … --name … --role admin --slack …`, after signup is disabled.
5. **Real Anthropic test**: one digest item, about 2 calls, roughly 3k input and 1k output tokens each (cents; set `AI_USD_PER_MTOK_*` for an exact estimate), `AI_MAX_CALLS_PER_RUN=3`, model `claude-sonnet-5-5`. Needs your spend cap.
6. Deploy; cron schedule; resume routine; first genuine digest dry-run then ingest; each flag; publish; switch off seed.

## 12. Second execution pass (2026-12-17): what changed and what was proven

**Public signup:** you reported it disabled. A read-only call to `/auth/v1/settings` now independently shows `disable_signup: true` (VERIFIED AGAINST PRODUCTION, read-only).

**Security fix found by review (before anything was applied):** Postgres grants EXECUTE on new functions to everyone by default. In 3b the SECURITY DEFINER function `bump_edition(uuid)` was therefore callable as an API RPC by any caller, which could have been used to invalidate approvals; 3a's `edition_blockers` / `has_valid_edition_approval` were not revoked from `public`/`anon`. Fixed in the proposed 3a and 3b (revokes added), covered by a new database test and by the post-migration verification queries. Not yet applied anywhere.

### SQL Editor procedure (repeat per migration; stop at the first failed check)
Before 3a: `node scripts/verify-december-readonly.mjs` (expect fingerprint `304ab5484aaf853a`), then paste `supabase/proposed/preflight_readonly.sql` and read every "expect" line.
For each of 3a → 3b → 3c, in a new SQL Editor tab: (1) paste the whole migration file and Run (each file is one transaction: an error leaves nothing applied); (2) paste the matching `verify_after_3a.sql` / `verify_after_3b.sql` / `verify_after_3c.sql`: every row must be `ok = true`; (3) `node scripts/verify-december-readonly.mjs 304ab5484aaf853a` must not print MISMATCH; (4) only then ask for the next migration. If a check fails: stop, do not continue, report the failing row.

### Rollback (proven in PGlite only)
`supabase/proposed/down_3a_3b_3c_rollback.sql` is tested by `rollback.test.mjs`: after applying 3a+3b+3c to a disposable database, running it restores columns, constraints, indexes, triggers, function bodies, policies and RLS flags to exactly the migration-1+2 state, and a December-like seed edition (edition, sections, stories) is byte-identical. The test found three real bugs in the first draft of the script (drop order, missing publish-gate body, original status list not restored); they are fixed. Limits: it **destroys** any digest, approval-invalidation and publish-event data created after 3a; it refuses (changes nothing) if Slack-only approvals, Slack-approved editions or `resolved` missing-content requests exist (a second test proves this). Never run on production without a fresh backup; behaviour on real Supabase is unproven.

### Admin invitation workflow (no password is ever chosen or printed)
`create-admin.mjs` creates the Auth user with an unrecoverable random password and the `admin_users` row, then emails a set-password link; `--dry-run` previews; `--resend` re-sends; it refuses while signup is enabled. The link lands on `/admin/auth/callback` (token exchange) then `/admin/set-password` (min 12 characters, session + admin row required). **One-time Supabase dashboard setup, needed before the first invite:** Authentication > Email Templates > "Reset Password": set the link to `{{ .SiteURL }}/admin/auth/callback?token_hash={{ .TokenHash }}&type=recovery`; Authentication > URL Configuration: set Site URL to the production URL and add `<site>/admin/auth/callback` to Redirect URLs. Supabase's built-in email sender only delivers to project team members and is heavily rate-limited, so configure a custom SMTP sender before inviting anyone outside the Supabase team. Status: TESTED LOCALLY only (password policy unit tests, typecheck, build; browser suite for the login paths). The email link round trip has NOT been exercised against real Supabase Auth. Inputs I need: Nidhi's and Anshika's official email addresses (Slack IDs `U0B2DH0MZ2A`, `U0C3CJ4NT52` are already known) and your approval to create the accounts.

### Anthropic readiness (no API call made)
Key: present in `.env.local` (not printed), read only in `src/lib/ai/newsletter-ai.ts` on the server, git-ignored by `.env*.local`, not referenced by any client component or `NEXT_PUBLIC_*` variable, never logged. `AI_PROVIDER=mock` stays the default. Proposed first real test (needs your approval and cap): `AI_PROVIDER=anthropic AI_MAX_CALLS_PER_RUN=3`, model `claude-sonnet-5-5`, via `npm run ingest:dry-run` on ONE genuine digest item (no database writes; privacy filter runs before any text leaves the machine). Upper bound: 3 calls x (about 2k input + 1.5k output max tokens) = about 6k input and 4.5k output tokens in total; the code hard-stops at the call budget and retries at most on 429/503/529. Dollar cost depends on the price you are billed; set `AI_USD_PER_MTOK_INPUT` / `AI_USD_PER_MTOK_OUTPUT` and the run reports an exact estimate. Suggested cap: USD 1.00 for this test.

### Slack readiness (real Slack read-only; nothing posted)
`scripts/inspect-digest-channel.mjs` and `ingest-dry-run.mjs` were run read-only against `#newsletter-pg` with the existing bot token: channel is private, bot is a member, history complete, 6 messages, **0 digest roots**: the single routine message ("The Mesa Brief, Edition 01 …") is not in the digest format, so nothing would be ingested. No genuine digest exists yet. Parser, dedupe, validation, incompleteness, test-digest rejection, idempotency and decision rules are TESTED LOCALLY (184 + 83 tests, 7 e2e with an in-memory fake Slack). The bot is never configured for `#general_mesa_squad`; the routine is untouched and paused.

### Cron endpoint
`npm run test:cron` (local production build, dummy credentials, all service URLs/tokens overridden): 7/7 pass: 401 without/with wrong/malformed secret, 401 when no `CRON_SECRET` is configured, 503 while `SLACK_INGEST_ENABLED` is off, 500 with a generic body and a name-only log line when ingestion is enabled but fails. No schedule is registered anywhere.

### Vercel compatibility
Next 16 App Router, server actions, route handlers and `proxy.ts` all run on Vercel's Node runtime. Required environment (Production scope only; secrets as "Sensitive"): see section 11. Pre-deploy checklist: `NEXT_PUBLIC_SITE_URL` = final URL; Supabase Site URL/redirect configured; `CRON_SECRET` set before any schedule is added; flags unset; `NEWSLETTER_DATA_SOURCE=seed`. Deployment rollback: Vercel Instant Rollback to the previous deployment; disabling `SLACK_INGEST_ENABLED` stops cron work immediately. A `vercel.json` cron entry is deliberately not committed; adding one is the "register schedule" approval.

## 13. Preflight progress (2026-12-17)

- Preflight check 8 was run in the production SQL Editor by the project owner: exactly ONE old approval CHECK matched, `newsletter_editions_check`. 3a's text-match drop will therefore remove exactly that constraint. (Reported by the owner; not independently re-run from this session.)
- Checks 1-7 still need their real SQL Editor results (check 4 and the 6a/6b catalog checks are mandatory). Nothing has been applied; 3a, 3b and 3c each still need separate approval.

## 14. Admin invitation eligibility policy (2026-12-18)

- **Eligible addresses:** only `@mesaschool.co` (exact domain; no subdomains, no look-alikes such as `mesaschool.co.in` or `mesaschool.co.evil.com`). Gmail, Outlook, Yahoo and every other domain are refused.
- **Single source of truth:** `ALLOWED_ADMIN_EMAIL_DOMAINS` in `src/lib/admin/email-policy.ts`. `scripts/create-admin.mjs` calls `checkAdminInviteEmail` before anything else (including `--dry-run` and `--resend`).
- **Eligibility is not access.** A matching domain grants nothing. Dashboard access still requires BOTH a Supabase Auth identity and an `admin_users` row, which only the invitation script creates (run by the owner with the service key, and only while public signup is disabled). Login, `requireAdmin`, the proxy and RLS never read the domain list; a test asserts this.
- **Public signup stays disabled;** newsletter visitors have no Auth identity and no `admin_users` row, so they cannot reach `/admin`.
- **Roles and Slack mapping are unchanged** (`--role`, `--slack`).
- **Not enforced in the database.** A CHECK on `admin_users.email` would be a migration and is deliberately NOT included; proposed only as optional hardening, needing approval.
- **No dashboard "invite" screen exists.** Invitations are the CLI script only. The "existing Full Admin invites" rule is therefore satisfied by the owner running the script; building an in-dashboard invite action would be a separate, approved feature.

## 15. Notifications Phase 1 (local only, 2026-12-21)

Owner decisions: notifications and all testing use the existing `#newsletter-pg` (C0CN3CL9Y1Z) only; no separate workspace or sandbox channel; `#general_mesa_squad` (C04RK5MMX18) stays strictly read-only; production and staging data stay isolated; sample content is clearly labelled and cannot contaminate the real January 2027 newsletter. Built and tested locally against PGlite and a fake Slack; **nothing applied, nothing sent, no flags on, no Slack permission or token changed.** Full details: `docs/notifications-phase1.md`. Proposed migration 3d (with verify, preflight and rollback files) is in `supabase/proposed/` and needs separate approval, after 3a and 3b.

## 16. Notifications Phase 2 — clarification replies and proposal-first revisions (local only, 2026-12-22)

Built and tested locally against PGlite, a recording fake Slack and the mock AI. **Nothing applied, nothing sent, no flags on, no Slack permission or token changed, no routine resumed, nothing deployed or committed.** Proposed migration 3e (with preflight, verify and rollback files) is in `supabase/proposed/` and must be applied **after** 3a, 3b and 3d, each with separate approval. Reply reading and regeneration have no route, cron or flag: they are library code only. Full details: `docs/clarifications-phase2.md`.

A bug in the still-unapplied 3d was found and fixed during this phase (its sample/environment guard triggers were not `SECURITY DEFINER`, so a dashboard admin inserting an edition would have been refused). Anyone who reviewed the earlier 3d file should re-read it; its hash changed.

## 17. Phase 3 — dashboard and revision review (local only)
See `docs/dashboard-phase3.md`. Before activation: re-review the edited 3d (settings guard now covers `request_channel_id` and `approval_channel_id`) and 3e (audit table, `revision_is_current`). Apply order is unchanged and each step needs separate approval: 3a → 3b → (3c) → 3d → 3e. Nothing from Phase 3 was applied.
