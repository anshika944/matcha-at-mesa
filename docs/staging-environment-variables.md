# Staging Environment Variables

Values are never written here. Every flag starts off. Set secrets only in the Vercel staging environment.

| Variable | Secret | Staging Value | Note |
|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | No | Staging project URL | Needed at build time for image hosts |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | No | Staging publishable key | Protected by RLS |
| `SUPABASE_SECRET_KEY` | Yes | Staging secret key | Server only. Never the production key |
| `NEXT_PUBLIC_SITE_URL` | No | Staging site URL | |
| `SLACK_BOT_TOKEN` | Yes | Reader token, read scopes only | Locked in code to `C0CN3CL9Y1Z` |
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
| `SLACK_NOTIFIER_TOKEN` | Yes | Not yet supported in code | Planned: separate write token (`chat:write`). See tracker gaps |

Rules: no variable is shared with production, the browser never sees a secret, and `.env.local` is never committed.
