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

## Source Channel Milestone Findings (2026-12-24)

| Area | Finding | Status |
|---|---|---|
| Channel policy | Enforced in four layers: reader binding (one channel per reader), poster allow-list, outbox constraints (`outbox_only_newsletter_channel`, no source id in a body), and tests that scan the code for any other poster | Done |
| Credentials | `SLACK_READER_TOKEN` and `SLACK_NOTIFIER_TOKEN` are separate. Equal values are rejected. `SLACK_BOT_TOKEN` is retired and rejected. Errors name the variable and never the value | Done |
| Unknown delivery | An ambiguous send is never retried. An admin reconciles it | Done, unchanged |
| Message text | Only the two approvers may be mentioned. No broadcast, channel links or source id. Sample data is labelled | Done |
| Approval | Verified Slack Approve button or the dashboard, by the two approvers, bound to the edition and draft version. A plain "APPROVED", a reply and a reaction never approve | Tested |
| Slack signature verification | Implemented for `/api/slack/interactions`: HMAC over the raw body, 5 minute window, constant time, before any parsing. See `slack-approval.md` | Tested |
| Source edits and deletes | Detected, stored as a hash only, audited, and block approval and publication until a full admin reviews them | Done |
| New functions | `record_source_change` and `digest_workflow_facts` are service role only. Review functions are full admin only. Anon and signed-in users cannot call the service functions (tested) | Done |
| Open | Reader token scope in a real workspace is unverified. The source channel is public or private is unknown to this session, so the scope names are a staging check | Staging |

## Routine Hand-Off Findings

| Area | Finding | Status |
|---|---|---|
| Authentication | Own secret, 32+ characters, not the cron secret, constant-time, checked before the body is read | Tested |
| Input | Size and shape limits, strict parser, test data rejected, text never echoed | Tested |
| Trust | Poster, channel and flags in the body are ignored | Tested |
| AI authority | Route and `runIntake` import nothing that approves, attests or publishes (scanned by a test) | Tested |
| Throttling | None per caller. A leaked secret allows repeated drafts, not approval. Add a rate limit at the host in staging | Open |
| Secret handling | Never in a prompt or log. The routine reads it from its environment | Needs the owner |

## Slack Button Approval Findings

| Area | Finding | Status |
|---|---|---|
| Request authenticity | Signature checked first. Wrong secret, tampered body, old or future timestamp, missing headers and no configured secret are refused | Tested |
| Identity | Slack user must be one of two approvers and have a full admin account | Tested |
| Staleness | Button is bound to the message, and the message to one draft version. A newer draft refuses it | Tested |
| Duplicates | Same click twice, or a second approver, changes nothing | Tested |
| Trace | Every click, accepted or refused, is stored append-only | Tested |
| One click can publish | By design when publishing is on. Switch it off to keep approval and publication separate | Decision for the owner |
| Throttling | No per-caller limit on the route. Slack signatures stop unsigned callers. Add a host rate limit in staging | Open |
| Real Slack | Never contacted. Interactivity setup and a real click are untested | Staging |
