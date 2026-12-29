# Project Completion Tracker

Status words: Not Started, In Progress, Implemented Locally, Locally Tested, Staging Blocked, Staging Tested, Production Ready, Activated.
Nothing below is Staging Tested, Production Ready or Activated. Every external step waits at an approval gate (A to H, defined in `final-project-status.md`).

## Workflow Stages

| # | Stage | Status | Evidence | Open Dependency |
|---|---|---|---|---|
| 1 | Digest intake from `#newsletter-pg`, or direct collection from the chosen channels | Locally Tested | Digest parser 184 tests, ingestion and pipeline E2E, `automation.test.mjs` | Gate B: real Slack read in staging |
| 2 | Parse and validate | Locally Tested | Parser tests, forged and untrusted poster refused | None |
| 3 | Section categorisation | Locally Tested | Four sections mapped in E2E | None |
| 4 | Missing-information detection | Locally Tested | E2E steps B/C | None |
| 5 | Clarification request creation | Locally Tested | One queued message per digest | Gate C: real send |
| 6 | Reply processing | Locally Tested | Blank, whitespace, unauthorised, injection, partial, duplicate, expired | None |
| 7 | AI proposal generation | Locally Tested (mock) | Mock provider, malformed output, throwing provider | Gate B: Anthropic staging key |
| 8 | Revision comparison | Locally Tested | Diff tests, stale detection | None |
| 9 | Admin accept or discard | Locally Tested | DB, E2E and browser suites | None |
| 10 | Student consent | Locally Tested | Attestation, revocation, re-attestation, scope binding | None |
| 11 | Mentor consent | Locally Tested | Same as 10 | None |
| 12 | Photo clearance | Locally Tested | E2E step I | None |
| 13 | Readiness checks | Locally Tested | DB blockers `edition_blockers` | None |
| 14 | Human approval | Locally Tested | Approver allow-list in app and DB; stuck-approval defect fixed. Slack buttons cover the text, consent stays in the dashboard | Gate C: real Slack messages |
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
| 9 | Slack integration | In Progress | Reader is locally tested. Real notifier store and separate `SLACK_NOTIFIER_TOKEN` wiring not built (see gaps) |
| 10 | Anthropic integration | In Progress | Provider written and fake-tested. Needs a staging key and spending limit (Gate B) |
| 11 | Admin dashboard | Locally Tested | Three browser suites pass |
| 12 | Monthly orchestration | In Progress | Pipeline idempotent and tested. No scheduler endpoint beyond `/api/cron/ingest`; routine stays paused (Gate H) |
| 13 | Security review | Implemented Locally | See `security-review.md`. Staging checks listed |
| 14 | Testing and acceptance | Locally Tested | Staging cycle Staging Blocked |
| 15 | Production readiness | Implemented Locally (documents only) | Needs staging acceptance first |
| 16 | Activation | Not Started | Gate H |

## Known Gaps To Close Before Staging

| Gap | Severity | Owner Of Fix |
|---|---|---|
| No Supabase-backed outbox store and no entry point that builds a real Slack poster. `poster.ts` is deliberately unwired | High for Phase 9 | Engineering, then Gate C |
| No `SLACK_NOTIFIER_TOKEN`, so reader and notifier credentials are not yet separate | High for Phase 9 | Engineering, plus a second Slack app token from the owner |
| Edit and delete handling of Slack messages after ingestion is not covered by a test | Medium | Engineering |
| CSP allows `'unsafe-inline'` | Medium | Nonce plan in `security-review.md` |
| Login throttle is per instance | Medium | Staging Auth limits, durable store later |
| No failure alert is sent when a run fails | Low | Monitoring plan |
| Real database not audited | Unknown | Owner |
