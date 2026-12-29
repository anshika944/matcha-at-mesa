# Staging Integration Report

Status: staging was not touched. Every test below is local, with fakes. No real Slack, Supabase, Anthropic or Vercel service was contacted, and nothing was sent.

## What Was Tested Locally

| Area | Method | Result |
|---|---|---|
| Collection from the source channel | Fake Slack reader bound to the source channel | Pass |
| Posting to `#newsletter-pg` | Fake Slack post function, with checks of channel, thread, unfurl and mentions | Pass, 5 of 5 sends to `C0CN3CL9Y1Z` |
| Database rules | Disposable PGlite databases, migrations 3a to 3h | Pass |
| Dashboard | Browser suites on a local production build with dummy credentials | Pass (38, 15, 15, 19) |
| Cron route | Local build with dummy credentials | Pass (7 of 7) |

## What Was Not Tested

| Area | Why | Needed |
|---|---|---|
| Real Slack read of `#general_mesa_squad` | Gate B | Reader token with read scopes for that channel and `#newsletter-pg` |
| Real post to `#newsletter-pg` | Gate C | Notifier token with `chat:write`, messages labelled `[STAGING TEST]` |
| Staging database and migrations | Gates A and D | Staging Supabase project |
| Staging website and publication | Gate E | Staging Vercel project |
| Real AI | Gate B | Staging key with a spend limit. `AI_PROVIDER` stays `mock` until then |
| Real database audit | Gate B | Owner runs the read-only scripts |

## Staging Test Plan (After Approval)

| # | Step | Gate | Pass Condition |
|---|---|---|---|
| 1 | Create staging Supabase and Vercel projects | A | Separate from production, sign-ups off, RLS on |
| 2 | Add reader and notifier tokens to the staging environment only | B | `check-config` reports both set and different, `SLACK_BOT_TOKEN` unset |
| 3 | Apply 3a, 3b, 3d to 3h in order, running each preflight first and verify after | D | Every verify row is true |
| 4 | Deploy the staging build and run the headers and auth checklist | E | Checklist passes |
| 5 | Dry-run collection of the source channel with `DB_INGEST_ENABLED=0` | B | Counts only, no writes |
| 6 | Collect one synthetic or approved test month with writes on | B, D | One digest, items and sources stored with timestamps and permalinks |
| 7 | Send one `[STAGING TEST]` draft share to `#newsletter-pg` | C | Exactly one message, top-level, mentions only the approvers |
| 8 | Reply in the thread as an approver | C | Answer is accepted. A blank reply and a plain "APPROVED" are refused |
| 9 | Edit and delete a test source message | C | Both detected, approval blocked until reviewed |
| 10 | Approve and publish to the staging site | E | Approval bound to the draft version. Confirmation sent once |
| 11 | Confirm `#general_mesa_squad` shows no activity from the app | C | No posts, reactions or edits |
