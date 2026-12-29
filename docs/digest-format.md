# MATCHA_NEWSLETTER_DIGEST_V1: format and parser rules

> **Channel policy updated 2026-12-24.** `#general_mesa_squad` (C04RK5MMX18) is now the READ-ONLY content source, read by the app with `SLACK_READER_TOKEN`. `#newsletter-pg` (C0CN3CL9Y1Z) is the only channel the app writes to, with `SLACK_NOTIFIER_TOKEN`. Statements below that say the app never reads `#general_mesa_squad`, or that one bot token is used, describe the earlier design. See `slack-architecture.md` section 0.


The Claude routine "Mesa Brief monthly intake and proposals" reads `#general_mesa_squad` through the Claude Slack
connector and posts a **digest** in `#newsletter-pg`. The Matcha backend (a later phase, using the custom bot token, which
only ever touches `#newsletter-pg`) reads that digest. This document is the contract between the two.
The parser is `src/lib/slack/digest/parse-digest.ts`.

The parser is **pure**: it takes plain message objects and returns a result. It has no Slack client, no network, no
environment variables, no Supabase and no I/O. Nothing in the app imports it yet; ingestion is a separate, unapproved step.

The text below describes what the **saved routine prompt** actually says, and how the parser reads it. Where the prompt is
loose, the parser is deliberately tolerant and the tolerance is listed. It stays strict wherever security is involved.

## 1. Message layout

One digest is one Slack thread, posted by the trusted account (`U0ARV4NN000`):

| Message | Content (what the routine prompt says) |
|---|---|
| Root | Line 1 exactly `MATCHA_NEWSLETTER_DIGEST_V1`, then a `BEGIN` line, the JSON header, an `END` line |
| One reply per item | A `BEGIN_ITEM` line, the item JSON, an `END_ITEM` line |
| Final reply | `MATCHA_NEWSLETTER_DIGEST_V1_END`, the digest id, then the number of item replies sent |

### Accepted spellings

