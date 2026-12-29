# Matcha At Mesa: Slack Workflow Architecture (v4: Source Channel Collector And Single Write Channel)

Status: **PLAN — nothing here is built, applied, or sent.** Phase 1 (Supabase, RLS, admin sign-in, December draft) is preserved unchanged; everything below is additive. Code that exists: the pure digest parser, a read-only Slack client, and a dry-run ingestion module (see `docs/implementation-status.md`). No Slack message has ever been sent by any of it, and nothing writes to the database unless `DB_INGEST_ENABLED=1` and migration 3a is applied. Anything labelled **PROPOSED** is not implemented and is not in the live database.

## 0. Two Channels, Two Credentials (Updated 2026-12-24)

| | `#general_mesa_squad` (`C04RK5MMX18`) | `#newsletter-pg` (`C0CN3CL9Y1Z`) |
|---|---|---|
| Role | Content source. Staff post news and updates | Draft sharing, missing-info questions, clarification replies, revised drafts, approval requests, publication confirmation |
| App access | **Read only**: messages, threads, permalinks, edit and delete checks | Read replies, and the only channel the app writes to |
| Credential | `SLACK_READER_TOKEN` (read scopes) | Reads with `SLACK_READER_TOKEN`, writes with `SLACK_NOTIFIER_TOKEN` (`chat:write`) |
| Enforced in | Reader is bound to one channel. Poster refuses it. Outbox rows refuse it. No message body may contain its id | Outbox constraint `outbox_only_newsletter_channel` and the poster allow-list |

No other channel is read or written. The two tokens must differ, are never logged and are never reused for the other purpose. `SLACK_BOT_TOKEN` is retired and rejected.

**Primary path (2026-12-24, second update):** the Claude routine reads `#general_mesa_squad` with its own Slack connection and hands the digest to `POST /api/intake/digest`. The app needs no credential for that. See `routine-handoff.md`. The app collector below is a fallback, off unless `SOURCE_COLLECT_ENABLED=1`.

Flow:

1. **Collect.** The collector reads the source channel, skips bots, system messages and already-known messages, and keeps timestamps and permalinks. Thread replies attach to their root message.
2. **Categorise.** Rule-based keywords into Mesa in the News, Inside Mesa, Student Spotlight and Mentor Spotlight. Unmatched chatter is skipped, never invented into a story.
3. **Draft.** The existing pipeline drafts from the collected text only. Anything missing becomes a missing-info request.
4. **Share.** The first outbox message (`draft_shared`) is a new top-level post in `#newsletter-pg` with the edition and month, four section statuses, a link to the full draft, the missing-info summary and review instructions. When it is sent, its timestamp becomes the digest thread (migration 3h).
5. **Ask.** Missing-info questions follow as replies in that thread. Authorised replies (Anshika or Nidhi) are read and applied.
6. **Revise.** Accepting a revision queues one `draft_revised` message per draft version. Earlier versions are kept.
7. **Approve.** A verified Slack Approve button in `#newsletter-pg`, by Anshika or Nidhi only (the dashboard still works). The database checks the signed click, the user, the message, the latest draft version, consent, photo clearance and every blocker, and records the approval. A reply that says approved, or a reaction, approves nothing. See `slack-approval.md`.
8. **Publish.** After a valid approval the edition is published once, when publishing is switched on in the app and the database. One `publication_confirmation` is queued. The dashboard publish action still works.

Edited or deleted source messages are detected by re-reading the stored source messages. A failed lookup is counted and never treated as a deletion. A change blocks approval and publication until a full admin reviews it.

Ambiguous sends are never retried. An admin reconciles them.

## 1. Principle

One private channel, **`#newsletter-pg`** (`C0CN3CL9Y1Z`), carries the **bot's** whole workflow. There is no `#matcha-approvals`.

| # | What happens in `#newsletter-pg` | Who writes |
|---|---|---|
| 1 | Missing-content requests | Bot |
| 2 | Replies to those requests (text, links, images, "no updates") | Nidhi / Anshika |
| 3 | Draft preview | Bot |
| 4 | Final approval request | Bot |
| 5 | `APPROVE` / `CHANGES REQUESTED` / `REJECT` | Nidhi / Anshika, **in the approval message's thread only** |

The bot posts **only** to this channel (hard-coded to `automation_settings.newsletter_channel_id`). No DMs, no other channels, no `chat:write.public`, no `im:write`.

## 2. Who counts as an approver (two independent locks)

