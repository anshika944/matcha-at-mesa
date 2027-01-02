# How To Run The Newsletter

The monthly steps for the two approvers. Technical detail is in [slack-review-and-collection.md](slack-review-and-collection.md).

## Who Does What

| Role | Can Do |
|---|---|
| Approver (listed in the database) | Use the Slack buttons, choose the Slack channels |
| Full admin (dashboard account) | Record consent, edit stories, publish |
| The app | Collects, drafts, rewrites and posts in the approval channel. It never approves, records consent or publishes |

## The Month

| When | What Happens | Where |
|---|---|---|
| 1st to 19th | Nothing. Good stories shared in the source channel are picked up later | Slack |
| 20th, about 11:00 to 12:00 India time | The app reads the last 31 days, drafts the stories for next month's edition and opens a thread | Approval channel |
| 20th to 25th | Approvers go through the stories with the buttons | Slack |
| 20th to 28th | A full admin records consent for student and mentor stories, and clears any photo | Dashboard, Consent page |
| By the end of the month | An approver presses **Approve edition** | Slack |
| Release day, within 7 days of the approval | A full admin checks the preview and publishes | Dashboard |

## The Three Buttons

| Button | Use It When | Then |
|---|---|---|
| Approve | The text matches the original message | The story is in |
| Needs changes | Something is wrong or missing | Write what to change, with the missing facts. The story is rewritten and asks again |
| Reject | It should not run | Give a reason. The story is left out |

## Things To Know

- Check the source before approving. Each message links to it.
- Any edit after **Approve edition** withdraws the approval, and it also lapses after 7 days. Approve close to the release day.
- The app runs by itself once a day. Every button press also refreshes the thread. If consent was recorded last, the **Approve edition** button appears after the next button press, the next daily run, or when a full admin presses **Run Slack sync now** on the edition page.
- Each edition is collected once. A story that comes in later is added by hand in the dashboard.
- Typed replies in the thread decide nothing. Only the buttons count.

## If Something Goes Wrong

| Problem | Do This |
|---|---|
| No thread on the 20th | Check that the bot is in every source channel (the app's Home tab shows it), then look at `automation_logs` in Supabase |
| "Approvals are switched off" | The owner runs `npm run setup -- --go-live` |
| A story could not be rewritten | Edit it in the dashboard |
| Everything must stop | `npm run setup -- --stop` |

## Before The First Publish

Publishing is off and has its own switches. When the public site starts reading from the database (`NEWSLETTER_DATA_SOURCE=supabase`), December 2026 disappears from it, because that edition exists only in the code. Fix this before the first edition is published. See [post-approval.md](post-approval.md).
