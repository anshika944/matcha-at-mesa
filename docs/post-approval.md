# After approval: from "Approve edition" to a live newsletter

Written 29 Dec 2026. Part 1 is how the code works now. Part 2 is a plan: **nothing in it is built yet.**
What happens before this (collecting, drafting, approving, rewriting) is in [slack-review-and-collection.md](slack-review-and-collection.md).

## 1. Today

| Step | Where | Who |
|---|---|---|
| 1. Approve or reject every story. "Needs changes" rewrites the story and asks again | Slack | approver |
| 2. Press **Approve edition**, which appears once nothing is left to do | Slack | approver |
| 3. Sign in to the dashboard and open the edition | Website | full admin |
| 4. Check the preview | Website | full admin |
| 5. Type the edition's name (for example `january-2027`) and press **Publish this edition** | Website | full admin |
| 6. Tell people it is live | By hand | anyone |

Rules that hold throughout:

- Approving never publishes.
- Any edit after the approval withdraws it. An approval also expires after 7 days.
- Rejected stories never appear on the public site.
- **Roll back** withdraws the latest published edition; the one before it becomes current again.

### Gaps

1. **Publishing is not part of the setup.** It needs `FEATURE_PUBLISHING=1`, and the public site shows database editions only with `NEWSLETTER_DATA_SOURCE=supabase`. `npm run setup` checks neither.
2. **December 2026 would disappear from the site** when `NEWSLETTER_DATA_SOURCE` changes: today it is shown from `src/data/seed/`, and its database copy is a protected draft that cannot be published.
3. **Nobody is told** when an edition goes live. There is no Slack or email announcement.
4. **Text only.** Photos attached in Slack are not added to stories, and the story form has no upload.

## 2. Plan: fewer steps

Steps 3 to 6 become one button in the same Slack thread:

| Step | Where | Who |
|---|---|---|
| 1. Approve or reject every story | Slack | approver |
| 2. Press **Approve edition** | Slack | approver |
| 3. Open the preview link in the message, then press **Publish** and confirm | Slack | approver |
| The app publishes and posts the newsletter link in the thread | Slack | automatic |

Approving and publishing stay two separate presses on purpose: the second one makes the text public.

What has to be built:

- [ ] A **Publish** button on the "edition approved" message, with a confirmation. Only the two approvers can use it.
- [ ] The database decides, as for every other button: the edition must be approved, unchanged since the approval, and not expired. The audit row is written first; without it nothing is published.
- [ ] After publishing, the message shows the public link and who published it. Roll back stays in the dashboard.
- [ ] `npm run setup` covers `FEATURE_PUBLISHING` and `NEWSLETTER_DATA_SOURCE`.
- [ ] December 2026 stays visible after the change of data source.

Later, separately: photos (each one needs permission to be published), and an announcement outside the approval thread.

### To decide

- May the approvers publish from Slack? Until now publishing was only possible in the dashboard, by a full admin.
- Is one approver enough for both presses, or must a second person publish?
- Where is the site hosted, and what calls the collection address every hour?
- Which work goes first? The branch `remediation/phase5` (23 Dec 2026, not merged) changes the same area: it has its own consent
  records, on/off switches for approving and publishing, and its own `publish_edition()`, and it locks `january-2027`. It also has different
  migrations with the same names, 3f and 3g. Only one set can be applied as it is, so the two branches must be combined **before** any
  migration is applied and before the Publish button is built.