A Slack user is an approver only if **both** are true:

1. their Slack user ID is in `automation_settings.admin_slack_ids`, and
2. it matches `admin_users.slack_user_id` for a row with `role = 'admin'`.

Slack user IDs (`U…`) cannot be spoofed in a workspace; display names can, so names are never trusted. Messages are ignored unless they have a `user` field and **no** `bot_id` and **no** `subtype` (so edits, bot posts, file-share wrappers and `/me` messages never count as decisions). Reactions are never decisions.

Either Nidhi **or** Anshika is sufficient (single approval authority). The first valid decision wins.

## 3. Threads and message types

```
#newsletter-pg
├─ [bot] Collection summary            (root, informational, no thread decisions)
├─ [bot] Missing content: Mesa in the News     ← one root per missing segment
│    ├─ Nidhi: text / links / images
│    └─ Anshika: NO UPDATES                    (strict keyword → segment = confirmed_no_updates)
├─ [bot] Missing content: Mentor Spotlight
├─ [bot] Draft preview                 (root; per-section digest, flags, dashboard link)
└─ [bot] FINAL APPROVAL REQUEST  ★     (root; edition, revision, content hash, expiry)
     ├─ Nidhi: APPROVE
     └─ (later replies in this thread are recorded as "ignored: already decided")
```

* **One request thread per missing segment**, never one thread for several. This is what lets every reply be attributed to exactly one edition + segment.
* Content replies are accepted **only from configured admin IDs**. Anyone else's reply is stored as `ignored` and never reaches a draft.
* **The ★ message is the only place a decision is valid.** A decision elsewhere in the channel (main timeline, another thread, the preview thread) is ignored and recorded as such.
* Every bot message ends with a short reference code (`ref: MAM-2026-12-A3F9`). It powers crash-safe de-duplication (section 8) and lets an admin quote it.

## 3a. Decision protocol (final approval thread)

First line of the reply must be exactly one keyword (case-insensitive, surrounding whitespace ignored); anything after a `:` or on later lines is the **comment**.

| Reply | Effect | Edition status | Logged action |
|---|---|---|---|
| `APPROVE` | Approve this exact revision | `approved` (+ publish only if `auto_publish_on_approval`, default **off**) | `approved` |
| `CHANGES REQUESTED: <notes>` | Send back with notes | `changes_requested` | `changes_requested` |
| `REJECT: <reason>` | Withdraw this draft | `rejected` (new status, re-openable to `draft`) | `rejected` |

Anything else ("approve but tweak the headline", "looks good", 👍) is **not** a decision: no state change; the bot replies once in-thread asking for one of the three keywords. Ambiguity never defaults to approval.

A decision is valid only if **all** checks pass; each failure is recorded with its reason:

1. message is in `newsletter_channel_id`, a **thread reply** whose `thread_ts` equals an `approval_request` that is currently `sent` (open);
2. sender passes both locks (section 2);
3. request not expired (default 7 days) and not superseded (below);
4. **compare-and-set**: the request flips `sent → decided` in a single conditional UPDATE, so two simultaneous replies (Nidhi APPROVE / Anshika REJECT) produce exactly one winner; the loser is recorded as `ignored: already decided`.

**Stale-approval protection.** If *any* content of the edition changes after the approval request was posted (headline, summary, image, stat, section settings…), a DB trigger marks the open request `superseded` and moves the edition back to `draft_generated`. An `APPROVE` in a superseded thread is rejected with "this draft changed after the request — a new approval request is needed". Changes to a story's own `editorial_status` do not count as content changes. The approved content hash is also stored for audit.

Edits/deletes: a decision is captured from the message as first read (permalink + text snapshot stored); later edits or deletion do not alter the audit record and an edited message is never re-evaluated as a decision.

## 4. Shared-channel rule: the bot must not read its own workflow as content

`#newsletter-pg` is shared by several kinds of message, so any collector that reads it must **exclude**: (a) any message from the bot user, (b) any message inside a workflow thread (a thread whose root is in `slack_workflow_messages`), and (c) **any digest thread**: a root whose first line is `MATCHA_NEWSLETTER_DIGEST_V1`, plus every reply in it. Digest threads go only to the digest parser (section 0). Workflow and digest threads are handled by their own processors, never as raw content.

**Open question for the owner (not decided here):** whether ordinary human posts in the `#newsletter-pg` main timeline remain eligible raw content, as v2 said, or whether raw content comes only from `#general_mesa_squad` through the routine. Until decided, the safe default is that nothing in `#newsletter-pg` is ingested as raw content.

