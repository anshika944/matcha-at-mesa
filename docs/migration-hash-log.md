# Migration Hash Log (Phase 5)

Hash = first 16 hex characters of SHA-256 over the file with line endings normalised to LF. Baseline = commit `c7b3a1e` (reviewed in Phase 4). Full copies of the baseline files for 3d and 3e are kept in `docs/migration-baseline-c7b3a1e/`, and every baseline file is also in git history at `c7b3a1e`. No migration has been applied to any database.

## Step 1 (3d and 3e, SQL Fixes)

| File | Baseline | After Step 1 | Changed |
|---|---|---|---|
| 20261216000003a_digest_ingestion_additive.sql | a95f32293295dd42 | a95f32293295dd42 | No (enforced by a test) |
| 20261216000003b_content_invalidation_and_rollback.sql | 6d9ee9379fcc6b18 | 6d9ee9379fcc6b18 | No (enforced by a test) |
| 20261216000003c_drop_redundant_channel_columns.sql | a29b935f04e5ac0c | a29b935f04e5ac0c | No, stays excluded |
| 20261221000003d_automation_outbox.sql | b291903d364fe0aa | 20e70e04e31de040 | Yes |
| 20261222000003e_clarifications_and_revisions.sql | 12c79069fab60709 | 54e88d83f86bbdbc | Yes |
| down_3a_3b_3c_rollback.sql | 40473e01b4dcc0e8 | 40473e01b4dcc0e8 | No |
| down_3d_rollback.sql | c0ced02476a20818 | c0ced02476a20818 | No |
| down_3e_rollback.sql | 8986da25d9364cdc | 8986da25d9364cdc | No |
| preflight_readonly.sql | d4e9cc1fd95f83e6 | d4e9cc1fd95f83e6 | No |
| preflight_3d_readonly.sql | fa395c08a080bc86 | 08dfade36bb30b74 | Yes |
| preflight_3e_readonly.sql | cc1c0b5325b8df74 | cc1c0b5325b8df74 | No |
| verify_after_3d.sql | 259df94ae5ae95d2 | 8a2413547b78d33e | Yes |
| verify_after_3e.sql | 26752a19a0978533 | 82b77b2051273e9c | Yes |

## Explanations

| File | Finding | Change |
|---|---|---|
| 3d | H1, M1 | `guard_settings_protected` now compares every column as JSON instead of naming columns. Missing columns (3c) cannot break it, and a column added later is protected by default. A dashboard session may change only `updated_at` and four settings in the safer direction (`enabled` on to off, `dry_run` off to on, `notifications_enabled` on to off, `approval_expiry_hours` lower). All other settings are service role or migration only. |
| 3d | L2 | `revoke truncate on slack_outbox from service_role`. |
| 3e | M9 | `story_revisions` (story, edition, decided_by) and `admin_audit_log` (admin, edition, story, revision) foreign keys changed from CASCADE or SET NULL to RESTRICT. |
| 3e | L2 | `revoke truncate` from the service role on `slack_reply_audit`, `story_revisions`, `admin_audit_log`. |
| 3e | L4 | `apply_clarification`: the unused `message_at` parse was removed. A malformed `now` returns ignored (`bad_timestamp`). A unique violation on insert is rolled back and recorded as ignored (`concurrent_duplicate`). |
| 3e | L5 | `story_content_hash` length-prefixes every field. `record_revision_failure` now refuses deleted stories, the protected December edition and published or archived editions. |
| preflight 3d | H1 | Added informational statement 6: whether the old channel columns still exist. |
| verify 3d | M1, L2 | Added checks: guard compares every column, service role cannot truncate the outbox. |
| verify 3e | M9, L2, L5 | Added checks: all revision and audit foreign keys are RESTRICT, no truncate for the service role, hash is length-prefixed. |

## Behaviour Changes To Review

