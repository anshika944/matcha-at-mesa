# Staging Deployment Checklist

None of these items is done. Each external item waits for its gate.

| # | Check | Gate | Done |
|---|---|---|---|
| 1 | Branch `remediation/phase5` committed and pushed with owner approval | Git approval | No |
| 2 | `npm run lint`, `typecheck`, `test:digest`, `test:app`, `test:db`, `test:e2e`, `test:cron` pass on the commit | None | Passed locally on the uncommitted tree |
| 3 | Three browser suites pass | None | Passed locally |
| 4 | Staging Supabase and Vercel projects created | A | No |
| 5 | Staging variables set, all flags `0`, `AI_PROVIDER=mock` | A | No |
| 6 | Migrations applied in order with verify scripts | D | No |
| 7 | Staging build deployed | E | No |
| 8 | Headers and Auth settings checked per `staging-auth-and-headers-checklist.md` | E | No |
| 9 | Admin sign-in works for approvers only, an editor cannot approve | E | No |
| 10 | One dry-run ingestion, counts only | B | No |
| 11 | One `[STAGING TEST]` message to `#newsletter-pg` | C | No |
| 12 | Synthetic cycle: intake, clarification, proposal, consent, approval, publish to staging site | B, C, E | No |
| 13 | Desktop and mobile rendering of the staged newsletter | E | No |
| 14 | `#general_mesa_squad` shows no posts, reactions or edits from the app (it is read only) | C | No |

Rollback: redeploy the previous Vercel build, run the down scripts in order on staging or restore the staging backup, and turn every flag back to `0`.
