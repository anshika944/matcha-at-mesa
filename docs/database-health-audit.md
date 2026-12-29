# Database Health Audit

## Result

The real database was not inspected. This session has no Supabase credentials and connecting needs approval (Gate B). Nothing in this document describes real production data. The live schema is expected, from the repository, to be migrations 1 and 2 only. That is unverified.

## What Was Checked Locally

| Item | Result |
|---|---|
| Migrations 1 and 2 plus 3a to 3g build cleanly in a disposable PGlite database | Pass |
| 3d to 3g constraints and triggers against synthetic data | Pass (`test:db` 193 of 193) |
| Rollback chain with representative data | Pass |
| Existing live data compatibility with the new constraints | Not tested, no access |

## Read-Only Audit Procedure (Owner Or Approved Session)

Run in the Supabase SQL editor with a read-only role. No statement below writes. Report counts only.

| Check | Query Idea | Wanted |
|---|---|---|
| Migration history | `select version from supabase_migrations.schema_migrations order by 1` | Only 1 and 2 |
| Tables, columns | `information_schema.columns` for `public` compared with `supabase/verify_catalog.sql` | No drift |
| RLS | `select relname, relrowsecurity from pg_class where relnamespace='public'::regnamespace and relkind='r'` | All true |
| Editions | `select status, count(*) from newsletter_editions group by 1` | Counts only |
| Years outside 2024 to 2100 | `select count(*) from newsletter_editions where year not between 2024 and 2100` | 0, else 3d would fail |
| Sample-year rows (2090 or later) | `select count(*) from newsletter_editions where year >= 2090` | 0 in production |
| Duplicate slugs | `select slug, count(*) from newsletter_editions group by 1 having count(*)>1` | None |
| Orphan stories | stories whose `edition_id` or `section_id` has no parent | 0 |
| Published editions | `status='published'` count, and any without an approved row | Document each |
| Existing publish and approval tables | Whether `story_approvals`, `publish_events` exist and their row counts | Matches 3a and 3b expectations |
| Stories with source rows vs without | Counts | Informational |
| Timestamps | Columns typed `timestamptz`, any `timestamp` without zone | All `timestamptz` |
| December 2026 seed | `node scripts/verify-december-readonly.mjs 304ab5484aaf853a` | No MISMATCH |
| Feature settings | `automation_settings` if present | All flags false |

Do not run `scripts/verify-live.ts`.

## Backup Recommendations

| Step | Detail |
|---|---|
| Before anything | Supabase point-in-time backup or a `pg_dump` of the `public` schema and `storage.objects` metadata, stored outside the project |
| Restore test | Restore the dump into a scratch project once and confirm December 2026 fingerprint `304ab5484aaf853a` |
| Retention | Keep the pre-migration dump until staging and production runs are accepted |

## Risks

| Risk | Impact | Action |
|---|---|---|
| Unknown live schema drift | A migration could fail partway | Run preflight scripts first. They are read-only |
| Rows with year outside 2024 to 2100 | 3d constraint failure | Preflight check above |
| Real editions with a year of 2090 or later | Environment rule in 3d would refuse them in production | Preflight check above |

## Update For The Source Channel Milestone (2026-12-24)

The real database was not accessible from this session, so no real audit was run. No finding below comes from a real database.

| Item | State |
|---|---|
| Real database audit | Not run. Needs Gate B and the owner running `preflight_readonly.sql` and the per-migration preflights |
| New preflight | `preflight_3h_readonly.sql` (tested on a disposable database) |
| New verify | `verify_after_3h.sql` (tested, and shown to detect a wrong grant and a wrong channel access method) |
| Expected shape before 3h | 3d to 3g applied. Outbox rows all kind `missing_info_request` with a thread. 3h objects absent |
| Data touched by 3h | `slack_channels` source row access method only. All other changes are new columns, constraints and functions |