- A full admin could previously switch `dry_run` either way from the dashboard. Now only on is allowed. The existing test in `outbox.test.mjs` was updated for this, and the stricter behaviour is covered in `phase5-step1-db.test.mjs`.
- Existing test `rollback-3d.test.mjs` now expects five preflight statements (the new informational one).
- Deleting a story, edition or admin that has revisions or audit rows fails with SQLSTATE 23001 (restrict violation). It also failed before, through the immutability triggers, with a misleading message.
- Hash values from `story_content_hash` change. Nothing stores them yet because 3e is not applied.

## Step 2 (New Migration 3f)

3d and 3e were NOT changed in Step 2 (a test pins their Step 1 hashes). 3f replaces four functions from earlier migrations instead of editing those files.

| File | Baseline (c7b3a1e) | After Step 1 | After Step 2 | Status |
|---|---|---|---|---|
| 20261216000003a / 3b / 3c | a95f…, 6d9e…, a29b… | identical | identical | Unchanged, 3c stays excluded |
| 20261221000003d_automation_outbox.sql | b291903d364fe0aa | 20e70e04e31de040 | 20e70e04e31de040 | Unchanged in Step 2 |
| 20261222000003e_clarifications_and_revisions.sql | 12c79069fab60709 | 54e88d83f86bbdbc | 54e88d83f86bbdbc | Unchanged in Step 2 |
| 20261223000003f_attestations_gates_reconciliation.sql | none | none | d7f5a1fa5c5021f2 | New |
| down_3f_rollback.sql | none | none | a964a8b89884325a | New |
| preflight_3f_readonly.sql | none | none | f7d19489e9c4df91 | New |
| verify_after_3f.sql | none | none | fa9bfc62c1d618de | New |
| All other rollback, preflight and verify files | see above | see above | unchanged | Unchanged |

## What 3f Replaces (Exact Earlier Text Restored By The Rollback)

| Function | Earlier definition | Why replaced |
|---|---|---|
| guard_settings_protected | 3d (Step 1 text) | Safer-direction rule for the two new gate columns |
| guard_outbox | 3d | One extra door (failed to sent or queued) used only by the reconcile functions |
| edition_blockers | 3a | Attestations required, expired requests keep blocking |
| guard_edition_status | 3b | Database gates, publish only through publish_edition(), publish-time blockers check, direct archive refused |

`down_3f_rollback.sql` was generated from the exact text of those functions in the 3a, 3b and 3d files. A test applies 3f and its rollback and compares a full schema fingerprint (columns, constraints, indexes, triggers, function bodies, policies, RLS, table, column and function grants) with a database that never had 3f.

## Findings Addressed

| Finding | Where |
|---|---|
| H2 consent and photo clearance | consent_attestations, attest_consent, revoke_attestation, edition_blockers |
| H3 ambiguous Slack sends | outbox_reconciliations, reconcile_outbox, reconcile_outbox_service, guard_outbox |
| M3 flags in the database | approvals_enabled, publishing_enabled, guard_approval_flag, guard_edition_status |
| M4 publish-event integrity | publish_edition, publish_events grants and policy, append-only trigger, RESTRICT foreign key |
| M6 January 2027 | protected_editions, guard_locked_edition |

## Application Changes Needed By 3f (Not SQL)

| File | Change |
|---|---|
| src/lib/workflow/service.ts | publishEdition calls publish_edition(). If the function does not exist (3f not applied) it uses the earlier two-step path. |
| src/lib/workflow/editorial.ts | An expired request counts as open in the dashboard blockers, and may be cancelled. |

# Step 3: Migration 3g (Consent Binding And Requeue Once)

3f is byte-identical to Step 2 (`d7f5a1fa5c5021f2`). 3g replaces functions of 3f instead of editing it. 3a, 3b, 3d and 3e hashes are unchanged from Step 2, and 3c stays excluded. Nothing is applied anywhere.

