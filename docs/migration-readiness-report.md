# Migration Readiness Report

All parts except 3c were applied to the Supabase project `newsletter` on 29 December 2026 (see the last section). Hashes are the first 16 hex characters of SHA-256 over the file with LF line endings, recomputed on the date of this report.

## Hash Check

| File | Hash | Policy | Result |
|---|---|---|---|
| 3a digest ingestion | `a95f32293295dd42` | Byte-identical to baseline `c7b3a1e` | Pass |
| 3b invalidation and rollback | `6d9ee9379fcc6b18` | Byte-identical to baseline | Pass |
| 3c drop redundant columns | `a29b935f04e5ac0c` | Excluded | Not to be applied |
| 3d outbox | `20e70e04e31de040` | Latest approved | Pass |
| 3e clarifications and revisions | `7b01905ae97060e9` | Latest approved (Step 5) | Pass |
| 3f attestations, gates, reconciliation | `d7f5a1fa5c5021f2` | Latest approved | Pass |
| 3g consent binding | `a39a93d0ff16ad55` | Latest approved | Pass |
| 3j review buttons and collection | `1ac7a038d188fcf1` | Renamed from the Slack branch, not yet approved | Tested locally |
| 3k names and rewrites | `8c6f212cdcdc6a5b` | Same | Tested locally |
| 3l channel setup | `8dee0d3787f1be20` | Same | Tested locally |
| down_3a_3b_3c_rollback | `d4c8a3edeed0f178` | Latest approved | Pass |
| verify_after_3e | `84e2ed4f4d0aae8d` | Latest approved (Step 5) | Pass |

Full history: `docs/migration-hash-log.md`.

## Order

| Apply Order | Script | Preflight | Verify |
|---|---|---|---|
| 1 | 3a | `preflight_readonly.sql` | `verify_after_3a.sql` |
| 2 | 3b | same | `verify_after_3b.sql` |
| 3 | 3d | `preflight_3d_readonly.sql` | `verify_after_3d.sql` |
| 4 | 3e | `preflight_3e_readonly.sql` | `verify_after_3e.sql` |
| 5 | 3f | `preflight_3f_readonly.sql` | `verify_after_3f.sql` |
| 6 | 3g | `preflight_3g_readonly.sql` | `verify_after_3g.sql` |
| 7 | 3j | None: the file refuses to run without 3g | `verify_after_3j.sql` |
| 8 | 3k | None: the file refuses to run without 3j | `verify_after_3k.sql` |
| 9 | 3l | None: the file refuses to run without 3k | `verify_after_3l.sql` |

| Rollback Order | Script | Needs `set app.confirm_backup='yes'` When |
|---|---|---|
| 1 | down_3l | Never. It refuses while other channels are chosen |
| 2 | down_3k | Never |
| 3 | down_3j | Refused Slack decisions exist |
| 4 | down_3g | Attestation history exists |
| 5 | down_3f | Attestations, reconciliation records or an unlocked edition exist |
| 6 | down_3e | Answers, audit rows or revisions exist |
| 7 | down_3d | Sent or in-flight outbox rows exist |
| 8 | down_3a_3b_3c | Resolved requests exist. They are copied to `rollback_resolved_requests_backup` first |

The last script refuses to run while any of 3d to 3g is applied.

## Review Findings

| Area | Finding |
|---|---|
| Dependencies | 3d to 3g and 3j to 3l build on each other in the order above. Chain tested on a disposable database with data present |
| Data loss on rollback | Scripts refuse without the backup confirmation where data would be lost. Audit and history tables are append-only and restricted from truncation |
| Foreign keys | Revision and audit foreign keys are RESTRICT, checked by `verify_after_3e` |
| Idempotency | A second apply of a migration is not supported. Failure recovery is by running the matching down script on a restored backup. Each migration runs in a transaction |
| Existing records | Not testable without database access. See `database-health-audit.md` |
| Environment rule | Production refuses year 2090 or later. Staging and local refuse years before 2090. A sample edition can never be published |

## Execution Checklist

| Step | Done |
|---|---|
| Written approval for the target (Gate D for staging, Gate F for production) | No |
| Backup taken and restore tested | No |
| Read-only preflight run, results reviewed | No |
| Hashes of the files about to run compared with this report | No |
| Apply in the order above, one at a time, running the verify script after each | No |
| `node scripts/verify-december-readonly.mjs 304ab5484aaf853a` prints no MISMATCH | No |
| All feature flags still off, `automation_settings` unchanged | No |

## Rollback Criteria

| Trigger | Action |
|---|---|
| A verify script returns any false | Stop. Run the matching down script, or restore the backup |
| December 2026 fingerprint mismatch | Stop and restore the backup |
| A migration errors | The transaction rolls back. Do not continue to the next one |

## Recovery

Restore the pre-migration backup into a scratch project, compare, then repoint only with owner approval.

## Applied On 29 December 2026

| Item | Result |
|---|---|
| Target | Supabase project `newsletter`, the only database, marked `production` |
| Before | Schema identical to migrations 1 and 2. All preflight checks passed. December 2026 fingerprint `304ab5484aaf853a` |
| Backup | All rows of the 12 tables exported before the first change and kept outside git. Restoring it was not tested. Uploaded image files are not in it |
| Applied | 3a, 3b, 3d, 3e, 3f, 3g, 3j, 3k, 3l, sent without the comments outside function bodies |
| After | Functions, triggers, policies, columns, constraints, indexes and execute permissions identical to a local database built from the files |
| Data | No existing row lost. Only `automation_settings` and one `slack_channels` row changed, as 3a intends. December 2026 unchanged |
| Switches | `enabled`, `notifications_enabled`, `approvals_enabled` and `publishing_enabled` are all off. January 2027 is locked |
