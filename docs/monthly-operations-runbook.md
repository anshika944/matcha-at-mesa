# Monthly Operations Runbook

For the older routine digests. With direct collection and Slack buttons, use [how-to-run-the-newsletter.md](how-to-run-the-newsletter.md).

| When (IST) | Step | Who |
|---|---|---|
| 20th, 11:13 | Routine posts the digest in `#newsletter-pg`. Intake runs | Automation |
| Same day | Review the run log: counts of new, duplicate and rejected items | Admin |
| Same day | Missing-information message is queued. Check the Notifications page | Admin |
| Days after | Review replies, proposals and revision comparisons. Accept or discard | Admin |
| Before approval | Record student consent, mentor consent and photo clearance with evidence notes | Full admin |
| Before approval | Notifications page shows no unknown outcomes. Reconcile any | Full admin |
| Approval | Edition blockers list is empty. Approver (Anshika or Nidhi) approves stories, then the edition | Approver |
| Publish | Full admin publishes by typing the edition slug | Approver |
| After | Check the published page on desktop and mobile. Note the run in the audit | Admin |

## Rules

| Rule | Detail |
|---|---|
| No automatic approval or consent | Ever |
| After any edit or consent change | Approval is withdrawn. Approve again |
| Unknown Slack outcome | Never resend by hand. Look in the thread, then reconcile as delivered or not delivered |
| Blank reply | Refused and recorded. The request stays open |
| Flags | `approvals_enabled` and `publishing_enabled` are switched on only by the owner and switched off after the edition ships |
