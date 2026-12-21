// TEST FIXTURES ONLY. Nothing in here is real newsletter content.
//
// Isolation rules (enforced by __tests__/isolation.test.mjs):
//  - Production code must never import this folder.
//  - Every fixture digest is explicitly marked: header `"test": true`, digest_id prefix `FIXTURE-`,
//    item `"test": true` + flag `test_data`, author IDs starting `UFIXTURE`, and text starting `FIXTURE:`.
//  - The parser rejects marked digests unless `allowTestData` is set. It decides on those markers and
//    identifiers, not on timestamps.
//  - The one place an UNMARKED digest is built (`marked: false`) is in-memory inside a test run, to exercise
//    the production success path. It is never written to disk, a database or Slack.

export const MARKER = "MATCHA_NEWSLETTER_DIGEST_V1";
export const TRUSTED = "U0ARV4NN000";
export const CHANNEL = "C04RK5MMX18";
export const WORKSPACE = "https://mesa-school.slack.com";

/** Fake Slack timestamp: n seconds after a fixed fake epoch. */
export const ts = (n) => `${1000000000 + n}.000100`;
const permalink = (channel, t) => `${WORKSPACE}/archives/${channel}/p${t.replace(".", "")}`;
const replyPermalink = (channel, t, parent) => `${permalink(channel, t)}?thread_ts=${parent}&cid=${channel}`;

export function slackSource(n, over = {}) {
  const message_ts = ts(100 + n);
  return {
    source_type: "slack",
    channel_id: CHANNEL,
    message_ts,
    thread_ts: null,
    author_user_id: `UFIXTURE${String(n).padStart(2, "0")}`,
    author_display_name: `Fixture Person ${n}`,
    permalink: permalink(CHANNEL, message_ts),
    permalink_method: "constructed",
    text_verbatim: `FIXTURE: example message ${n}.`,
    text_part: 1,
    text_parts: 1,
    files: [],
    files_status: "none",
    ...over,
  };
}

export function pressSource(n, over = {}) {
  return {
    source_type: "web_press",
    url: `https://fixture.example.invalid/press/${n}`,
    publisher: "Fixture Times",
    published_date: "2026-12-01",
    headline_verbatim: `FIXTURE: example headline ${n}`,
    ...over,
  };
}

/** Items covering all four sections. `marked` controls the explicit test markers. */
export function sampleItems(digestId, { marked = true } = {}) {
  const base = (ref, section, summary, sources, extra = {}) => ({
    schema: MARKER,
    digest_id: digestId,
    ref: `2027-01-${ref}`,
    section,
    summary_ai: `FIXTURE: ${summary}`,
    sources,
    thread_replies: [],
    thread_replies_status: "none",
    related_refs: [],
    flags: [],
    unavailable: [],
    ...(marked ? { test: true } : {}),
    ...extra,
  });
  const tagged = (flags) => (marked ? [...flags, "test_data"] : flags);

  const insideSrc1 = slackSource(3, { text_verbatim: "FIXTURE: Launch of the example programme.\nSecond line with ₹ 1,00,000 & <angle> brackets." });
  const insideSrc2 = slackSource(4, { thread_ts: insideSrc1.message_ts, text_verbatim: "FIXTURE: a related follow up." });
  const studentSrc = slackSource(5, {
    files: [{ file_id: "FFIXTURE001", name: "fixture-photo.png", mimetype: "image/png", size: 1234 }],
    files_status: "listed",
  });
  const mentorSrc = slackSource(6, { author_user_id: null, author_display_name: null });

  return [
    base("001", "mesa_in_the_news", "an example press item with a Slack source.", [pressSource(1), slackSource(2)], { flags: tagged(["contains_figures_needs_clearance"]) }),
    base("002", "inside_mesa", "an example merged internal update.", [insideSrc1, insideSrc2], {
      thread_replies: [{ message_ts: ts(150), author_user_id: "UFIXTURE90", permalink: replyPermalink(CHANNEL, ts(150), insideSrc1.message_ts), text_verbatim: "FIXTURE: a thread reply." }],
      thread_replies_status: "complete",
      related_refs: ["2027-01-003"],
      flags: tagged(["internal_only_possible"]),
    }),
    base("003", "student_spotlight", "an example student update.", [studentSrc], { flags: tagged(["student_named", "has_image", "needs_photo_clearance"]) }),
    base("004", "mentor_spotlight", "an example mentor update with an unavailable author.", [mentorSrc], { flags: tagged(["mentor_named"]), unavailable: ["author_user_id"] }),
  ];
}

