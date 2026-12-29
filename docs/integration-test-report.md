# Integration Test Report

All results are local. No staging or production system was contacted. Slack was a recording fake and the AI was the mock provider.

## Results

| Check | Result |
|---|---|
| lint, typecheck | Clean |
| test:digest | 184 of 184 |
| test:app | 162 of 162 |
| test:db | 193 of 193 |
| test:e2e | 47 of 47 |
| test:cron | 7 of 7 |
| Original browser suite | 38 of 38 |
| Phase 3 browser suite | 15 of 15 |
| Phase 3 on 3f and 3g | 15 of 15 |
| Phase 5 browser suite | 19 of 19 |

## Scenario Coverage

| Scenario | Where | Result |
|---|---|---|
| Successful intake | full-workflow E2E step A | Pass |
| Duplicate intake and duplicate cron | step A | Pass, logged `nothing_to_do` |
| Invalid or untrusted Slack poster | step A2 | Pass |
| Missing information | step B/C | Pass |
| Blank, whitespace, unauthorised, partial, duplicate clarification | step D, `clarify-db.test.mjs` | Pass |
| AI failure and malformed output | step E | Pass |
| Missing and revoked consent | steps G/H and K | Pass |
| Missing photo clearance | step I, blocker tests | Pass |
| Approval invalidation | step K | Pass |
| Disabled approval and publishing flags (app and database) | steps G/H, K | Pass |
| Slack rate limit | `client.ts` 429 and retry-after handling, unit tests | Pass (reader). Notifier never retries a POST |
| Unknown Slack delivery outcome and reconciliation | step J | Pass |
| Database failure during a transition | step I | Pass, defect fixed |
| Publication, second publish refused | step K | Pass |
| Rollback with data | `rollback.test.mjs` | Pass |

## Not Tested

| Item | Reason |
|---|---|
| Real Slack read or send | Gate B and C |
| Real Anthropic output | Gate B |
| Real database and migrations | Gates B and D |
| Slack edits and deletions after ingestion | No test yet, listed as a gap |
| Publication failure inside `publish_edition()` beyond gate refusals | Only gate refusals tested |

## Update (2026-12-24)

See `staging-integration-report.md`. Local results for the source channel milestone are in `end-to-end-acceptance-report.md`.
