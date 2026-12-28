# Direct collection and Slack approval buttons (migration 3f)

Status: built and tested locally with a fake Slack, a fake Claude and PGlite. **Not applied, not deployed, all switches off.**
Where this page differs from older documents about the routine or about never reading `#general_mesa_squad`, this page is right.

## What happens each month

1. A scheduler calls `GET /api/cron/ingest` (hourly is fine). Nothing happens until `automation_settings.collect_day` (default the 20th, India time).
2. The app reads the last 31 days of `#general_mesa_squad`. It only reads: there is no code that can post there.
3. Messages about health, pay, discipline and similar are dropped, and contact details removed, before anything goes to Claude.
4. Claude picks messages by id. The stored source is always the original Slack text. Each edition is collected once.
5. Each picked item is drafted by the existing checks. Code (not Claude) turns "yesterday" or "last Friday" into the exact date, from the day the message was sent; vague ones become the month. A failed item is retried on later runs, three times in total, then shown in the dashboard.
6. The app opens a thread in `#newsletter-pg` with one message per story: **Approve**, **Needs changes**, **Reject**.
7. When nothing is left to do, the last message gets an **Approve edition** button. Approving never publishes; publishing stays in the dashboard.

## Rules (enforced in the database)

- Only the Slack IDs in `automation_settings.admin_slack_ids` can decide. While buttons are on, typed messages decide nothing.
- A button belongs to one version of the text. After an edit the old button is refused and the message is redrawn.
- Approving a story confirms that the source was checked. For student and mentor stories it also records consent.
- An edition cannot be approved while a student or mentor story has no recorded consent, or while items are still being drafted.
- A typed decision that was refused once can never take effect later.

## To switch it on (owner)

1. Back up the database, then apply 3a, 3b, 3d, 3e and 3f in order (3c is optional) and run each `verify_after_*.sql`.
2. Slack app: add the bot scopes `channels:history` and `chat:write`, reinstall, and invite the bot to `#general_mesa_squad`.
3. Slack app, Interactivity: set the request URL to `https://<site>/api/slack/interactions`.
4. Set `SLACK_SIGNING_SECRET`, `ANTHROPIC_API_KEY`, `AI_PROVIDER=anthropic`, `CRON_SECRET` and `NEXT_PUBLIC_SITE_URL` in the hosting settings.
5. Set `SLACK_INGEST_ENABLED`, `DB_INGEST_ENABLED`, `SLACK_COLLECT_ENABLED`, `SLACK_REVIEW_ENABLED` and `FEATURE_APPROVALS` to 1.
6. In the database (service role): `update automation_settings set enabled = true, notifications_enabled = true where id = 1;`
7. Schedule `GET /api/cron/ingest` with `Authorization: Bearer <CRON_SECRET>`. A 500 response means a step failed; its name is in the response and in `automation_logs`.

To stop everything that posts: `update automation_settings set notifications_enabled = false where id = 1;`

## Known limits

- An edition is collected once. If Claude finds nothing, stories must be added by hand.
- If Slack accepts a message but the reply is lost, the next run posts that message a second time. Both copies work; a decision counts once.
- "Needs changes" records the reason. Someone still edits the story in the dashboard; Claude does not rewrite it yet.
