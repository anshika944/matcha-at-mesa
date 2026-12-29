# Slack Button Approval

Status: built and tested locally. Nothing is deployed, no Slack app was configured, no message was sent and migration 3i is not applied anywhere.

## Decision

Replies cannot be verified well enough, so the Approve button is the only approval path in Slack.

| Option | Verdict |
|---|---|
| Interactive Approve button | Used. Slack signs each click, names the user, and the click names the exact message |
| Text reply such as "APPROVED" | Refused. A reply has no signature and no version. The older reply reader stays in the code behind `SLACK_REPLY_APPROVAL_ENABLED`, which is off |
| Reaction | Never counts. Nothing in the app reads reactions (a test scans for it) |
| Dashboard | Still works and is unchanged. It is not required for the final approval |

## Flow

| # | Step | Where |
|---|---|---|
| 1 | The draft is generated and shared in `#newsletter-pg` | Existing |
| 2 | Missing-information questions are posted, admins answer in the thread | Existing |
| 3 | A revised draft is posted for each new version | Existing |
| 4 | When nothing blocks the edition, one approval request is queued per draft version | `runFollowUps` |
| 5 | The notifier posts it with one Approve button | Notifier |
| 6 | Anshika or Nidhi clicks | Slack |
| 7 | The app checks Slack's signature on the raw request, then asks the database to decide | `/api/slack/interactions` |
| 8 | The database approves, or refuses with a reason. Every click is recorded | `apply_slack_button` (3i) |
| 9 | If publishing is on in the app and the database, the edition is published once | `publish_slack_approved` (3i) |
| 10 | A publication confirmation is queued and the notifier posts it | Existing |
| 11 | The clicker gets a private answer through Slack's own reply URL | Route |

## What The Database Checks On Every Click

| Check | Refusal reason |
|---|---|
| Click came from `#newsletter-pg` | `wrong_channel` |
| User is one of the two approvers in `automation_settings` | `not_an_approver` |
| The approver has a full admin account with that Slack id | `no_admin_account` |
| Approvals are switched on in the database | `approvals_disabled` |
| The message is a sent `approval_request` in that channel, with the same timestamp | `unknown_message` |
| The version in the message matches the button | `version_mismatch` |
| The edition belongs to that message and is not protected | `edition_mismatch`, `protected_edition` |
| The version in the message is still the latest | `stale_version` |
| No valid approval exists yet (a second approver is a duplicate) | `already_approved` |
| That message was not already used | `message_already_used` |
| The edition is in a review state | `edition_not_in_review` |
| No blockers: stories, consent, photo clearance, sources, open questions, changed source messages | `blocked` |

The button value holds only the outbox id. Edition and version are read from the message the database sent, so nothing the sender controls can name another edition or version.

## Signature And Request Handling

| Control | Detail |
|---|---|
| Switch | The route returns 404 unless `SLACK_INTERACTIONS_ENABLED=1` |
| Order | Switch, size, signature, parse, decide. Nothing is parsed or recorded before the signature passes |
| Signature | `v0=HMAC-SHA256(SLACK_SIGNING_SECRET, "v0:" + timestamp + ":" + raw body)`, constant-time compare |
| Replay | Requests older or newer than 5 minutes are refused. A repeated click (same trigger id) returns the first result and changes nothing |
| Size | 100 KB |
| Parsing | Only a single click on `approve_edition` with a `v1:<uuid>` value in `#newsletter-pg`. Anything else is acknowledged and ignored |
| App id | Checked against `SLACK_APP_ID` when set |
| Private reply | Only to `https://hooks.slack.com/actions/...`, one attempt, none on a Slack retry |
| Output | Never message text or secrets |

## Idempotency And Audit

| Item | Behaviour |
|---|---|
| Same click delivered twice | One record, same answer |
| Two approvers click | The first approves, the second is a duplicate |
| Click after the draft changed | Refused as stale, recorded |
| Record | `slack_interactions` is append-only with user, message, edition, version, result and reason. The approval row in `story_approvals` carries the Slack user, channel, thread, message and version |
| Publication | One `publish_events` row. A second call returns `already_published` |

## Protections Kept

Consent, photo clearance, source verification, story-level decisions, source change review, the 7 day approval expiry, the publish gates and the protected December edition are unchanged. The Slack path cannot skip any of them because it uses the same `edition_blockers` and the same status guards.

## Things You Should Know

| Point | Detail |
|---|---|
| One click publishes | When publishing is on, approving also publishes. The message says so and the button asks for confirmation. Keep `FEATURE_PUBLISHING` and the database switch off to separate the two steps |
| The dashboard is still where consent, photo clearance, source checks and story approvals are recorded | They need an authenticated admin and written evidence. Only the final approval moved to Slack |
| Both approvers need an admin account | The button refuses a Slack user with no linked admin account |
| Slack allows 3 seconds | The route does one or two database calls. A retry is safe |

## Slack App Setup (Owner, Gate B)

| Setting | Value |
|---|---|
| Interactivity | On, request URL `<staging site>/api/slack/interactions` |
| Signing secret | Copy into `SLACK_SIGNING_SECRET` in the staging environment only |
| Notifier scope | `chat:write` only. Blocks need no extra scope |
| Environment | `SLACK_INTERACTIONS_ENABLED=1`, `FEATURE_APPROVALS=1`, `NOTIFY_QUEUE_ENABLED=1`, `NOTIFY_SEND_ENABLED=1`. Optional `SLACK_APP_ID` |
| Database (service role) | `approvals_enabled` on. `publishing_enabled` on only when automatic publication is wanted |
| Migration | 3i after 3h, with `preflight_3i_readonly.sql` before and `verify_after_3i.sql` after |
