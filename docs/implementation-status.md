# Matcha at Mesa: automation implementation status (16 Dec 2026)

> **Channel policy updated 2026-12-24.** `#general_mesa_squad` (C04RK5MMX18) is now the READ-ONLY content source, read by the app with `SLACK_READER_TOKEN`. `#newsletter-pg` (C0CN3CL9Y1Z) is the only channel the app writes to, with `SLACK_NOTIFIER_TOKEN`. Statements below that say the app never reads `#general_mesa_squad`, or that one bot token is used, describe the earlier design. See `slack-architecture.md` section 0.


Nothing here is deployed, published, applied to the live database, or sent to Slack. Status words are used strictly:

- **Implemented**: code exists, type-checks, lints, and its pure logic is unit-tested.
- **Mocked**: runs against a mock provider or fake; not exercised against the real service.
- **Awaiting credentials / approval**: ready but blocked on something only the owner can supply or approve.
- **Not implemented**.

"Tests pass" never means "production-ready". The database-facing code has **not** been run against a database.

## 1. Pipeline status

| Stage | Status | Notes |
|---|---|---|
| Routine posts digest | **Paused, unchanged, never run** | No digest exists in `#newsletter-pg` yet. |
| Slack read-only client | Implemented, exercised once for real | `src/lib/slack/client.ts`. Four read methods only. Locked to `C0CN3CL9Y1Z`. Real run: auth, channel info, history (6 messages, complete). |
| Digest parser | Implemented | 184 tests. Unchanged this phase except the isolation guard. |
| Ingestion (dry run) | Implemented, run once for real | `npm run ingest:dry-run`. Result: 0 digests (none posted). Mocked tests cover pagination, forged replies, duplicates, incomplete and test digests. |
| Ingestion to Supabase | **Awaiting approval** (migration 3a) | `persist.ts` and `db-rows.ts` exist behind `DB_INGEST_ENABLED=0`. Row mapping is unit-tested; **inserts are untested** (no database). |
| AI processing | Implemented with a **mock** provider | Anthropic provider written, unit-tested with a fake `fetch`, never called. **Awaiting credentials** (`ANTHROPIC_API_KEY`) and a spending limit. |
| Newsletter story creation from AI drafts | **Not implemented** | The AI output is not yet written into `newsletter_stories`. See section 6. |
| Missing-content workflow | Implemented (tracking only) | Create, record response, resolve. Slack posting is not wired: the message is only drafted (a queue and a fake-Slack-tested poster exist locally, see `docs/notifications-phase1.md`). Clarification replies and proposal-first revisions exist as tested library code and a proposed migration 3e (`docs/clarifications-phase2.md`); no entry point, nothing applied. Needs migration 3a for new columns. |
| Admin dashboard | Implemented, built, **not exercised in a browser or against the DB** | Edition page, filters, story editor, sources, clearance, requests, approvals, publish. |
| Approval service | Implemented (pure rules unit-tested) | Dashboard path only. No Slack approvals. Needs 3a. Off by default (`FEATURE_APPROVALS`). |
| Publishing and rollback | Implemented, **untested against a DB**, off by default | Needs 3a and 3b. `FEATURE_PUBLISHING`. |
| Slack notifications / approval requests | **Not implemented, by instruction** | Needs your explicit permission. |
| Scheduling / cron | **Not implemented** | No endpoint, no `CRON_SECRET` use. |

## 2. Slack findings (read-only, no message sent)

- Bot: user `U0CSTT05THP`, bot id `B0CSRQYSLCA`, team `T04RG7HNKFF`. `#newsletter-pg` is private and the bot is a member.
- The real 1 Dec connector post carries `user=U0ARV4NN000`, `app_id=A08SF47R6P4`, and **no** `bot_id` or `subtype`. The parser's bot and subtype rejections therefore accept real routine posts; no rule was weakened.
- Added strictness: ingestion pins `app_id` (root and replies). A different app fails closed.
- The channel history holds one non-digest post (the 1 Dec intake), plus join events. Zero digests.
- `#general_mesa_squad` (`C04RK5MMX18`) was **never** contacted. It appears in code only as parser metadata. The client throws for any other channel before building a request.

## 3. Database: proposed versus applied

**Applied: nothing.** Live schema is migrations 1 and 2 only.

