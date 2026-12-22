# Phase 3 — Admin dashboard and revision review (local only)

Status: implemented and tested locally (PGlite, local stand-in backend, mock AI, fake data). Nothing was applied to Supabase, Slack or Vercel.

## Screens (all under `/admin`, all server-rendered with the signed-in admin's session, so RLS applies)
| Screen | Path | Who |
|---|---|---|
| Editions home: SAMPLE badge, proposal and open-request counts, read-only protected settings | `/admin` | any admin or editor |
| Edition overview + story management (search, section and status filters, origin and source labels) | `/admin/editions/[slug]` | any admin or editor |
| Clarifications: requests, awaited fields, validated answers, reply audit | `.../clarifications` | any admin or editor |
| Revisions list (status, section, search) | `.../revisions` | any admin or editor |
| Revision review: original / current / proposed, side-by-side or unified diff, answers used, gaps, history; two-step accept and discard | `.../revisions/[id]` | read: any admin or editor; decide: full admin only |
| Activity: append-only audit of accepts, discards and stale refusals | `.../activity` | any admin or editor |

## Workflow
digest → missing info → requests → replies → **proposal** → admin review → accept (chosen fields) or discard → editorial workflow → re-approval if content changed → publishing stays a separate manual action. Accepting or discarding never publishes, never approves and never queues a Slack message.

## Safeguards
- `acceptRevisionAction` / `discardRevisionAction` call `requireFullAdmin()`, validate slug and uuid, and require a `confirm` field that only the second screen sends. The database repeats the role check (`accept_revision`, `discard_revision`), so an editor, an anonymous caller or a forged request is refused even if the UI is bypassed (tested).
- Accept applies only the ticked fields. A story edited after the proposal was written is **never overwritten**: the database returns `stale`, supersedes the proposal and writes an audit row. The screen shows the stale warning and offers only Discard.
- A content change withdraws approval through the existing 3b triggers. The AI original stays in `ai_original`; the pre-accept values are stored in the revision (`applied_before`).
- Consent and photo clearance are shown as "dashboard attestation only". A Slack reply is never accepted for them.
- Protected settings (environment, approver IDs, channel IDs, notification kill switch) are shown read-only with no IDs rendered. No dashboard code writes `automation_settings` (static test), and the database guard refuses dashboard writes (DB test).
- No dashboard code reads secrets, uses the service role or touches the outbox (static test).
- SAMPLE editions (year >= 2090) show a banner; the database refuses to publish them.

## Database changes proposed, NOT applied
- `3e` (edited): new append-only table `admin_audit_log`; `revision_is_current(uuid)` (admin-only); `accept_revision` and `discard_revision` now write audit rows (field names and codes only, never text). Down, preflight and verify files updated.
- `3d` (edited): **settings guard now also protects `request_channel_id` and `approval_channel_id`.** A new test showed a dashboard admin could previously change them. Anyone who reviewed the earlier 3d file should re-read it; its hash changed again.

## Local test auth
No new auth was added. The dashboard uses the existing admin login; locally that is the PGlite stand-in's GoTrue subset with `*@local.test` accounts. Production auth is unchanged.

## How to run
`npm run test:browser:phase3` (ports 54398 / 3101, build folder `.next-local-test-p3`, screenshots in `docs/screenshots/phase3/`). `npm run test:browser` is unchanged (38 steps).

## Test-infrastructure changes
- `scripts/local-test-backend.mjs`: migration list configurable via `LOCAL_BACKEND_MIGRATIONS` (default unchanged); `text[]` RPC arguments are sent as Postgres array literals.
- `.gitignore`, `eslint.config.mjs`, `tsconfig.json`: ignore `.next-local-test-p3`.
- One edit made necessary by the new UI, not a weakened assertion: the overview's section tiles are plain tiles, not links, because duplicate "Student Spotlight" links made the existing section-filter test ambiguous.

## Known gaps
- Mixed-state UI under real Supabase (PostgREST embedding, real auth cookies) is unverified; only the stand-in was exercised.
- Dashboard attestation form for consent/clearance is not part of this phase (existing story-page controls are unchanged).
- The overview dashboard is per edition; there is no cross-edition analytics view.
