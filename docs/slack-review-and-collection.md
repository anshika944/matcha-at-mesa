# Direct collection and Slack approval buttons (migrations 3j, 3k and 3l)

Status: built and tested locally with a fake Slack, a fake Claude and PGlite. **Not applied, not deployed, all switches off.**
Where this page differs from older documents about the routine or about never reading `#general_mesa_squad`, this page is right.

## Choosing the channels

Open the **Matcha at Mesa** app in Slack and go to its **Home** tab. Approvers choose there, by name:

- **Collect stories from**: 1 to 10 channels (default `#general_mesa_squad`). The app only reads them.
- **Ask for approval in**: one channel (default `#newsletter-pg`), which cannot be one of the above. A private channel is best, because everyone in it can read the drafts.

After **Save** the tab shows which channels the bot can reach. For the others, type `/invite @Matcha at Mesa` in the channel and press **Check again**.
Changing the approval channel moves an open review: its messages are posted again in the new channel and decisions are kept. Buttons left in the old channel do nothing.
New source channels count from the next collection. Where this page says `#general_mesa_squad` or `#newsletter-pg`, it means the chosen channels.

## What happens each month

1. A scheduler calls `GET /api/cron/ingest` (hourly is fine). Nothing happens until `automation_settings.collect_day` (default the 20th, India time).
2. The app reads the last 31 days of `#general_mesa_squad`. It only reads: there is no code that can post there.
3. Messages about health, pay, discipline and similar are dropped, and contact details removed, before anything goes to Claude.
4. Claude picks messages by id. The stored source is always the original Slack text. Each edition is collected once.
5. For picked messages only, the app looks up the names of the people who posted, replied or were mentioned. Claude sees them while drafting, the review message says "Posted by …", and the dashboard shows them next to each source.
6. Each picked item is drafted by the existing checks. Code (not Claude) turns "yesterday" or "last Friday" into the exact date, from the day the message was sent; vague ones become the month. A failed item is retried on later runs, three times in total, then shown in the dashboard.
7. The app opens a thread in `#newsletter-pg` with one message per story: **Approve**, **Needs changes**, **Reject**.
8. **Needs changes** asks what should change, and the story is rewritten from that note straight away. The message shows the new text and asks again. The note may contain missing facts (a name, a date). The old text stays in the dashboard under Revisions.
9. For student and mentor stories, a full admin records the consent on the dashboard's **Consent** page. The Slack message links to it.
10. When nothing is left to do, the last message gets an **Approve edition** button. Approving never publishes; publishing stays in the dashboard. What happens next is in [post-approval.md](post-approval.md).

## Rules (enforced in the database)

- Only the Slack IDs in `automation_settings.admin_slack_ids` can decide. While buttons are on, typed messages decide nothing.
- A button belongs to one version of the text. After an edit the old button is refused and the message is redrawn.
- Approving a story confirms that the source was checked. It covers the text only and never records consent.
- An edition cannot be approved while a student or mentor story has no valid consent in the dashboard, or while items are still being drafted. If the story changes in a way the consent does not cover, the consent is asked for again.
- Nothing can be approved while `automation_settings.approvals_enabled` is off. `--go-live` turns it on and `--stop` turns it off.
- `january-2027` is locked until the owner unlocks it. Until then nothing is collected for it, and the run reports `edition_locked`.
- A rewrite passes the same privacy and "is it in the sources" checks as a first draft, and always needs a new approval.
- A story somebody edited after the request is never overwritten. A request is tried three times, and a story is rewritten at most five times; after that the message says to edit it in the dashboard.
- A typed decision that was refused once can never take effect later.

## To switch it on (owner)

`npm run setup` shows what is done and what is left. Run it after every step; it never prints a secret and changes nothing in the database.

1. `npm run setup -- --site https://<site>` prepares `.env.local` and two files in `.setup/`.
2. Back up the database, then paste `.setup/1-database.sql` into the Supabase SQL editor. Every row of the result must say `ok = true`.
3. At api.slack.com/apps, create an app from the manifest `.setup/2-slack-app.json`, and install it.
   For an app that already exists, pasting the manifest replaces its settings (it turns Socket Mode off).
4. Fill in the empty values in `.env.local`, copy them all to the hosting settings, and deploy.
   Then open the Slack app's settings, App Manifest, and press **Verify** next to the event request URL (Slack asks for this once; the Home tab stays empty until then).
5. Create the approvers' accounts with `npm run admin:create`.
6. In Slack, choose the channels on the app's Home tab and invite the bot to them.
7. Unlock the first edition in the Supabase SQL editor: `update public.protected_editions set unlocked = true where slug = 'january-2027';`
8. Schedule `GET /api/cron/ingest` every hour with `Authorization: Bearer <CRON_SECRET>`. A 500 response means a step failed; its name is in the response and in `automation_logs`.
9. `npm run setup -- --go-live`. It refuses while any check fails. It turns on collection, Slack messages and approvals. Publishing stays off.

To stop everything: `npm run setup -- --stop`. `NEWSLETTER_AUTOMATION=1` replaces the five separate flags and `AI_PROVIDER`; each can still be set to 0 (or `mock`) to switch one part off. Publishing is never included.

## Known limits

- An edition is collected once. If Claude finds nothing, stories must be added by hand.
- If Slack accepts a message but the reply is lost, the next run posts that message a second time. Both copies work; a decision counts once.
- If one chosen channel cannot be read, nothing is collected (an edition is collected only once), and the run is reported as failed.
- All channels go to Claude in one request. Ten very busy channels could be too much for it; the run then fails visibly, and choosing fewer channels fixes it.
- Channels shared with other companies are not offered.
- Names come from Slack profiles, as people typed them. A name that looks like contact details is left out. An account Slack no longer knows is shown as "@unknown".
- A change request made in the dashboard is carried out by the next scheduled run, not at once.