Proposed, stored in `supabase/proposed/` (outside `supabase/migrations/` so a push cannot pick them up), **untested on Postgres**:

| File | Contents | Risk |
|---|---|---|
| `20261216000003a_digest_ingestion_additive.sql` | `slack_digests`, `digest_items`, `digest_item_sources` (global unique `source_key`), `approval_invalidations`, `publish_events`; new columns on `slack_channels` (access method), `content_sources` (digest link, verification), `story_approvals` (hash, Slack ID, expiry), `missing_content_requests` (fields, resolution, draft text), `newsletter_editions` (content version); RLS and grants | Additive. One CHECK constraint on `missing_content_requests` is replaced by a superset. |
| `20261216000003b_content_invalidation_and_rollback.sql` | Triggers that withdraw approvals on content change; replaces `guard_edition_status()` to allow rollback; `rollback_published_edition()` | **Changes the publish gate.** Needs explicit sign-off. |

Requirement map: digest provenance, source references and Slack timestamps (`slack_digests`, `digest_item_sources`); digest ids and duplicate prevention (`digest_id` unique, `source_key` unique, `(channel_id, root_ts)` unique); ingestion status (`slack_digests.ingest_status`); processing status (`digest_items.processing_status`); story-to-source (`content_sources.digest_source_id`, `digest_items.story_id`); approval history (`story_approvals`, append-only, plus `approval_invalidations`).

Pre-migration behaviour: story editing, missing-content create and respond, and the dashboard read paths use only existing columns where possible. Approvals, publishing, source verification and resolving requests fail with a clear "needs migration 3" message.

### The six outstanding architecture decisions

| # | Question (from `docs/slack-architecture.md` §10) | Implemented as | Your confirmation |
|---|---|---|---|
| 1 | Drop the unused `request_channel_id` and `approval_channel_id`? | **Not dropped** (kept out of 3a; destructive) | Needed |
| 2 | `APPROVE` approves only, or approves and publishes? | Approve only; publishing is separate | Needed |
| 3 | `REJECT` as a new edition status? | **Not added.** Edition reject is recorded as `changes_requested` plus a rejected decision row | Needed |
| 4 | Either Nidhi or Anshika sufficient? | Yes. The first valid decision wins | Needed |
| 5 | Slack member IDs | Known: `U0B2DH0MZ2A`, `U0C3CJ4NT52` | Done |
| 6 | Approval expiry | 168 hours (7 days) | Needed |

## 4. Approval and publishing rules as built

- Approver identity is the **Slack ID** on `admin_users.slack_user_id`, and must be one of the two IDs. An admin without a Slack ID cannot approve. The routine's account `U0ARV4NN000` cannot approve. Names are never used.
- Admin accounts were **not created**. Until official emails and the auth method are confirmed and a Slack ID is stored on an admin row, nobody can approve.
- Each decision stores the content hash. A later content change makes it "stale" and it no longer counts. Expired approvals do not count. First valid decision wins.
- Story edits withdraw story approval and send an approved edition back to awaiting approval (app level now; trigger in 3b adds the database-level guarantee).
- Publish needs: flag on, full admin, edition `approved`, a current valid approval, and the slug typed. The audit row is written first; if it fails nothing publishes.
- `december-2026` is protected from publish, rollback and edit in this workflow.

## 5. Security findings

1. Resolved: real connector posts carry `app_id` but no `bot_id`/`subtype`; parser rules stay.
2. Hardening added: app-id pin, reply dropping, fail-closed pagination, read-only client with a hard channel lock.
3. Open: the routine can emit `@channel` or `@user` mentions verbatim inside digests (propose fenced code blocks) and the 30-day scan window leaves a 1-day gap (propose scanning from the previous `scan.to`). Both need routine prompt edits, **not made**, **need your approval**.
4. Open: a story approval only guards one story's content. Section settings, the cover and the intro are covered only by the edition-level hash.
5. Open: `slack_message_ts` on `story_approvals` is unused until Slack approvals exist; there is no live Slack approval path to attack today.
6. Open: the privacy filter is regex based and conservative (it errs toward excluding, for example the word "bonus"). It is a first line, not a guarantee. It also redacts any 10-digit number, which could alter a large money figure; admin review is required.
7. Open: `SLACK_BOT_TOKEN` exists in `.env.local`; keep it out of git (`.env*.local` is ignored). Rotate if it was ever shared.
8. Open: "source verified" cannot be machine-checked (the bot cannot read the source channel). It is a human attestation.

