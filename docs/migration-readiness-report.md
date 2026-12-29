# Migration Readiness Report

Nothing has been applied to any database. Hashes are the first 16 hex characters of SHA-256 over the file with LF line endings, recomputed on the date of this report.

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

| Rollback Order | Script | Needs `set app.confirm_backup='yes'` When |
|---|---|---|
| 1 | down_3g | Attestation history exists |
| 2 | down_3f | Attestations, reconciliation records or an unlocked edition exist |
| 3 | down_3e | Answers, audit rows or revisions exist |
| 4 | down_3d | Sent or in-flight outbox rows exist |
| 5 | down_3a_3b_3c | Resolved requests exist. They are copied to `rollback_resolved_requests_backup` first |

The last script refuses to run while any of 3d to 3g is applied.

## Review Findings

| Area | Finding |
|---|---|
| Dependencies | 3d to 3g build on each other in the order above. Chain tested on a disposable database with data present |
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

## Migration 3h (Source Channel And Draft Workflow)

| Item | State |
|---|---|
| File | `20261225000003h_source_channel_and_draft_workflow.sql`, hash `ffcfed264eb76de0` |
| Rollback | `down_3h_rollback.sql`, hash `58dfe6d6ee457309`. Refuses with data unless a backup is confirmed, then copies new rows to backup tables |
| 3a, 3b | Unchanged (`a95f32293295dd42`, `6d9ee9379fcc6b18`) |
| 3c | Still excluded (`a29b935f04e5ac0c`) |
| 3d to 3g | Unchanged at their latest hashes. 3h replaces three functions (`guard_outbox`, `enqueue_outbox`, `edition_blockers`) with the verbatim bodies plus the new rules |
| Disposable database tests | 15 tests: apply, outbox rules, source change rules, grants, rollback with data, preflight and verify, hash pins. Whole chain rollback (3h to 3a) matches the original schema |
| Defect found by these tests | The first rollback draft could not delete outbox rows because of the no-delete trigger. Fixed before pinning the hash |
| Applied anywhere | No |
| Order for staging (Gate D) | 3a, 3b, 3d, 3e, 3f, 3g, 3h, each with its preflight before and verify after |
