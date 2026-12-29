# Incident And Recovery Runbook

| Incident | Check | Recovery |
|---|---|---|
| Intake run failed | `automation_logs` row with status `failed` and error name | Fix the cause, run again. Intake is idempotent, so a repeat adds nothing twice |
| Duplicate cron run | Log shows `nothing_to_do` | None needed |
| Slack send outcome unknown | Notifications page, Unknown tab | Open the thread. Reconcile as delivered with the message timestamp, or as not delivered, which requeues once |
| Slack rate limit | Reader waits for `Retry-After`, then stops after the retry limit | Rerun later. Notifier never retries a POST on its own |
| AI failure or malformed output | Failure recorded on the proposal run, story untouched | Rerun regeneration. Mock provider is available |
| Approval refused by the database | Message says the decision was withdrawn, with the reason | Fix the blocker, approve again |
| Consent revoked after approval | Edition returns to awaiting approval | Record new consent or remove the story, approve again |
| Wrong content published | Use `rollback_published_edition()` through the dashboard rollback by a full admin | Fix, approve, publish again. The event is append-only |
| Migration problem | Verify script returns false | Stop. Down scripts in reverse order, or restore the backup |
| Suspected secret exposure | Rotate the key in the provider, update Vercel, review logs | Record in the audit |
| Feature switches | Turn off `FEATURE_APPROVALS`, `FEATURE_PUBLISHING`, and the database switches | Immediate stop of approvals and publishing |

Stop everything quickly: set `NOTIFY_QUEUE_ENABLED`, `SLACK_INGEST_ENABLED`, `DB_INGEST_ENABLED` to `0` and pause the routine.
