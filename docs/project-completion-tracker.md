# Project Completion Tracker

Status words: Not Started, In Progress, Implemented Locally, Locally Tested, Staging Blocked, Staging Tested, Production Ready, Activated.
Nothing below is Staging Tested, Production Ready or Activated. Every external step waits at an approval gate (A to H, defined in `final-project-status.md`).

## Workflow Stages

| # | Stage | Status | Evidence | Open Dependency |
|---|---|---|---|---|
| 1 | Collect from `#general_mesa_squad` (read only source) | Locally Tested | Collector unit tests (10), source workflow E2E (10), reader bound to one channel | Gate B: real Slack read in staging |
| 2 | Parse and validate | Locally Tested | Parser tests, forged and untrusted poster refused | None |
| 3 | Section categorisation | Locally Tested | Four sections mapped in E2E | None |
| 4 | Missing-information detection | Locally Tested | E2E steps B/C | None |
| 5 | Share draft and ask missing info in `#newsletter-pg` | Locally Tested | `draft_shared` top-level post becomes the thread, questions follow once | Gate C: real send |
| 6 | Reply processing | Locally Tested | Blank, whitespace, unauthorised, injection, partial, duplicate, expired | None |
| 7 | AI proposal generation | Locally Tested (mock) | Mock provider, malformed output, throwing provider | Gate B: Anthropic staging key |
| 8 | Revision comparison | Locally Tested | Diff tests, stale detection | None |
| 9 | Admin accept or discard | Locally Tested | DB, E2E and browser suites | None |
| 10 | Student consent | Locally Tested | Attestation, revocation, re-attestation, scope binding | None |
| 11 | Mentor consent | Locally Tested | Same as 10 | None |
| 12 | Photo clearance | Locally Tested | E2E step I | None |
| 13 | Readiness checks | Locally Tested | DB blockers `edition_blockers` | None |
| 14 | Human approval | Locally Tested | Approver allow-list in app and DB; stuck-approval defect fixed | None |
| 15 | Outbox preparation | Locally Tested | Dedupe, kill switch, outbound scan | Real notifier store, see gaps |
| 16 | Unknown-send reconciliation | Locally Tested | Admin-only, once, sends nothing | None |
| 17 | Publication | Locally Tested (isolated DB) | `publish_edition()` once, `publish_events` append-only | Gate E: staging website |
| 18 | Automation logging | Locally Tested | `automation_logs`, `recordRun`, counts only | Monitoring in staging |
| 19 | Failure handling and recovery | Locally Tested | DB failure during transition, withdrawn approval, requeue once | Staging drill |

## Phases From The Master Prompt

| Phase | Deliverable | Status | Blocker |
|---|---|---|---|
| 6 | Database audit | In Progress: procedure written, real audit Staging Blocked | No credentials supplied to this session. Owner must run the read-only audit (Gate B) |
| 7 | Migration readiness | Implemented Locally | Hashes verified, rollback chain tested. Applying needs Gate D |
| 8 | Staging infrastructure | Implemented Locally (documents only) | Gate A: owner creates Supabase and Vercel staging projects |
| 9 | Slack integration | Locally Tested | Reader and notifier credentials separate, Supabase outbox store, gated notifier entry. Real Slack not contacted | Gate B and C |
| 10 | Anthropic integration | In Progress | Provider written and fake-tested. Needs a staging key and spending limit (Gate B) |
| 11 | Admin dashboard | Locally Tested | Three browser suites pass |
| 12 | Monthly orchestration | In Progress | Pipeline idempotent and tested. No scheduler endpoint beyond `/api/cron/ingest`; routine stays paused (Gate H) |
| 13 | Security review | Implemented Locally | See `security-review.md`. Staging checks listed |
| 14 | Testing and acceptance | Locally Tested | Staging cycle Staging Blocked |
| 15 | Production readiness | Implemented Locally (documents only) | Needs staging acceptance first |
| 16 | Activation | Not Started | Gate H |

## Changes In The Source Channel Milestone (2026-12-24)

| Change | Status |
|---|---|
| `#general_mesa_squad` is the read only source, `#newsletter-pg` the only write channel | Implemented in app, database (3h), allow-lists, tests and docs |
| Two credentials, `SLACK_READER_TOKEN` and `SLACK_NOTIFIER_TOKEN` | Implemented. `SLACK_BOT_TOKEN` is retired |
| Draft share, revised draft, approval request and publication confirmation messages | Implemented, queue only, send gated by `NOTIFY_SEND_ENABLED` and the database switch |
| Edit and delete detection of source messages | Implemented, blocks approval until a full admin reviews |
| Slack reply approval | Not implemented on purpose. Dashboard approval only |

## Routine Hand-Off (2026-12-24)

| Item | Status |
|---|---|
| `POST /api/intake/digest`, authenticated, flag gated, drafts only | Locally Tested |
| Routine prompt change | Proposed in `routine-handoff.md`, not applied |
| Routine can reach the app and hold a secret | Unverified, needs the owner (Gate B) |
| App collector for the source channel | Fallback, off by default |

## Slack Button Approval (2026-12-24)

| Item | Status |
|---|---|
| Approve button, signature check, database decision, one time publish, audit | Locally Tested |
| Automatic approval request when nothing blocks the edition | Locally Tested |
| Migration 3i | Locally Tested on disposable databases. Not applied |
| Slack app interactivity and a real click | Staging Blocked (Gate B and C) |

## Known Gaps To Close Before Staging

| Gap | Severity | Owner Of Fix |
|---|---|---|
| Collector categorisation is keyword based, so some messages are skipped or placed in the wrong section until a person moves them | Medium | Staging review of a real month, then tune keywords |
| Migration 3h is new and has never run on a real database | High | Gate D, then `verify_after_3h.sql` |
| CSP allows `'unsafe-inline'` | Medium | Nonce plan in `security-review.md` |
| Login throttle is per instance | Medium | Staging Auth limits, durable store later |
| No failure alert is sent when a run fails | Low | Monitoring plan |
| Real database not audited | Unknown | Owner |