| File | Before | After | Status |
|---|---|---|---|
| 20261224000003g_consent_binding_and_reconcile_controls.sql | none | `e1b10b700204c39e` | New |
| down_3g_rollback.sql | none | `5eda5f54fc3941ae` | New |
| preflight_3g_readonly.sql | none | `1d11ed4ac08743a0` | New |
| verify_after_3g.sql | none | `217b8f810493c91c` | New |

## What 3g Replaces (Exact 3f Text Restored By The Rollback)

| Function | Why replaced |
|---|---|
| guard_attestation | The new binding columns are immutable too |
| attest_consent (4 arguments, dropped) | New 7 argument version records person, attribution, use and the bound content |
| revoke_attestation | Writes the history event |
| edition_blockers | Judges each attestation by attestation_review and names missing, revoked and requires-review separately |
| reconcile_outbox_core | A requeue needs a note and can happen once per message |

## Application Changes Needed By 3g (Not SQL)

| File | Change |
|---|---|
| src/lib/workflow/attestations.ts | New service: report, attest, re-attest, revoke, reconcile, blocker panel |
| src/app/admin/attestations/actions.ts | New server actions, full admin only, explicit confirmation |
| editions/[slug]/consent, editions/[slug]/notifications | New pages |
| edition page, clarifications page, EditionNav | Blocker panel, real consent controls, new tabs and counts |
| src/lib/workflow/revisions.ts | openRequests counts expired requests |

# Step 4: Corrections And Remaining Findings

Nothing is applied anywhere. 3a (`a95f32293295dd42`), 3b (`6d9ee9379fcc6b18`) and 3d (`20e70e04e31de040`) are byte-identical to Step 3. 3c stays excluded (`a29b935f04e5ac0c`). 3f is byte-identical (`d7f5a1fa5c5021f2`).

| File | Step 3 | Step 4 | Why |
|---|---|---|---|
| 20261222000003e_clarifications_and_revisions.sql | `54e88d83f86bbdbc` | `72d645ae0be76b09` | M2: accept_revision refuses a blank proposal and keeps missing-information gaps that nothing closes |
| verify_after_3e.sql | `82b77b2051273e9c` | `487d9f41322f8920` | One new check for the M2 behaviour |
| 20261224000003g_consent_binding_and_reconcile_controls.sql | `e1b10b700204c39e` | `a39a93d0ff16ad55` | Correction 4: review fails closed when identity, scope or quotation style cannot be read; whole-word consent match |
| down_3g_rollback.sql | `5eda5f54fc3941ae` | `bc7c3f60a333b483` | Drops the new consent_contains helper |
| verify_after_3g.sql | `217b8f810493c91c` | `8ffadd14411e9bb7` | New "review fails closed" check |
| preflight_3g_readonly.sql | `1d11ed4ac08743a0` | `1d11ed4ac08743a0` | Unchanged |
| down_3a_3b_3c_rollback.sql | `40473e01b4dcc0e8` | `d4c8a3edeed0f178` | M10: refuses while 3d to 3g are applied, tolerates resolved requests after a backup confirmation |
| down_3d_rollback.sql, down_3e_rollback.sql, down_3f_rollback.sql | unchanged | unchanged | Order and data tests added, scripts not changed |

Note for down_3a_3b_3c_rollback.sql: it was not edited in Steps 1 to 3. Its baseline hash is the c7b3a1e value, recorded in `docs/migration-baseline-c7b3a1e/` and in git history. The old guard raised an exception for any `resolved` request, which made a full rollback impossible once 3e had been used.

## Rollback Order (M10)

| Order | Script | Needs `set app.confirm_backup = 'yes'` when |
|---|---|---|
| 1 | down_3g_rollback.sql | attestation history exists |
| 2 | down_3f_rollback.sql | attestations, reconciliation records or an unlocked edition exist |
| 3 | down_3e_rollback.sql | answers, audit rows or revisions exist |
| 4 | down_3d_rollback.sql | sent or in-flight outbox rows exist |
| 5 | down_3a_3b_3c_rollback.sql | resolved missing-content requests exist (they are copied to rollback_resolved_requests_backup and set back to responded) |