| Part | Accepted | Not accepted |
|---|---|---|
| Item delimiters | `BEGIN_ITEM` / `END_ITEM` (the routine's form) **or** `MATCHA_NEWSLETTER_DIGEST_V1 BEGIN_ITEM` / `... END_ITEM` (older form). The two styles may be mixed. | Any other spelling (`BEGIN_ITEMS`, lowercase, extra words) |
| Header delimiters | bare `BEGIN` / `END` only | Marker-prefixed forms |
| END reply | `<END marker> <digest_id> 4`, `... items=4`, `... items: 4`, `... items = 4` | A missing, non-numeric, negative or decimal count; any text after the count |
| Code fences | A ```` ``` ```` line before or after a block is ignored | |
| Connector footer | A trailing `*Sent using* <@U...\|Claude>` line (also `Sent using Claude`) is ignored on every message | Other trailing text on the root produces a warning |

Slack's own escaping is undone exactly once: `<url|label>` becomes `label`, `<url>` becomes `url`, then `&lt; &gt; &amp;`
become `< > &`. Mentions such as `<@U123>` are left as Slack returns them.

### END count rules

The digest id must equal the root's `digest_id` exactly. The count must equal **either** the header's `item_count` (items)
**or** the number of item reply messages (the prompt says "number of item replies sent"). The two differ only when an item
is split over several replies. Any other number rejects the whole digest.

### Header

```json
{"schema":"MATCHA_NEWSLETTER_DIGEST_V1","digest_id":"MBD-2027-01-20261220",
 "edition":{"id":"2027-01","number":2,"release_date":"2027-01-05"},
 "scan":{"channel_id":"C04RK5MMX18","from":"2026-11-20","to":"2026-12-20"},
 "item_count":4,"excluded_count":14,"generated_by":"routine"}
```

- `digest_id` is `MBD-<edition id>-<run date YYYYMMDD>`.
- `edition.number` = months from December 2026 to the release month, plus one (2027-01 is 2).
- `release_date` is the 5th of the edition month.
- `scan.channel_id` must be `C04RK5MMX18` (`#general_mesa_squad`).

### Item

Fields: `schema`, `digest_id`, `ref` (`<edition id>-NNN`), `section` (`mesa_in_the_news`, `inside_mesa`,
`student_spotlight`, `mentor_spotlight`), `summary_ai`, `sources[]`, `thread_replies[]`, `thread_replies_status`
(`complete|truncated|none`), `related_refs[]`, `flags[]`, `unavailable[]`.

A **Slack source**: `source_type:"slack"`, `channel_id`, `message_ts`, `thread_ts|null`, `author_user_id|null`,
`author_display_name|null`, `permalink`, `permalink_method`, `text_verbatim`, `text_part`, `text_parts`, `files[]`,
`files_status` (`listed|none|unavailable`).
A **press source**: `source_type:"web_press"`, `url` (https), `publisher`, `published_date|null`, `headline_verbatim`.
A **thread reply**: `message_ts`, `author_user_id|null`, `permalink`, `text_verbatim`, and optionally `thread_ts`.

Known flags: `contains_figures_needs_clearance`, `student_named`, `mentor_named`, `has_image`,
`needs_photo_clearance`, `internal_only_possible`, `truncated_text`, `test_data`.

### Long messages (split items)

The prompt says only: "split it across replies with text_part and text_parts and the same ref". The parser therefore
accepts either layout, matching sources by their **Slack message timestamp**, never by position:

- **Repeated metadata (full replica):** every reply carries all of the item's sources; only the long source's
  `text_part` changes. Short sources repeat unchanged with `text_part: 1`, `text_parts: 1`.
- **Continuation only:** later replies carry only the continued source.

Rules for a source with `text_parts: N`:

1. Parts 1 to N must each appear **exactly once** across the replies for that `ref`.
2. Every reply must agree on `text_parts`.
3. Text is joined **in part number order**. Parts posted out of order are accepted with the warning `PARTS_OUT_OF_ORDER`.
4. A source repeated with `text_parts: 1` must have identical `text_verbatim` each time (`REPEATED_SOURCE_CONFLICT` otherwise).
5. Every reply sharing a `ref` must contain a part of some split source, and all must agree on `section`.
   Two whole items with the same `ref` and no split are `DUPLICATE_REF`.
6. Item-level fields (summary, flags, status) come from the reply carrying part 1.

A missing, duplicated or out-of-range part quarantines that item only.

## 2. Validation policy

**Digest-level failures reject the whole digest. No items are returned and `ingestable` is false.**

| Code | Meaning | Status |
|---|---|---|
| `ROOT_MISSING`, `ROOT_IS_REPLY`, `ROOT_MARKER_INVALID`, `ROOT_FORMAT_INVALID` | The root is not a well-formed digest root | `invalid` |
| `BOT_POSTER`, `UNEXPECTED_SUBTYPE`, `UNTRUSTED_POSTER` | Root posted by a bot or app, with a Slack subtype, or by an account that is not trusted | `invalid` |
| `MESSAGE_CONFLICT` | Two different messages share one timestamp | `invalid` |
| `HEADER_*` (`JSON_MALFORMED`, `FIELD_MISSING`, `FIELD_INVALID`) | Header cannot be parsed or fails its schema | `invalid` |
| `DIGEST_ID_INVALID`, `DIGEST_ID_DATE_INVALID`, `EDITION_ID_MISMATCH`, `EDITION_NUMBER_MISMATCH`, `RELEASE_DATE_MISMATCH`, `SCAN_CHANNEL_MISMATCH`, `SCAN_RANGE_INVALID` | Header facts disagree with each other or with policy | `invalid` |
| `END_MISSING` | No END reply (may still be posting, retry later) | `incomplete` |
| `END_DUPLICATE`, `END_MALFORMED`, `END_DIGEST_MISMATCH`, `END_COUNT_MISMATCH` | END reply wrong | `invalid` |
| `ITEM_COUNT_MISMATCH` | Distinct items found differ from `item_count` | `invalid` |
| `TEST_DATA_REJECTED` | A test marker or fixture identifier is present | `rejected_test` |

**Item-level failures quarantine only that item.** Valid items are kept and the digest stays `complete`:
`ITEM_JSON_MALFORMED`, `ITEM_BLOCK_UNTERMINATED`, `FIELD_MISSING`, `FIELD_INVALID`, `ITEM_DIGEST_MISMATCH`, `REF_INVALID`,
`REF_EDITION_MISMATCH`, `SOURCE_CHANNEL_MISMATCH`, `EMPTY_VERBATIM`, `DUPLICATE_REF`, `DUPLICATE_SOURCE`,
`DUPLICATE_SOURCE_IN_ITEM`, `ITEM_PARTS_INCOMPLETE`, `ITEM_PARTS_INVALID`, `REPEATED_SOURCE_CONFLICT`.

**Duplicate sources across items:** the same source (a Slack channel plus `message_ts`, or the same press URL ignoring
case, trailing slash and fragment) may appear in only one item. The later item is quarantined. Related updates must be
merged into one item with several sources.

**Warnings** (the digest is not affected): `ITEM_UNKNOWN_FIELD`, `SOURCE_UNKNOWN_FIELD`, `HEADER_UNKNOWN_FIELD`, `UNKNOWN_FLAG`,
`RELATED_REF_UNKNOWN`, `PERMALINK_CORRECTED`, `PERMALINK_THREAD_UNLISTED`, `UNAVAILABLE_NOT_LISTED`, `FILES_STATUS_INCONSISTENT`,
`THREAD_STATUS_INCONSISTENT`, `RUN_DATE_EDITION_MISMATCH`, `END_NOT_LAST`, `PARTS_OUT_OF_ORDER`, `DATE_UNPARSEABLE`,
`EMPTY_TEXT_WITH_FILES`, `ROOT_TRAILING_CONTENT`, `MESSAGE_DUPLICATE_IGNORED`, and ignored replies (`REPLY_IGNORED_UNTRUSTED`,
`REPLY_NOT_IN_THREAD`, `REPLY_UNRECOGNISED`).

Replies from any account other than the trusted poster, from a bot, or with a Slack subtype other than none or
`thread_broadcast`, are ignored and can never satisfy an item count. The same message supplied twice (for example by
overlapping pagination) is ignored; two different messages with one timestamp reject the digest.

## 3. Statuses

| Status | Meaning | `ingestable` |
|---|---|---|
| `complete` | All digest-level checks passed (some items may be quarantined) | true |
| `incomplete` | END reply not found yet | false |
| `invalid` | A digest-level check failed | false |
| `rejected_test` | Carries a test marker or fixture identifier | false |
| `test` | Test data parsed on purpose (`allowTestData: true`) | **always false** |

## 4. Publication dates (press sources)

The routine may write any date text. The parser keeps exactly what was reported (`published_date_reported`) and adds an ISO
`published_date` only when it can do so reliably.

- Understood: ISO dates and datetimes, `13 October 2026`, `13th Oct, 2026`, `October 13, 2026`, `Sept. 5, 2026`.
- **Never guessed:** numeric day/month orders (`03/04/2026`), month-only or year-only values, impossible dates (`2026-02-30`).
  These keep the original text, give `published_date: null` and raise the warning `DATE_UNPARSEABLE`. The item is not quarantined.
- Blank or null dates are silent. A non-string date is a schema error that quarantines the item.

## 5. Empty source text

- Empty or whitespace-only `text_verbatim` **with at least one attachment** (`files[]` with a non-empty `file_id`) is
  accepted with the warning `EMPTY_TEXT_WITH_FILES`, so an admin reviews it. The original text is preserved untouched.
- Empty text with **no** attachment is quarantined (`EMPTY_VERBATIM`), unless the item lists `text_verbatim` in `unavailable`.

## 6. Permalinks

The routine cannot read permalinks from the connector, so it builds them:
`https://mesa-school.slack.com/archives/<channel>/p<ts without the dot>`. The Slack thread form adds
`?thread_ts=<parent ts>&cid=<channel>`.

The parser checks them as a **format only**. It never proves that the Slack message exists, and every parsed source carries
`slack_existence_verified: false`.

- **Sources:** a well-formed permalink for that exact channel and timestamp is **kept as reported**: the plain form, or the
  thread form for the source's **own** thread. Only a malformed one, or one naming a different thread, is rebuilt
  (`PERMALINK_CORRECTED`, `permalink_corrected: true`, the reported text stays in `permalink_reported`).
- **Merged items:** a merged item may hold sources from several threads. A source is never given another source's thread.
- **Thread replies:** a well-formed permalink is kept. If its thread is not the thread of any source in the item it is still
  kept, with `PERMALINK_THREAD_UNLISTED`. A malformed one is rebuilt using the reply's own `thread_ts` if given, else the
  item's only thread, else **without** a thread parameter. A thread is never guessed.

## 7. Identity checks (trusted poster, bots, apps)

The digest root and every reply that counts must come from the trusted poster ID `U0ARV4NN000`. This ID is a constant in the
parser and is not widened by this document.

| Check | Result |
|---|---|
| `user` missing or not in the trusted list | root: `UNTRUSTED_POSTER`; reply: ignored |
| `bot_id` set, or `subtype` is `bot_message` | root: `BOT_POSTER`; reply: ignored |
| Any other `subtype` on the root | root: `UNEXPECTED_SUBTYPE`; reply: ignored (except `thread_broadcast`) |
| Lookalike display names | never used; only IDs are compared |

### Raw Slack fields: verified by a read-only inspection (16 Dec 2026)

A read-only `conversations.history` of `#newsletter-pg` (no messages sent) showed the real connector-posted 1 Dec intake message as:

| Field | Observed |
|---|---|
| `user` | `U0ARV4NN000` |
| `app_id` | `A08SF47R6P4` (the Claude connector app) |
| `bot_id` | **absent** |
| `subtype` | **absent** |
| `team`, `blocks` | present (`blocks`: 2 items) |
| `thread_ts` / `reply_count` | `thread_ts` equals its own `ts`; `reply_count` 3 |
| footer | `Sent using` line present in `text` |

Conclusions: the parser's rejection of `bot_id` and any subtype does **not** reject real routine posts, so those rules are unchanged.
`app_id` is not read by the parser. The **ingestion layer** (not the parser) additionally pins `app_id` to `A08SF47R6P4`
(override with `SLACK_TRUSTED_APP_IDS`) for the root and every reply: a different or missing app id fails closed.
Still unverified: the shape of a real digest root and reply (none has been posted, the routine has never run). The first real digest must be
inspected the same read-only way before ingestion is relied on.

## 8. Test data safeguards

Test data is identified **by explicit markers and fixture identifiers, never by timestamps**:

- header `"test": true`, or an item `"test": true`, or the flag `test_data`;
- a `FIXTURE-` or `TEST-` prefix on the `digest_id`;
- an author id (source or thread reply) or a file id containing `FIXTURE`.

Any one of these makes the parser return `rejected_test` and no items, unless `allowTestData: true` is passed. Even then
the result is `status: "test"` with `ingestable: false`. A test marker never bypasses the poster or header checks.
Ordinary words such as "test" or "fixture" in message text or display names are not markers.

Fixtures live in `src/lib/slack/digest/__fixtures__/` and tests in `__tests__/`. No production code imports either folder,
and a test enforces that. The one place an unmarked digest is built is in memory inside a test run, to exercise the production
success path; it is never written to disk, a database or Slack.

## 9. Known limits

- "Verbatim" means as the Slack connector returned it. Link and mention markup may differ slightly from the original message.
- The routine is an LLM run: it can emit malformed JSON or mis-copy text. The parser catches shape errors; it cannot compare
  text against the source, because the bot is not a member of `#general_mesa_squad`.
- The parser cannot prove who wrote the original messages; `author_user_id` is as reported by the routine.
- Digests are checked one at a time. Duplicates **across** digests (overlapping scan windows) are the ingestion layer's job.

## 10. Running the tests

```
npm run test:digest
```

Uses Node's built-in `node:test`. No extra dependency.

## 11. Tooling note

The parser is one file whose only import is `zod`, and the tests and fixtures are `.mjs`. Reason: Node needs `.ts`
extensions on relative imports, and this project's `tsconfig.json` does not allow them. If `allowImportingTsExtensions`
is ever enabled, the parser can be split into modules and the tests converted to TypeScript.
