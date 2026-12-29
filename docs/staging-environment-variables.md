# Staging Environment Variables

Values are never written here. Every flag starts off. Set secrets only in the Vercel staging environment.

| Variable | Secret | Staging Value | Note |
|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | No | Staging project URL | Needed at build time for image hosts |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | No | Staging publishable key | Protected by RLS |
| `SUPABASE_SECRET_KEY` | Yes | Staging secret key | Server only. Never the production key |
| `NEXT_PUBLIC_SITE_URL` | No | Staging site URL | |
| `SLACK_READER_TOKEN` | Yes | Reader credential, read scopes only | Needed only for reply reading in `#newsletter-pg` (and the fallback source collector). Each reader is bound to one channel. Replaces `SLACK_BOT_TOKEN`, which is retired and rejected |
| `SLACK_TRUSTED_APP_IDS` | No | Routine app id | Ingestion fails closed on any other app |
| `SLACK_INGEST_ENABLED` | No | `0` | Turn on only after Gate B |
| `DB_INGEST_ENABLED` | No | `0` | Turn on only after migrations (Gate D) |
| `NOTIFY_QUEUE_ENABLED` | No | `0` | Queues only, sends nothing |
| `CLARIFY_REPLIES_ENABLED` | No | `0` | |
| `FEATURE_APPROVALS` | No | `0` | Also needs the database switch `approvals_enabled` |
| `FEATURE_PUBLISHING` | No | `0` | Also needs the database switch `publishing_enabled` |
| `AI_PROVIDER` | No | `mock` | `anthropic` only in approved staging |
| `ANTHROPIC_API_KEY` | Yes | Staging key with spend limit | Not used while `mock` |
| `ANTHROPIC_MODEL`, `AI_USD_PER_MTOK_INPUT`, `AI_USD_PER_MTOK_OUTPUT`, `AI_MAX_CALLS_PER_RUN` | No | Per cost plan | Cap per run enforced in code |
| `NEWSLETTER_DATA_SOURCE` | No | `seed` | |
| `CRON_SECRET` | Yes | Staging-only random value | |
| `SLACK_NOTIFIER_TOKEN` | Yes | Writer credential, `chat:write` only | Posts to `#newsletter-pg` only. Must differ from the reader token. Never logged |
| `INTAKE_ENABLED` | No | `0` | Turn on at Gate B for the routine hand-off |
| `INTAKE_SECRET` | Yes | Random, 32+ characters | Bearer secret for `/api/intake/digest`. Not the cron secret. Held in the routine environment as `MESA_INTAKE_SECRET`, never in a prompt |
| `SOURCE_COLLECT_ENABLED` | No | `0` | Fallback only: the app reads `#general_mesa_squad` itself |
| `SLACK_SIGNING_SECRET` | Yes | From the Slack app, staging only | Verifies every Approve click. Required when `SLACK_INTERACTIONS_ENABLED=1` |
| `SLACK_INTERACTIONS_ENABLED` | No | `0` | The Approve button route. Turn on at Gate B |
| `SLACK_APP_ID` | No | The Slack app id | Optional extra check on each click |
| `SLACK_REPLY_APPROVAL_ENABLED` | No | `0` | Keep off. A text reply never approves |
| `NOTIFY_SEND_ENABLED` | No | `0` | Turn on only after Gate C. Also needs the database switch `notifications_enabled` |

Rules: no variable is shared with production, the browser never sees a secret, and `.env.local` is never committed.
