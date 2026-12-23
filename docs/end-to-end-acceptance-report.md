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
