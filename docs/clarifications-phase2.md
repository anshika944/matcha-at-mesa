# Phase 2 — clarification replies and proposal-first draft revisions

> **Channel policy updated 2026-12-24.** `#general_mesa_squad` (C04RK5MMX18) is now the READ-ONLY content source, read by the app with `SLACK_READER_TOKEN`. `#newsletter-pg` (C0CN3CL9Y1Z) is the only channel the app writes to, with `SLACK_NOTIFIER_TOKEN`. Statements below that say the app never reads `#general_mesa_squad`, or that one bot token is used, describe the earlier design. See `slack-architecture.md` section 0.


**Status: built and tested LOCALLY only** (PGlite + recording fake Slack + mock AI). Nothing is applied, wired to real Slack, scheduled or deployed.
Migration `3e` is proposed in `supabase/proposed/` and is **not applied anywhere**. It needs 3a, 3b and 3d applied first.

## Channel rules (unchanged and enforced again here)
- `#newsletter-pg` (C0CN3CL9Y1Z) is the only channel read or (later) written. `#general_mesa_squad` (C04RK5MMX18) is never read, written or addressed.
- The reply reader is the existing read-only reader. `syncClarifications` checks every thread's channel with `assertDigestChannel` **before** reading it.
- The database enforces it too: `slack_reply_audit` and `request_responses` have a CHECK that the channel is `C0CN3CL9Y1Z`, and `apply_clarification` returns `wrong_channel` for anything else.
- Sample editions (year >= 2090) exist only in staging/local databases; a production database refuses them (3d). January 2027 is never used as sample data.

## How a clarification works
1. Phase 1 queues ONE message per digest listing, per item, which fields are missing. (Posting it is still a separate, unapproved step.)
2. An approver (Anshika `U0C3CJ4NT52` or Nidhi `U0B2DH0MZ2A`) replies in that digest thread, one line per answer:

       answer 2027-01-003 publisher: The Example Times
       answer 2027-01-003 publication_date: 2027-01-05

   Answerable fields: `publisher`, `link` (https only), `publication_date` (YYYY-MM-DD), `date_or_timeframe`, `role_and_company`.
   **Consent and photo clearance can never be given in chat** (`student_consent`, `photo_clearance`, `mentor_consent`): a person confirms them in the dashboard.
3. `syncClarifications` (read-only) filters: after our request message, in this thread, not a bot, no subtype, not edited, sender is an approver, and the text starts with `answer`.
   Ordinary chat and `approve` / `reject:` replies are ignored (they are handled by the existing decision sync).
4. Each line is validated locally (format, length, privacy scan, injection patterns, no markup/mentions/code/control or bidi characters) and then **re-validated by the database** (`apply_clarification`):
   channel, thread, digest, sender, edition open, request exists and is `sent`, was announced in this thread, reply is newer than the request message, not expired (14 days),
   field was requested, field is answerable, value is plain text, field not already answered (**first valid answer wins**; corrections happen in the dashboard).
5. Every outcome is written to `slack_reply_audit` (who, when, outcome, reason code — **never the reply text**). Accepted values go to `request_responses`.
   When every answerable field of a request has an answer the request becomes `responded` (it still blocks approval until an admin resolves it).
6. A value written by anyone but an approver is **never passed on**; only the fact of the attempt is audited.

## How a revision works
1. `runRegeneration` asks the database for stories with answers that no live or decided proposal has used (`list_regeneration_work`).
2. It rebuilds the item from the stored original sources, adds the answers as one clearly labelled extra source (`c1`), and runs the **same** `processItem` as the first draft:
   privacy exclusions, untrusted-source wrapping, schema validation, and traceability (numbers, quotes and claims must exist in the sources). The admin's edited text is never an input.
3. The result is stored as a **proposal** in `story_revisions` (`create_revision_proposal`). **The story is not touched.** Proposal content is immutable; rows are never deleted.
4. Limits: at most 5 proposals per story; at most 3 failed attempts per set of answers; the same answers never produce two proposals; newer answers supersede an unreviewed proposal.
5. Only a signed-in **full admin** can act, via `accept_revision(revision, fields[])` or `discard_revision(revision, reason)`:
   - the admin must **name the fields** to take (`headline`, `short_description`, `full_content`, `external_url`); unchosen fields are untouched;
   - if the story changed since the proposal was made, accepting returns `stale`, the proposal is marked superseded, and the admin's edit is kept — a fresh proposal can then be generated;
   - the text before the change is saved in `applied_before`; the story becomes `admin_edited`;
   - the existing 3b triggers bump the edition's content version and **withdraw any approval** (an `approved` edition returns to `awaiting_admin_approval`);
   - published editions and the protected December 2026 seed refuse it.
6. Nothing in this phase approves or publishes anything. Accepting a revision never approves it.

## Not built (deliberately)
- No route, cron or flag runs `syncClarifications` or `runRegeneration` — they are library code with tests only.
- No dashboard screen for revisions yet (original vs proposed side by side). The database functions are ready for it.
- No Supabase adapter for the new functions yet (the PGlite adapter in `src/lib/db-testing/pglite-supabase.mjs` is test-only).
- No "draft ready" or decision notices to Slack. The real poster is still unwired and needs separate approval.
- `CLARIFY_REPLIES_ENABLED` (default off) only changes the wording of the queued message so it explains the answer format.

## Found and fixed while building this phase
- **3d bug (not yet applied anywhere):** the sample/environment guard triggers called a function clients cannot execute, so a dashboard admin (or the service role) inserting an edition would have failed with "permission denied". The two guard functions are now `SECURITY DEFINER`; regression test added in `outbox.test.mjs`.

## Rollback
`supabase/proposed/down_3e_rollback.sql` drops the three tables and seven functions. It refuses to run if any answer, audit row or revision exists until you take a backup and `set app.confirm_backup = 'yes';`.
Stories that already took an accepted revision keep their text. Tested in PGlite only.

## Applying it later (needs your separate approval for each step)
3a -> 3b -> (3c) -> 3d -> 3e, each followed by its `verify_after_*.sql`; `preflight_3e_readonly.sql` first. Stop on any failed check.