## 6. Blockers and what is not done

| Item | Blocker |
|---|---|
| Apply migrations | Your approval, and a local or branch Postgres test first (none available here) |
| Real AI processing | `ANTHROPIC_API_KEY`, model choice, spending limit |
| Turn AI drafts into stories | Not built. It needs migration 3a (to link `digest_items` to `newsletter_stories`) and a decision on edition creation (one draft edition per month, section rows) |
| Admin accounts | Official emails and auth method; each approver's Slack ID stored on their row |
| Slack missing-content and approval messages | Your explicit permission, and a finalised message template |
| Hosting, scheduler | A hosting decision. Nothing scheduled exists |
| First real digest | The routine is paused; a digest has never been posted, so the parser has not met real routine output |
| Monitoring, error reporting, backups | Not set up. Supabase backups depend on the plan; confirm Point-in-Time Recovery |

## 7. Environment variable checklist

| Variable | Needed for | Secret | Default |
|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | app | no | set |
| `SUPABASE_SECRET_KEY` | server-only writes (ingest) | **yes** | set |
| `NEXT_PUBLIC_SITE_URL` | share links | no | localhost |
| `NEWSLETTER_DATA_SOURCE` | `seed` or `supabase` for the public site | no | `seed` |
| `SLACK_BOT_TOKEN` | read-only ingestion | **yes** | set locally |
| `SLACK_TRUSTED_APP_IDS` | override the pinned app id | no | `A08SF47R6P4` |
| `SLACK_INGEST_ENABLED` | allow ingestion from server code | no | off |
| `DB_INGEST_ENABLED` | write digests to Supabase | no | off |
| `AI_PROVIDER`, `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`, `AI_MAX_CALLS_PER_RUN` | AI | key: **yes** | `mock` |
| `FEATURE_APPROVALS`, `FEATURE_PUBLISHING` | dashboard controls | no | off |
| `CRON_SECRET` | any scheduled endpoint | **yes** | not used (no endpoint) |
| `SLACK_SIGNING_SECRET` | Events API, only if live Slack approvals are built | **yes** | not used |

Set secrets in the host's secret store, never in client code or git. Only `NEXT_PUBLIC_*` values may reach the browser.

## 8. Recommended deployment sequence

1. Review this document and the two proposed migrations. Answer the six decisions.
2. Create a Supabase branch or local Postgres; apply 1, 2, 3a, 3b; run the SQL checks and add database integration tests (**not yet written**).
3. Inspect the first real digest read-only (needs the routine to run once: **your approval**, separately).
4. Apply 3a (then 3b) to the live project after approval; set `DB_INGEST_ENABLED=1` only for a supervised run.
5. Provide AI credentials and a budget; switch `AI_PROVIDER=anthropic` for one supervised run; review drafts in the dashboard.
6. Create admin accounts once emails and auth are confirmed; store each approver's Slack ID.
7. Enable `FEATURE_APPROVALS`; dry-run an approval on a throwaway edition (not December 2026).
8. Choose hosting; deploy (**your approval**); only then consider a scheduler and `CRON_SECRET`.
9. Enable `FEATURE_PUBLISHING` and `NEWSLETTER_DATA_SOURCE=supabase` for the first real publish (**your approval**).

---

## Final implementation status (automation phase)

### Verified by running tests (no network, no live Slack, no live Supabase)
- `npm test` = 184 parser + 80 app + 26 database + 7 end-to-end tests; `npm run lint`, `npm run typecheck`, `npm run build` clean.
- Database tests run the real migrations 1, 2 and proposed 3a/3b/3c in PGlite (in-process Postgres), including RLS, triggers and service-role-only RPCs.
- End-to-end test (in-memory fake Slack): digest -> ingest -> mock-AI drafts -> admin edit under RLS -> approval/rejection in the digest thread by Nidhi or Anshika -> invalidation on content change -> re-approval -> 7-day expiry -> manual publish -> rollback. The December 2026 seed fingerprint is unchanged.

### NOT exercised (do not treat as verified)
- Real Slack write/read of a live digest by the bot; real Anthropic calls; the live Supabase database; the paused routine; deployment/scheduler.

