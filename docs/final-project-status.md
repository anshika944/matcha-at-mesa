# Final Project Status

The project is not complete. Local development is complete and tested. Every external stage is blocked at an approval gate.

## Status Summary

| Category | Items |
|---|---|
| Completed locally | Intake, parsing, categorisation, missing-info detection, clarification handling (blank answers refused), mock AI proposals, revision comparison, admin dashboard, consent and photo clearance, blockers, human approval, direct Slack collection, Slack approval buttons and rewrites, one-command setup, outbox with kill switch, reconciliation, publication through `publish_edition()`, logging, audit, isolation module, full-workflow E2E |
| Tested locally | All of the above. Results below |
| Tested against staging | Nothing |
| Not yet tested | Slack edits and deletions after ingestion, public newsletter rendering of a staged edition, publication failure inside the database function, real Slack, real Anthropic, real database |
| Blocked by external permissions | Staging projects, real Slack read and send, Anthropic key, migrations, deployment, production |
| Approved for production | Nothing |
| Not approved for production | Everything |

## Test Results (Local)

| Check | Result |
|---|---|
| lint, typecheck | Clean |
| test:digest / app / db / e2e / cron | 184 / 175 / 203 / 66 / 16, all passing |
| Browser: original / Phase 3 / Phase 5 with all migrations | 38 / 15 / 19, all passing |

The browser suites cover the dashboard. The Slack buttons are tested with a fake Slack only.

## Migration Hashes

3a `a95f32293295dd42`, 3b `6d9ee9379fcc6b18`, 3c `a29b935f04e5ac0c` (excluded), 3d `20e70e04e31de040`, 3e `7b01905ae97060e9`, 3f `d7f5a1fa5c5021f2`, 3g `a39a93d0ff16ad55`. The Slack work follows as 3j, 3k and 3l. Their hashes are in the last part of `migration-hash-log.md`.

## Environment Status

| Item | State |
|---|---|
| Branch | `combine/phase5-and-slack-setup`: Phase 5 up to 3g plus the Slack approval work. The later work on `remediation/phase5` (its own 3h and 3i) is not included |
| `main` | At `c7b3a1e`, untouched |
| Migrations applied | 3a, 3b, 3d, 3e, 3f, 3g, 3j, 3k and 3l on the Supabase project `newsletter`, on 29 December 2026. 3c is not applied |
| Feature flags | All off, `AI_PROVIDER=mock`, `NEWSLETTER_DATA_SOURCE=seed` |
| Monthly routine | Paused |
| External services contacted this phase | None |

## Remaining Risks

See the gaps table in `project-completion-tracker.md` and the open items in `security-review.md`.

## Approval Gates

| Gate | Needed For |
|---|---|
| A | Creating or changing staging infrastructure |
| B | Connecting to real Slack, Supabase or Anthropic |
| C | Sending any real Slack message |
| D | Applying migrations to staging |
| E | Deploying anywhere reachable from outside |
| F | Production migrations or data changes |
| G | Enabling production approval or publishing flags |
| H | Resuming or activating the monthly routine |

## Definition Of Done

Items 1 to 16 of the master prompt are not met. Items needing no external access (verified hashes, local tests, runbooks) are done. The rest wait for the gates above.
