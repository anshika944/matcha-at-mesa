# Staging Setup

Nothing here has been created. Creating any item is Gate A and needs the account owner.

## Resources To Create

| Resource | Why | Permissions | Security Setting |
|---|---|---|---|
| Supabase staging project | Separate data and auth from production | Owner creates. Engineering gets a project-scoped role | Sign-ups disabled, RLS on, no production data copied |
| Vercel staging project and domain | Separate deployment, staging URL only | Deploy rights on the staging project only | Preview protection on, staging env variables only |
| Slack reader app (`SLACK_READER_TOKEN`) | Read `#general_mesa_squad` (content source) and replies in `#newsletter-pg` | Read scopes for those two channels only (history and read for the channel type). No write scope | Member of the two channels only. Never used to post |
| Slack notifier app (`SLACK_NOTIFIER_TOKEN`) | Separate write credential | Scope: `chat:write` | Only `#newsletter-pg`. Never a member of `#general_mesa_squad`. Messages labelled `[STAGING TEST]` |
| Anthropic staging key | AI proposals | Key with a monthly spend limit | Used only when `AI_PROVIDER=anthropic` |
| Cron secret | Protects `/api/cron/ingest` | Random value, staging only | Different from production |

## Order

| Step | Gate |
|---|---|
| 1. Create Supabase staging, record URL and keys in the Vercel staging env (never in chat or Git) | A |
| 2. Run read-only audit on staging | B |
| 3. Apply migrations 3a, 3b, 3d to 3g per `migration-readiness-report.md` | D |
| 4. Deploy the staging build | E |
| 5. Run the checklist in `staging-auth-and-headers-checklist.md` | E |
| 6. Dry-run ingestion with `DB_INGEST_ENABLED` off | B |
| 7. Send one `[STAGING TEST]` message | C |

## Verification

Each step has a check: the verify scripts for migrations, response headers for the site, `npm run test:cron` equivalent against the staging URL with the staging cron secret, and one dry-run ingestion that prints counts only.

Variables are listed in `staging-environment-variables.md`.