### Migrations (`supabase/proposed/`, NOT applied; need explicit approval)
- 3a additive ingestion + approvals (also data changes: mark C04RK5MMX18 `connector_digest`; set `newsletter_channel_id`, `admin_slack_ids`, `approval_expiry_hours`).
- 3b content-version invalidation, read-only published editions, rollback RPC.
- 3c drops redundant `request_channel_id` / `approval_channel_id` (refuses if either holds data).

### Rules as implemented
Approve never publishes; either approver, first valid decision wins; ambiguous replies ignored; approvals expire after 168 h; any content change withdraws approval; decisions record Slack user, timestamp, channel and thread; the custom bot is read-only and locked to C0CN3CL9Y1Z.

### Flags (all off by default)
SLACK_INGEST_ENABLED, DB_INGEST_ENABLED, AI_PROVIDER (mock), FEATURE_APPROVALS, FEATURE_PUBLISHING.

### Commands once authorised
1. Apply 3a, 3b, 3c in order (Supabase SQL editor or CLI), after review.
2. Create admin accounts (official emails + Slack IDs for Nidhi U0B2DH0MZ2A and Anshika U0C3CJ4NT52).
3. `npm run ingest:dry-run` (read-only) then set `SLACK_INGEST_ENABLED=1`, `DB_INGEST_ENABLED=1`, `FEATURE_APPROVALS=1`; use "Sync from Slack" on the edition page.
4. Optional: `AI_PROVIDER=anthropic` + `ANTHROPIC_API_KEY` after approval.
5. Resume the routine only when approved; `FEATURE_PUBLISHING=1` only when ready to publish.

---

## Pre-activation preparation (latest)
See `docs/pre-activation.md` for the migration review, configuration table, admin-account steps, AI activation requirements, first-digest validation procedure and the approval list. Changes in this pass: migrations wrapped in single transactions; 3b blocks dashboard writes to the December 2026 seed at the database level (its live status is `draft`); read-only `preflight_readonly.sql`; `npm run check:config`; Anthropic provider rate-limit retry and token/cost logging; admin `loading`/`error` boundaries. Read-only live checks run: `npm run ingest:dry-run` (0 digests, history complete) and a counts-only schema compatibility check. Nothing was posted, applied, created or activated.


---

## Browser verification (latest)
The admin dashboard has now been driven in a real browser (Edge via playwright-core) against an isolated PGlite-backed stand-in for Supabase (not real Supabase, not production). Results, bugs found and fixed, and limits are in section 9 of `docs/pre-activation.md`. Run with `npm run test:browser`.

## Production integration status (2026-12-16)
2026-12-16 execution pass added `GET /api/cron/ingest` (disabled by default), `src/lib/cron/auth.ts` + test, `supabase/proposed/down_3a_3b_3c_rollback.sql` (untested), `scripts/verify-december-readonly.mjs`, `scripts/probe-supabase-readonly.mjs`, and fixed the stale December line in `preflight_readonly.sql`. See docs/pre-activation.md sections 10-11. Real Supabase reachable; migrations 3a/3b/3c pending approval; no admins; signup still enabled; all flags off; routine paused; nothing published.

## 2026-12-17 second execution pass
Local results (mock / PGlite / local stand-in; NOT production): npm test = 184 digest + 85 app + 32 database + 7 e2e, all pass; browser suite 38/38 (Edge, local stand-in); cron test 7/7 (local build, dummy credentials); lint, typecheck, build clean (build run with NEXT_DIST_DIR=.next-local-test because OneDrive locks `.next`).
Added: PGlite rollback test (+ fixed three bugs it found in the rollback script), post-migration verification SQL with tests, revokes closing RPC exposure of `bump_edition`/`edition_blockers`/`has_valid_edition_approval` in proposed 3a/3b, emailed set-password admin flow (`/admin/auth/callback`, `/admin/set-password`; `create-admin.mjs` no longer prints passwords and refuses while signup is enabled), cron local test, README script table.
Production reads only (VERIFIED AGAINST PRODUCTION): public signup now disabled; migrations 3a/3b/3c still not applied; no admin users; December unchanged (fingerprint 304ab5484aaf853a); `#newsletter-pg` has no genuine digest (dry run: 0 roots). Details: docs/pre-activation.md section 12.