## 5. Data model changes — proposed "migration 3" (additive; not applied)

**Existing tables are kept.** Changes:

| Table | Change |
|---|---|
| `automation_settings` | **add** `newsletter_channel_id text` (seed `C0CN3CL9Y1Z`), `auto_publish_on_approval bool default false`, `approval_expiry_hours int default 168`. **Drop** `request_channel_id` and `approval_channel_id` — both verified `NULL`, never used (needs your OK). |
| `newsletter_editions.status` | **add** `'rejected'` to the CHECK list (re-openable to `draft`). |
| `story_approvals` | **add** `slack_user_id`, `slack_channel_id`, `slack_thread_ts` (approval message), `slack_permalink`, `content_hash`, `workflow_message_id` (FK). Existing `slack_message_ts` = the decision reply's ts; `comments`, `action`, `created_at`, `admin_id` already exist. |
| `slack_messages` | **add** `workflow_message_id` (FK) so every stored reply is tied to its thread; `ignored_reason text`. |

**New table `slack_workflow_messages`** — registry of every message the bot posts:

`id · edition_id · kind (collection_summary | missing_content_request | draft_preview | approval_request | notice) · section_id? · request_id? · slack_channel_id · slack_ts? · thread_ts? · status (pending_send | sent | dry_run | failed | superseded | decided | expired) · idempotency_key UNIQUE · ref_code UNIQUE · content_hash? · revision · reply_cursor (last processed reply ts) · expires_at · payload jsonb · error · run_id · timestamps`.
Indexes/constraints: one *open* `approval_request` per edition and one open `missing_content_request` per (edition, section) via partial unique indexes; `UNIQUE (slack_channel_id, slack_ts)`.

**Security-critical logic lives in the database**, so a bug in app code cannot approve something it shouldn't:

* `apply_slack_decision(channel, thread_ts, reply_ts, slack_user, decision, comment, permalink)` — `SECURITY DEFINER`, executable by `service_role` only. In one transaction it runs checks 1–4 above, inserts the `story_approvals` row, and updates the edition + request. Returns `applied | ignored(reason)`.
* **Trigger on `story_approvals`** (`channel = 'slack'`): requires `slack_channel_id = newsletter_channel_id`, a non-null `slack_thread_ts` that is an open `approval_request`, and a `slack_user_id` that satisfies both locks and maps to `admin_id`. Even a service-role bug cannot record a Slack approval from a non-approver or another channel.
* **Edition guard (extends the Phase 1 publish gate):** a transition to `approved` requires a matching recent `approved` row in `story_approvals` by `approved_by`. This applies to dashboard approvals too, so *no approval exists without a log row*. (The Phase 1 live-test script creates approvals directly, so I will update it alongside.)
* **Content-change trigger** → supersedes the open approval request (section 3a).
* RLS: `slack_workflow_messages` readable by admins, writable only via service role. No public access, same as the other Slack tables.

### 5a. Digest provenance — **PROPOSED only, not implemented, not in the live database**

The live tables (migration 1) are `slack_channels`, `slack_messages`, `content_sources`, `story_approvals`, `missing_content_requests`, `automation_logs`, `automation_settings`. `slack_channels` has **no** access-method column, and `slack_messages` has **no** digest provenance columns (it has `channel_id`, `slack_ts`, `thread_ts`, `user_id`, `user_name`, `text`, `permalink`, `files`, `urls`, `posted_at`, `is_admin_response`, `relevance`, `classification`, `processing_status`, unique on `(channel_id, slack_ts)`).

Possible additions, to be designed and approved in a later migration (names are placeholders):

| Where | PROPOSED field | Purpose |
|---|---|---|
| `slack_channels` | `access_method` (`bot_api` or `connector_digest`) | Record that `#general_mesa_squad` is read by the routine, not the bot |
| `slack_messages` or a new table | `ingest_source` (`raw` or `digest`) | Keep digest-derived rows apart from raw content |
| same | `digest_id`, `digest_item_ref`, `digest_root_ts`, `digest_reply_ts` | Trace every row to the exact digest message |
| new `slack_digests` table | digest id (unique), edition id, root ts, status, item and quarantine counts, parser warnings, `is_test`, `ingested_at` | Detect duplicate digests, record rejected or incomplete ones, keep test digests separate |

None of these exist. The parser output already carries the values they would store.

Everything above will be tested first on the local Postgres copy (as in Phase 1), then verified on the live project after you apply it.

