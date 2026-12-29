# Final Project Status

The project is not complete. Local development is complete and tested. Every external stage is blocked at an approval gate.

## Status Summary

| Category | Items |
|---|---|
| Completed locally | Intake, parsing, categorisation, missing-info detection, clarification handling (blank answers refused), mock AI proposals, revision comparison, admin dashboard, consent and photo clearance, blockers, human approval, outbox with kill switch, reconciliation, publication through `publish_edition()`, logging, audit, isolation module, full-workflow E2E |
| Tested locally | All of the above. Results below |
| Tested against staging | Nothing |
| Not yet tested | Public newsletter rendering of a staged edition, publication failure inside the database function, real Slack, real Anthropic, real database |
| Blocked by external permissions | Staging projects, real Slack read and send, Anthropic key, migrations, deployment, production |
| Approved for production | Nothing |
| Not approved for production | Everything |

## Test Results (Local)

| Check | Result |
|---|---|
| lint, typecheck | Clean |
| test:digest / app / db / e2e / cron | 184 / 181 / 208 / 57 / 7, all passing |
| Browser: original / Phase 3 / Phase 3 on 3f+3g / Phase 5 | 38 / 15 / 15 / 19, all passing |
| Source workflow E2E (collect, share, ask, reply, revise, edit and delete detection, approve, publish, confirm) | 10 of 10, in an isolated production equivalent database |

## Migration Hashes

3a `a95f32293295dd42`, 3b `6d9ee9379fcc6b18`, 3c `a29b935f04e5ac0c` (excluded), 3d `20e70e04e31de040`, 3e `7b01905ae97060e9`, 3f `d7f5a1fa5c5021f2`, 3g `a39a93d0ff16ad55`, 3h `ffcfed264eb76de0` and 3i `7e061c62c005c156` (both new, proposed, not applied). Rollbacks: `down_3a_3b_3c` `d4c8a3edeed0f178`, `down_3h` `58dfe6d6ee457309`.

## Channel Architecture (Updated 2026-12-24)

| Channel | Access | Credential |
|---|---|---|
| `#general_mesa_squad` (C04RK5MMX18) | Read only content source | `SLACK_READER_TOKEN` |
| `#newsletter-pg` (C0CN3CL9Y1Z) | Reads replies, and the only channel the app writes to | Read with `SLACK_READER_TOKEN`, write with `SLACK_NOTIFIER_TOKEN` |

No other channel is read or written. Details in `slack-architecture.md`.

## Approval Requirements

| Action | Who | How |
|---|---|---|
| Final edition approval | Anshika (U0C3CJ4NT52) or Nidhi (U0B2DH0MZ2A) | Verified Slack Approve button, or the dashboard. Bound to edition, latest draft version, consent, photo clearance and blockers |
| Review of an edited or deleted source message | A full admin | Dashboard, before approval or publication |
| Slack text reply or reaction | Nobody | Never counts as approval |

## Environment Status

| Item | State |
|---|---|
| Branch | `remediation/phase5`. Commit 78a460f is pushed. Later work is uncommitted |
| `main` | At `c7b3a1e`, untouched |
| Migrations applied | None anywhere |
| Feature flags | All off, `AI_PROVIDER=mock`, `NEWSLETTER_DATA_SOURCE=seed` |
| Monthly routine | Paused |
| External services contacted this phase | None |

## Remaining Risks

See the gaps table in `project-completion-tracker.md` and the open items in `security-review.md`.

## Approval Gates

| Gate | Needed For |
|---|---|
| A | Creating or changing staging infrastructure |
| B | Connecting real Slack, Supabase or Anthropic credentials |
| C | Sending any Slack message |
| D | Applying staging migrations (3a, 3b, 3d to 3h) |
| E | Deploying to staging |
| F | Applying production migrations |
| G | Deploying to production |
| H | Enabling production approval or publishing flags |
| I | Activating the monthly routine |

## Definition Of Done

Items 1 to 16 of the master prompt are not met. Items needing no external access (verified hashes, local tests, runbooks) are done. The rest wait for the gates above.
