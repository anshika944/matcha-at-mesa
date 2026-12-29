# End-To-End Acceptance Report

## Local Cycle (Complete)

One test, `full-workflow-e2e.test.mjs`, runs 14 steps in a disposable database that cannot reach any external service. It uses synthetic data. It passes.

| Acceptance Criterion | Local Result |
|---|---|
| No duplicate stories | Pass, re-run changes nothing |
| No missing source attribution | Pass, every digest item has a source row and every Slack source keeps its message timestamp and permalink |
| No unauthorised actions | Pass |
| No accidental Slack messages | Pass, exactly 2 fake sends, both to `#newsletter-pg` |
| No publication without explicit approval | Pass |
| No consent bypass | Pass |
| No lost data | Pass for the tested paths |
| No unhandled failure | Pass for the tested paths |
| Complete audit trail | Pass, audit rows, attestation events and publish event checked |
| Desktop and mobile rendering | Browser suites check a narrow layout for admin pages. Public newsletter rendering of a staged edition not tested |

## Staging Cycle

Not run. It needs Gates A to E. This report must not be read as staging acceptance.

## Defect Found By The Local Cycle

A refused approval left a valid `approved` row, which blocked every later retry. Fixed in `service.ts`: the approval is withdrawn when the status update is refused, and a retry can finish an unfinished approval.

## Source Channel Cycle (Local, 2026-12-24)

`source-workflow-e2e.test.mjs` runs the corrected workflow in an isolated production equivalent database with a fake Slack. 10 of 10 pass.

| Step | What The Test Proves |
|---|---|
| 1 to 3 Collect, categorise, draft | Collection reads only the source reader. Unmatched chatter is skipped. Stories are drafted from the source text only |
| 4 Share | `draft_shared` is a top-level post in `#newsletter-pg` and becomes the digest thread when sent |
| 5 Ask | The missing-info question is a reply in that thread. Blank, unauthorised and "APPROVED" replies are refused |
| 6 Revise | One `draft_revised` message per draft version |
| 7 Source changes | An edited and a deleted source are detected. A failed lookup is not treated as a deletion. A blocker appears. A full admin can acknowledge it, an editor cannot |
| 8 Approve | Bound to the content version. Missing consent is refused |
| 9 Publish | Once. Then one confirmation is queued |
| Policy | All 5 fake sends go to `#newsletter-pg`. None mention `#general_mesa_squad`. The source channel is refused as an outbox target by the database |
| Safety | The run is idempotent, the December 2026 edition is unchanged, and the disposable database is verified clean on close |

The staging cycle has still not been run.
