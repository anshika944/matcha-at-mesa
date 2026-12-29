# Routine Hand-Off Architecture

Status: built and tested locally. The routine was not changed and stays paused. Nothing external was contacted.

## Smallest Viable Architecture

| Step | Who | How |
|---|---|---|
| 1 Read `#general_mesa_squad` | Claude routine | Its own Slack connection, channel id `C04RK5MMX18`, no search tools |
| 2 to 5 Extract, categorise, find gaps, build the digest | Claude routine | Same digest format the routine already uses (`digest-format.md`) |
| 6 Hand over | Claude routine | One HTTPS POST to `/api/intake/digest` with `Authorization: Bearer <INTAKE_SECRET>` |
| 7 Draft | App | The strict parser validates provenance, the pipeline drafts, nothing is approved |
| 8 Share and ask | App notifier | `draft_shared` post, then questions in the thread, `#newsletter-pg` only |
| 9 to 10 Answer and revise | Admins | Replies in the thread, or the dashboard |
| 11 Approve | Anshika or Nidhi | Verified Approve button in `#newsletter-pg` (or the dashboard), latest version only. See `slack-approval.md` |
| 12 Publish | App | Automatically after a valid approval when publishing is on, then one confirmation message |

The app needs no Slack credential to receive the digest. The only new moving part is one endpoint.

## What Was Found

| Question | Finding |
|---|---|
| A. The routine | "Mesa Brief monthly intake and proposals", id `trig_0151Uo18CKZwMw9mB13hPv8i`, **disabled**, cron `13 11 20 * *` Asia/Kolkata. Model claude-sonnet-5-5. One Slack connector (`https://mcp.slack.com/mcp`) with no tool restriction, plus other connectors it does not need |
| B. Reading the source | The prompt reads `C04RK5MMX18` by id, page by page, with thread replies, capped at 500 messages. It forbids workspace-wide search. That matches the requirement |
| C. Hand-off | The routine currently posts the digest as Slack messages in `#newsletter-pg`. It has no way today to call the app. A POST needs outbound network access from the routine's cloud environment and a secret held outside the prompt. **Neither could be verified from here** |
| D. Existing authenticated intake | None. The only route was `GET /api/cron/ingest`, which pulls from Slack. No API was invented: the new route accepts the digest format that already exists and runs it through the existing parser |
| E. Remove the reader token | Not done. See below |
| F. Notifier | Kept, separate token, `#newsletter-pg` only |

## The Endpoint

`POST /api/intake/digest`, body `{ "messages": [rootText, itemText, ..., endText] }`. These are the exact texts the routine posts in Slack today.

| Property | Behaviour |
|---|---|
| Switch | Off unless `INTAKE_ENABLED=1` |
| Authentication | Bearer `INTAKE_SECRET`, at least 32 characters, never equal to `CRON_SECRET`, constant-time compare. Checked before the body is read |
| Limits | 1 MB body, 250 messages, 20,000 characters each |
| Trust | Comes only from the secret. Poster, channel and flags in the body are ignored. The digest is stored as an app-collected digest in `#newsletter-pg` |
| Validation | Same parser as Slack threads: ids, timestamps, permalink shape, verbatim text, test markers rejected, missing end message rejected |
| Provenance | Source message timestamp, author, permalink, verbatim text and files are stored per source. The source channel is metadata only |
| Duplicates | A re-sent digest or source stores nothing new |
| Output | Counts, digest id and issue codes. Never message text |
| Database off | Parses and reports only (dry run) |
| Cannot do | Approve, attest consent, clear a photo, publish or send. A test scans the route and `runIntake` for any such import |

## Safety Of AI Output

| Protection | Where |
|---|---|
| Hand-off creates drafts only | `runIntake` calls only the pipeline draft steps |
| Consent and photo clearance | Database blockers (3f, 3g), unchanged. AI text cannot satisfy them |
| Approval | Dashboard, two named people, bound to the draft version. Unchanged |
| Publication | Separate dashboard action. Unchanged |

## Reader Token Decision

| Use | Needs a reader token? |
|---|---|
| Receiving the digest | No |
| Reading missing-info replies in the `#newsletter-pg` thread | Yes, unless admins answer in the dashboard only |
| Detecting edited or deleted source messages | Yes, reading `#general_mesa_squad`, which the routine cannot do for the app |

So the token is **not** removed. Two ways to remove it fully, each a product decision:

| Option | Cost |
|---|---|
| A. Dashboard-only answers and no edit and delete detection | Loses Slack replies and the source change blocker |
| B. Keep a reader limited to `#newsletter-pg` replies | Source reading is already off by default (`SOURCE_COLLECT_ENABLED`). The reader is then bound to one channel |

Recommendation: option B. It keeps replies, drops all access to `#general_mesa_squad` from the app, and needs no new code.

## Proposed Routine Changes (Not Applied)

The routine prompt would change in three places. Nothing was edited.

| Prompt part | Change |
|---|---|
| Channels | Keep READ `C04RK5MMX18`. POST stays `C0CN3CL9Y1Z` only for the intake message in Step 4 |
| Step 5 | Replace "post the machine-readable digest in Slack" with: build the same texts, then POST them as `{"messages":[...]}` to the intake URL with the bearer secret taken from the environment variable `MESA_INTAKE_SECRET`. Never print the secret or the request headers. Stop on any non-200 reply and report only the status code and the `errorCodes` |
| Step 4 | Remove. The app now posts the draft and the questions, so the routine's own "intake" post would duplicate them |

If the cloud environment cannot make an outbound call or hold a secret, the fallback is the existing behaviour: the routine posts the digest in `#newsletter-pg` and the app reads it with the reader token. That path is unchanged and tested.

## Minimum Actions For One Complete Cycle

| # | Action | Gate | Owner |
|---|---|---|---|
| 1 | Create staging Supabase and Vercel projects | A | Account owner |
| 2 | Apply 3a, 3b, 3d to 3h, with preflight and verify | D | Owner |
| 3 | Set staging variables: `INTAKE_SECRET`, `CRON_SECRET`, `SLACK_NOTIFIER_TOKEN`, `SLACK_READER_TOKEN` (reply reading only), flags | B | Owner |
| 4 | Confirm the routine environment allows an outbound call to the staging URL and can hold `MESA_INTAKE_SECRET` | B | Owner |
| 5 | Edit the routine prompt as above, run it once manually (it stays paused on schedule) | B | Owner |
| 6 | Turn on `INTAKE_ENABLED`, `DB_INGEST_ENABLED`, `NOTIFY_QUEUE_ENABLED`, then `NOTIFY_SEND_ENABLED` for one `[STAGING TEST]` post | C | Owner |
| 7 | Approve in the dashboard, publish to staging | E | Anshika or Nidhi |