export function headerFor(digestId, itemCount, { marked = true, over = {} } = {}) {
  return {
    schema: MARKER,
    digest_id: digestId,
    edition: { id: "2027-01", number: 2, release_date: "2027-01-05" },
    scan: { channel_id: CHANNEL, from: "2026-11-20", to: "2026-12-20" },
    item_count: itemCount,
    excluded_count: 3,
    generated_by: "routine",
    ...(marked ? { test: true } : {}),
    ...over,
  };
}

export const rootText = (header) => `${MARKER}\nBEGIN\n${JSON.stringify(header)}\nEND`;
export const itemText = (item) => `${MARKER} BEGIN_ITEM\n${JSON.stringify(item)}\n${MARKER} END_ITEM`;
export const endText = (digestId, n) => `${MARKER}_END ${digestId} items=${n}`;

/** Mimic what Slack's API does to message text: escape & < > and wrap bare URLs in <...>. */
export const slackify = (text) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/(https:\/\/[^\s"\\]+)/g, "<$1>");

/**
 * Build a thread: [root, ...item replies, END].
 * @param {object} o
 * @param {boolean} [o.marked=true]   explicit test markers + FIXTURE- digest id
 * @param {object[]} [o.items]
 * @param {object} [o.headerOver]
 * @param {number|null} [o.endCount]  override END items=
 * @param {boolean} [o.omitEnd]
 * @param {string} [o.endDigestId]
 * @param {string} [o.poster]
 * @param {boolean} [o.keepFixtureIds=false]  when unmarked, keep UFIXTURE author ids (used only to test the identifier guard)
 */
export function buildThread(o = {}) {
  const marked = o.marked ?? true;
  const digestId = o.digestId ?? (marked ? "FIXTURE-MBD-2027-01-20261220" : "MBD-2027-01-20261220");
  let items = o.items ?? sampleItems(digestId, { marked });
  // An UNMARKED in-memory digest must not carry fixture identifiers (the parser treats them as test data).
  const neutral = (text) => text.replace(/UFIXTURE(\d\d)/g, "UPARSER$1").replace(/FFIXTURE(\d+)/g, "FPARSER$1");
  if (!marked && !o.keepFixtureIds) items = items.map((it) => (typeof it === "string" ? neutral(it) : JSON.parse(neutral(JSON.stringify(it)))));
  const poster = o.poster ?? TRUSTED;
  const rootTs = ts(0);
  const msg = (n, text, over = {}) => ({ ts: ts(n), thread_ts: rootTs, user: poster, bot_id: null, subtype: null, text, ...over });
  const root = { ts: rootTs, thread_ts: null, user: poster, bot_id: null, subtype: null, text: rootText(headerFor(digestId, o.headerItemCount ?? items.length, { marked, over: o.headerOver })) };
  const replies = items.map((it, i) => msg(10 + i, typeof it === "string" ? it : itemText(it)));
  const thread = [root, ...replies];
  if (!o.omitEnd) thread.push(msg(50, endText(o.endDigestId ?? digestId, o.endCount ?? items.length)));
  return thread;
}

/** Deep clone helper for tests that tweak one field. */
export const clone = (v) => JSON.parse(JSON.stringify(v));