## 6. Slack app (final scopes)

Bot token scopes: `groups:read`, `groups:history` (private `#newsletter-pg`), `channels:read`, `channels:history` (public sources), `users:read`, `files:read`, `chat:write`.
Not requested: `chat:write.public`, `channels:join`, `im:write`, `files:write`, `reactions:*`, user tokens, admin scopes.
The bot must be **invited** to `#newsletter-pg` only. It is **never** invited to `#general_mesa_squad` (read by the routine through the connector). A missing invite is detected and shown in the dashboard, never worked around. `channels:history` (public channels) must not be used to reach `#general_mesa_squad`: if the final scope list can be satisfied by `groups:*` alone, drop the `channels:*` scopes, and confirm the channel's visibility first.
Replies are read by **polling** `conversations.replies` for open threads (no public endpoint needed; resumable via `reply_cursor`). Events API can be added later for instant replies without changing the data model.

## 7. Failure handling and idempotency

* **Duplicate posts:** a message row is written as `pending_send` with its `idempotency_key` and `ref_code` *before* calling Slack; after a crash/timeout the retry first scans recent channel history for that `ref_code` before re-posting. A restart can never double-post a request or an approval message.
* **Rate limits:** honour `Retry-After`; exponential backoff; one run's failure never marks later steps done.
* **Expiry:** open requests expire (`approval_expiry_hours`); the bot posts one notice; decisions after expiry are ignored; a new request can be created.
* **Admin never replies:** reminders are bounded (max 2) then the edition stays `awaiting_admin_input`; nothing auto-completes and no section is auto-marked complete.
* **Images in replies:** downloaded with the bot token into the private `slack-imports` bucket; promoted to `newsletter-media` only after admin clearance (Phase 1 rule). Inaccessible files → flagged, upload requested.

## 8. Dry-run and testing (no real messages)

* `automation_settings.dry_run = true` is the default. In dry-run every post is written to `slack_workflow_messages` as `dry_run` with a synthetic `ts` and its full payload; **the Slack client is never called**.
* The decision engine is tested **offline** with simulated inbound events: approver vs non-approver, right thread vs wrong thread, other channel, bot message, edited message, ambiguous text, double decision, simultaneous decisions, expired, superseded-by-edit, wrong keyword case/whitespace. Run on the local Postgres copy, then on the live DB with throwaway data.
* A **single, clearly labelled live smoke test** in `#newsletter-pg` happens only after you explicitly say so, with a throwaway `zz` edition, one message, and cleanup.

## 9. Revised phase plan

| Phase | Scope | State |
|---|---|---|
| 1 | Supabase, schema, RLS, storage, admin sign-in, December draft | **Done** (one dashboard setting outstanding: disable public sign-ups) |
| 2a | Migration 3 + local tests + live verify (single-channel schema, decision function, triggers) | Next, after your approval |
| 2b | Slack app manifest; Slack client (read-only first); channel/permission checks | |
| 3 | Content collection (rolling window, threads, files, dedupe, resumable) with the shared-channel exclusions | |
| 4 | Privacy filter → Claude classification → validated structured drafts | |
| 5 | Missing-content threads + reply processing + `NO UPDATES` | |
| 6 | Populate the existing edition model (draft per month) | |
| 7 | Draft preview + final approval thread + `apply_slack_decision` wiring | |
| 8 | Hosting decision, deploy (**only with your approval**), independent monthly scheduler | |

Note for Phase 7: admins need to *see* the draft. Until the app is deployed, the dashboard preview link is localhost-only, so real Slack-based approval review is practical only after Phase 8's hosting. Offline/dry-run testing is unaffected.

## 10. Decisions needed

1. **Drop** the two unused channel columns (`request_channel_id`, `approval_channel_id`) in favour of `newsletter_channel_id`? (Recommended; both are empty.)
2. **`APPROVE` → approved only** (recommended; `auto_publish_on_approval` stays off until you flip it) **or** approve-and-publish immediately?
3. **`REJECT`** → new `rejected` edition status (recommended) or reuse `changes_requested`/`draft`?
4. **Either** Nidhi **or** Anshika is enough to approve — correct?
5. ~~Nidhi's and Anshika's Slack member IDs~~ **Known:** Nidhi J `U0B2DH0MZ2A`, Anshika Vishwakarma `U0C3CJ4NT52`. The routine's authorised poster is `U0ARV4NN000`.
6. Approval expiry: 7 days OK?
