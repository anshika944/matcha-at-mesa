# Notifications, Phase 1 (local only)

> **Channel policy updated 2026-12-24.** `#general_mesa_squad` (C04RK5MMX18) is now the READ-ONLY content source, read by the app with `SLACK_READER_TOKEN`. `#newsletter-pg` (C0CN3CL9Y1Z) is the only channel the app writes to, with `SLACK_NOTIFIER_TOKEN`. Statements below that say the app never reads `#general_mesa_squad`, or that one bot token is used, describe the earlier design. See `slack-architecture.md` section 0.


**Status (2026-12-21):** built and tested LOCALLY against PGlite and a recording fake Slack. Nothing here has been applied to Supabase, nothing has been sent to Slack, no Slack permission or token has changed, no flag is on. Real Slack posting is **not wired** and needs the owner's separate approval.

## Channel policy (decided by the owner)
- **`#newsletter-pg` (C0CN3CL9Y1Z)** is the only channel this project reads from, tests in and (later) notifies in. No separate workspace and no sandbox channel.
- **`#general_mesa_squad` (C04RK5MMX18)** stays strictly read-only, and only the Claude routine's own connector reads it. This project never reads it, posts to it, replies in it, reacts in it or addresses anything to it. Enforced in four places: `assertNotSourceChannel` / `assertDigestChannel` in `src/lib/slack/channels.ts`, the poster, the notifier, and a database CHECK on `slack_outbox.channel_id`. The outbox also rejects any body containing that channel id.

## Sample content vs the real January 2027 newsletter
Staging and production data are separate databases; sample content is additionally made impossible to mix in, by the database itself (migration 3d):
- A **sample digest/edition** uses an edition year of **2090 or later** (for example `2099-01`, digest id `MBD-2099-01-…`). The real January 2027 edition is never used for samples.
- `automation_settings.environment` is `production` (default), `staging` or `local`. **Production refuses any edition/digest with year >= 2090. Staging/local refuse any real year (< 2090).** Changing `environment` is service-role / migration only; a dashboard admin cannot.
- Sample editions are computed `is_sample`, get a `[SAMPLE]` title prefix, and **can never be published**, in any environment.
- Sample notifications start with `[SAMPLE - test data, please ignore]` and mention nobody.
- Real-looking digests posted into `#newsletter-pg` for testing must therefore carry a sample id; a staging database will not ingest a real-looking one, and production will not ingest a sample one.

## What was built
| Piece | File |
|---|---|
| Migration 3d (NOT applied), verify, preflight, rollback | `supabase/proposed/20261221000003d_automation_outbox.sql`, `verify_after_3d.sql`, `preflight_3d_readonly.sql`, `down_3d_rollback.sql` |
| Channel constants and guards | `src/lib/slack/channels.ts` |
| Message builder (refs, section names and field NAMES only) | `src/lib/notify/messages.ts` |
| Outbound scan (no broadcasts, channel refs, unknown mentions, private data) | `src/lib/notify/outbound-scan.ts` |
| Poster: one method (`chat.postMessage`), one channel, thread replies only, single attempt | `src/lib/slack/poster.ts` (tested only against a fake; **no entry point constructs it**) |
| Notifier (claim, post, record, never retry an ambiguous send) | `src/lib/notify/notifier.ts` |
| Pipeline hook: create one request per story, queue ONE message per digest | `src/lib/pipeline/pipeline.ts`, `supabase-store.ts`, `run.ts` |
| Flag `NOTIFY_QUEUE_ENABLED` (default off): queue rows only | `src/lib/flags.ts` |

## What 3d does and does not do
Adds: `slack_outbox`; `ensure_requests`, `enqueue_outbox`, `claim_outbox`, `mark_outbox_sent`, `mark_outbox_failed` (service role only); request columns `request_key`, `digest_item_ref`, `outbox_id`; settings `environment` and `notifications_enabled` (default FALSE kill switch); a guard so a signed-in admin can no longer change the approver list, newsletter channel or environment, or switch notifications ON (they may switch it OFF). Closing that settings gap is a security improvement over what is live today.
Does not: send anything, read replies, regenerate drafts, change approval rules or publish. Replies in the thread are NOT read yet; the message says so.
Apply order, each needing separate approval: 3a, 3b, (3c), 3d. 3d refuses to run without 3a and 3b.

## Rollback
`down_3d_rollback.sql` restores the exact 3a+3b schema (proved on PGlite). It refuses to run if sent or in-flight outbox rows exist unless the operator takes a backup and sets `app.confirm_backup = 'yes'`. Messages already posted to Slack cannot be unposted. Not tested on real Supabase.

## Tests (all local; none contact Slack, Supabase or the network)
`npm run test:app` (messages, poster, notifier), `npm run test:db` (outbox, rollback-3d, verify), `npm run test:e2e` (notify-e2e).

## Still to do, each needing the owner's approval
1. Slack app changes (separate reader/notifier apps, removing unused scopes) and any real token.
2. Wiring a real poster and a notify cron route.
3. Applying 3d (after 3a/3b) to a database, and a staging Supabase project.
4. Later phases: reading clarification replies, proposal-first draft regeneration, draft-ready and decision notices, dashboard UI for outbox/revisions.