The last script refuses to start while any of 3d, 3e, 3f or 3g is still applied, so it cannot fail half way on a dependent table. A test runs the whole chain with data present and compares the schema with migrations 1 and 2 only.

# Step 5: Clarification Answers, Isolation And Full Workflow Audit

Nothing is applied anywhere. 3a (`a95f32293295dd42`), 3b (`6d9ee9379fcc6b18`), 3d (`20e70e04e31de040`), 3f (`d7f5a1fa5c5021f2`) and 3g (`a39a93d0ff16ad55`) are byte-identical to Step 4. 3c stays excluded (`a29b935f04e5ac0c`). down_3a_3b_3c_rollback.sql is unchanged (`d4c8a3edeed0f178`).

| File | Step 4 | Step 5 | Why |
|---|---|---|---|
| 20261222000003e_clarifications_and_revisions.sql | `72d645ae0be76b09` | `7b01905ae97060e9` | apply_clarification refuses blank, whitespace and invisible-only answers (`invalid_value`) and stores the trimmed value. accept_revision resolves a request only when every needed field has an answer and none is dashboard-only. Audit detail records `requests_resolved` and `gaps_remaining` |
| verify_after_3e.sql | `487d9f41322f8920` | `84e2ed4f4d0aae8d` | One new check for the blank-answer and request-closure behaviour |

# Step 6: Source Channel And Draft Workflow (3h)

Nothing is applied anywhere. 3a (`a95f32293295dd42`), 3b (`6d9ee9379fcc6b18`), 3d (`20e70e04e31de040`), 3e (`7b01905ae97060e9`), 3f (`d7f5a1fa5c5021f2`) and 3g (`a39a93d0ff16ad55`) are byte-identical to Step 5. 3c stays excluded (`a29b935f04e5ac0c`). `down_3a_3b_3c_rollback.sql` is unchanged (`d4c8a3edeed0f178`). 3h is a new file that replaces functions of 3d, 3f and 3g instead of editing them.

| File | Step 5 | Step 6 | Why |
|---|---|---|---|
| 20261225000003h_source_channel_and_draft_workflow.sql | none | `ffcfed264eb76de0` | Channel policy change: `#general_mesa_squad` is the read-only source, `#newsletter-pg` the only write target. Adds collected digests, the draft_shared thread rule, five outbox kinds and source edit and delete tracking |
| down_3h_rollback.sql | none | `58dfe6d6ee457309` | Refuses with data unless a backup is confirmed, copies new rows to backup tables, restores the 3g, 3f and 3d function bodies |
| preflight_3h_readonly.sql | none | new | Confirms 3d to 3g are applied and 3h objects are absent |
| verify_after_3h.sql | none | new | Channel policy, constraints, functions and grants |

Rollback order is now 3h, 3g, 3f, 3e, 3d, then 3a to 3c. A test runs the whole chain with data present and compares the schema with the live m1 and m2 schema.

# Step 7: Slack Button Approval (3i)

Nothing is applied anywhere. 3a to 3h, 3c (excluded) and the earlier rollbacks are byte-identical to Step 6.

| File | Step 6 | Step 7 | Why |
|---|---|---|---|
| 20261226000003i_slack_button_approval.sql | none | `7e061c62c005c156` | `slack_interactions` (append-only), `apply_slack_button`, `publish_slack_approved`, service role only |
| down_3i_rollback.sql | none | `121d0afbedd4ad0d` | Refuses with recorded clicks unless a backup is confirmed |
| preflight_3i_readonly.sql, verify_after_3i.sql | none | new | Checks 3h is applied, both approvers have admin accounts, grants and function checks |

Rollback order is now 3i, 3h, 3g, 3f, 3e, 3d, then 3a to 3c.
