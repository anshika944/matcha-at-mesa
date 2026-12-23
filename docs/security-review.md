# Security Review

Scope: the local code and tests. Staging behaviour is not verified.

| Area | Finding | Status |
|---|---|---|
| Authentication | Admin sign-in with an allowed domain check, second lock behind the `admin_users` table | Local pass |
| Authorisation | Full admin, editor and stranger refused on the sensitive actions in E2E and DB tests | Local pass |
| Approver allow-list | Slack ids enforced in app and database | Local pass |
| MFA | Not configured in code. Supabase dashboard setting | Staging blocked, owner action |
| Login throttle | In memory, per instance | Open, medium |
| Session and cookies | Supabase defaults. Flags must be checked on https | Staging blocked |
| CSRF and origin | Callback POST origin check compares Origin host with request host or `x-forwarded-host` | Local pass |
| CSP and headers | Set in `next.config.ts`. CSP allows `'unsafe-inline'` | Open, medium |
| Rate limiting | App throttle plus Supabase Auth limits | Staging blocked |
| Secret handling | `isolation.mjs` fails tests on real-looking secrets or cloud URLs. Logs carry error names only | Local pass |
| SQL injection | Parameterised queries and RPC only. Injection text in replies tested | Local pass |
| XSS | React escaping. Injected reply text stored as data and not rendered as markup in tests | Local pass |
| SSRF | No user-controlled outbound URLs. Slack and Anthropic hosts are fixed. Outbound text scanned | Local pass |
| Slack signature validation | Not applicable now: the app polls Slack and exposes no events endpoint. Required if one is added | Note |
| Cron endpoint | Bearer `CRON_SECRET`, generic errors, tested in `test:cron` | Local pass |
| RLS | Enabled by migration 2. Live state unverified | Staging blocked |
| Service-role isolation | Service key server only. Clients cannot write publish, approval or audit tables (3f, 3g) | Local pass |
| Audit log integrity | Append-only triggers, RESTRICT foreign keys, no TRUNCATE for service role | Local pass |
| Data retention | No policy written | Open, low. Decide before production |
| Error leakage | Generic bodies and name-only logs tested | Local pass |

## CSP Nonce Plan

| Step | Detail |
|---|---|
| 1 | Add middleware that generates a nonce per request and sets the CSP header with `'nonce-…'` and `'strict-dynamic'` |
| 2 | Read the Next.js docs in `node_modules/next/dist/docs/` for the current nonce mechanism before coding |
| 3 | Expect every page to become dynamic, including the public newsletter, so measure caching and cost first |
| 4 | Move inline styles to classes or add a style nonce |
| 5 | Run the browser suites and look for CSP violations |
| 6 | Ship in report-only mode on staging first |

## Durable Throttle Recommendation

Use Supabase Auth rate limits as the primary control. If a stricter limit is needed, store attempt counters in a small table keyed by hashed email and IP, or use a managed key-value store from the staging stack. Decide when the staging architecture is chosen.
