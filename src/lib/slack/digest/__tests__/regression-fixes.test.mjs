// Regression tests for the compatibility-audit fixes (C1, C2, M1-M4, L1) and the hardening around them.
// All digests here are built in memory by the test fixtures; nothing touches Slack, the network or Supabase.
import test from "node:test";
import assert from "node:assert/strict";
import { parseDigestThread, normalisePublishedDate, expectedPermalink, expectedReplyPermalink } from "../parse-digest.ts";
import { buildThread, sampleItems, slackSource, pressSource, ts, MARKER, CHANNEL, WORKSPACE } from "../__fixtures__/digest-fixtures.mjs";

const ID = "MBD-2027-01-20261220";
const END = `${MARKER}_END`;
const fresh = () => sampleItems(ID, { marked: false });
const mk = (items, o = {}) => buildThread({ marked: false, items, ...o });
const codes = (list) => list.map((i) => i.code);
const all = (r) => codes(r.issues);
const FOOT = "\n*Sent using* <@U0AGW9Y6K53|Claude>";

const bare = (thread) => thread.map((m) => ({ ...m, text: m.text.replaceAll(`${MARKER} BEGIN_ITEM`, "BEGIN_ITEM").replaceAll(`${MARKER} END_ITEM`, "END_ITEM") }));
const setEnd = (thread, text) => { const t = [...thread]; t[t.length - 1] = { ...t[t.length - 1], text }; return t; };
const mapMsgs = (thread, fn) => thread.map(fn);
const rejected = (r, code, status = "invalid") => {
  assert.equal(r.status, status, `${r.status}: ${JSON.stringify(r.issues)}`);
  assert.equal(r.ingestable, false);
  assert.equal(r.items.length, 0, "a digest-level failure returns NO items");
  assert.ok(all(r).includes(code), `expected ${code}, got ${all(r)}`);
};

// ───────────────────────── C1: item delimiters ─────────────────────────

test("C1 the routine's bare BEGIN_ITEM / END_ITEM delimiters are accepted", () => {
  const r = parseDigestThread(bare(mk(fresh())));
  assert.equal(r.status, "complete", JSON.stringify(r.issues));
  assert.equal(r.items.length, 4);
});

test("C1 the marker-prefixed delimiters are still accepted (backward compatible)", () => {
  assert.equal(parseDigestThread(mk(fresh())).status, "complete");
});

test("C1 mixed delimiter styles in one digest, and even within one reply, are accepted", () => {
  const t = mk(fresh());
  t[1] = { ...t[1], text: t[1].text.replace(`${MARKER} BEGIN_ITEM`, "BEGIN_ITEM") };           // bare begin, prefixed end
  t[2] = { ...t[2], text: t[2].text.replace(`${MARKER} END_ITEM`, "END_ITEM") };               // prefixed begin, bare end
  assert.equal(parseDigestThread(t).status, "complete");
});

test("C1 a bare BEGIN_ITEM with no END_ITEM is a quarantined item, not a crash", () => {
  const t = bare(mk(fresh()));
  t[2] = { ...t[2], text: t[2].text.replace("END_ITEM", "") };
  const r = parseDigestThread(t);
  assert.equal(r.status, "complete");
  assert.equal(r.items.length, 3);
  assert.ok(codes(r.quarantined[0].issues).includes("ITEM_BLOCK_UNTERMINATED"));
});

test("C1 near-miss delimiters are NOT accepted (BEGIN_ITEMS, lowercase, extra words)", () => {
  for (const wrong of ["BEGIN_ITEMS", "begin_item", "BEGIN ITEM", "BEGIN_ITEM now"]) {
    const t = bare(mk(fresh()));
    t[1] = { ...t[1], text: t[1].text.replace("BEGIN_ITEM", wrong) };
    const r = parseDigestThread(t);
    assert.equal(r.status, "invalid", wrong);                        // that item is missing, so the count fails
    assert.ok(all(r).includes("REPLY_UNRECOGNISED") && all(r).includes("ITEM_COUNT_MISMATCH"), wrong);
  }
});

test("C1 the header block still uses bare BEGIN / END (unchanged)", () => {
  const t = mk(fresh()); t[0] = { ...t[0], text: t[0].text.replace("\nBEGIN\n", `\n${MARKER} BEGIN\n`) };
  rejected(parseDigestThread(t), "ROOT_FORMAT_INVALID");
});

// ───────────────────────── C2: END marker formats and counts ─────────────────────────

for (const [label, suffix] of [["bare number", " 4"], ["items=N", " items=4"], ["items: N", " items: 4"], ["items = N", " items = 4"], ["extra spaces", "   items:   4   "]]) {
  test(`C2 END accepts: ${label}`, () => {
    const r = parseDigestThread(setEnd(mk(fresh()), `${END} ${ID}${suffix}`));
    assert.equal(r.status, "complete", JSON.stringify(r.issues));
    assert.equal(r.items.length, 4);
  });
}

for (const [label, build] of [["bare", (id, n) => `${END} ${id} ${n}`], ["items=", (id, n) => `${END} ${id} items=${n}`], ["items:", (id, n) => `${END} ${id} items: ${n}`]]) {
  test(`C2 END (${label}) with the wrong digest id is rejected`, () => rejected(parseDigestThread(setEnd(mk(fresh()), build("MBD-2027-01-20261221", 4))), "END_DIGEST_MISMATCH"));
  test(`C2 END (${label}) with the wrong count is rejected`, () => rejected(parseDigestThread(setEnd(mk(fresh()), build(ID, 9))), "END_COUNT_MISMATCH"));
  test(`C2 END (${label}) with count 0 for 4 items is rejected`, () => rejected(parseDigestThread(setEnd(mk(fresh()), build(ID, 0))), "END_COUNT_MISMATCH"));
}

test("C2 the digest id is compared exactly (case, truncation, suffix)", () => {
  for (const id of [ID.toLowerCase(), ID.slice(0, -1), `${ID}X`, "FIXTURE-" + ID]) {
    rejected(parseDigestThread(setEnd(mk(fresh()), `${END} ${id} 4`)), "END_DIGEST_MISMATCH");
  }
});

test("C2 malformed END replies are rejected: missing count, non-numeric, negative, junk after the count", () => {
  for (const tail of ["", " four", " items=", " items:", " items=four", " -4", " 4 extra", " 4.5", " items=4;"]) {
    rejected(parseDigestThread(setEnd(mk(fresh()), `${END} ${ID}${tail}`)), "END_MALFORMED");
  }
  rejected(parseDigestThread(setEnd(mk(fresh()), `${END}`)), "END_MALFORMED");
});

test("C2 END may equal the item REPLIES sent when an item is split (the routine's literal wording)", () => {
  const items = fresh();
  const a = structuredClone(items[2]); a.sources[0].text_parts = 2; a.sources[0].text_verbatim = "ab";
  const b = structuredClone(items[2]); b.sources[0].text_part = 2; b.sources[0].text_parts = 2; b.sources[0].text_verbatim = "cd";
  const list = [items[0], items[1], a, b, items[3]];                    // 4 items, 5 reply messages
  for (const n of [4, 5]) assert.equal(parseDigestThread(mk(list, { headerItemCount: 4, endCount: n })).status, "complete", String(n));
  rejected(parseDigestThread(mk(list, { headerItemCount: 4, endCount: 6 })), "END_COUNT_MISMATCH");
  rejected(parseDigestThread(mk(list, { headerItemCount: 4, endCount: 3 })), "END_COUNT_MISMATCH");
});

test("C2 a digest whose header count disagrees with the items is rejected even when END agrees with the header", () => {
  rejected(parseDigestThread(mk(fresh(), { headerItemCount: 5, endCount: 5 })), "ITEM_COUNT_MISMATCH");
  rejected(parseDigestThread(mk(fresh(), { headerItemCount: 3, endCount: 3 })), "ITEM_COUNT_MISMATCH");
});

test("C2 missing END and duplicated END", () => {
  rejected(parseDigestThread(mk(fresh(), { omitEnd: true })), "END_MISSING", "incomplete");
  const t = mk(fresh()); t.push({ ...t[t.length - 1], ts: ts(60) });
  rejected(parseDigestThread(t), "END_DUPLICATE");
});

// ───────────────────────── M1: split text with repeated source metadata ─────────────────────────

/** An item with a long source (split) and a short source. */
const twoSourceBase = () => {
  const it = fresh()[2];
  it.sources = [slackSource(5), slackSource(7, { text_verbatim: "FIXTURE: the short one" })];
  return it;
};
/** Build the replies of a split item. `repeat` repeats the short source in every reply (full replica). */
const splitReplies = (texts, { repeat = true, order } = {}) => {
  const base = twoSourceBase();
  const parts = texts.map((t, i) => {
    const it = structuredClone(base);
    it.sources[0].text_part = i + 1; it.sources[0].text_parts = texts.length; it.sources[0].text_verbatim = t;
    if (!repeat && i > 0) it.sources = [it.sources[0]];
    return it;
  });
  return (order ?? parts.map((_, i) => i)).map((i) => parts[i]);
};
const withSplit = (replies, o = {}) => parseDigestThread(mk([fresh()[0], fresh()[1], ...replies, fresh()[3]], { headerItemCount: 4, endCount: 4, ...o }));

test("M1 repeated metadata: every reply repeats the short source; text is joined, the short source appears once", () => {
  const r = withSplit(splitReplies(["alpha ", "beta ", "gamma"]));
  assert.equal(r.status, "complete", JSON.stringify(r.issues));
  const it = r.items.find((i) => i.ref === "2027-01-003");
  assert.equal(it.sources.length, 2, "short source is not duplicated");
  assert.equal(it.sources[0].text_verbatim, "alpha beta gamma");
  assert.equal(it.sources[1].text_verbatim, "FIXTURE: the short one");
  assert.equal(it.replyTs.length, 3);
});

test("M1 continuation-only replies (the continued source alone) still work", () => {
  const r = withSplit(splitReplies(["one ", "two"], { repeat: false }));
  assert.equal(r.status, "complete", JSON.stringify(r.issues));
  assert.equal(r.items.find((i) => i.ref === "2027-01-003").sources[0].text_verbatim, "one two");
});

test("M1 parts posted out of order are joined by part number and flagged", () => {
  const r = withSplit(splitReplies(["A", "B", "C"], { order: [0, 2, 1] }));
  assert.equal(r.status, "complete", JSON.stringify(r.issues));
  assert.equal(r.items.find((i) => i.ref === "2027-01-003").sources[0].text_verbatim, "ABC");
  assert.ok(all(r).includes("PARTS_OUT_OF_ORDER"));
});

test("M1 a missing part quarantines the item (part 2 of 3)", () => {
  const r = withSplit(splitReplies(["A", "B", "C"], { order: [0, 2] }));
  assert.equal(r.status, "complete");
  assert.deepEqual(r.quarantined.map((q) => q.ref), ["2027-01-003"]);
  assert.ok(codes(r.quarantined[0].issues).includes("ITEM_PARTS_INCOMPLETE"));
  assert.equal(r.items.length, 3, "other items are kept");
});

test("M1 part 1 missing (only continuations arrive) quarantines the item", () => {
  const r = withSplit(splitReplies(["A", "B", "C"], { order: [1, 2] }));
  assert.ok(codes(r.quarantined[0].issues).includes("ITEM_PARTS_INCOMPLETE"));
});

test("M1 a duplicated part quarantines the item", () => {
  const r = withSplit(splitReplies(["A", "B", "C"], { order: [0, 1, 1, 2] }));
  assert.deepEqual(r.quarantined.map((q) => q.ref), ["2027-01-003"]);
  assert.ok(codes(r.quarantined[0].issues).includes("ITEM_PARTS_INVALID"));
});

test("M1 a part number above text_parts quarantines the item", () => {
  const reps = splitReplies(["A", "B"]);
  reps[1].sources[0].text_part = 3;
  assert.ok(codes(withSplit(reps).quarantined[0].issues).includes("ITEM_PARTS_INVALID"));
});

test("M1 parts that disagree on text_parts quarantine the item", () => {
  const reps = splitReplies(["A", "B"]);
  reps[1].sources[0].text_parts = 3;
  assert.ok(codes(withSplit(reps).quarantined[0].issues).includes("ITEM_PARTS_INVALID"));
});

test("M1 a repeated source whose text changes between replies is a conflict, not silently merged", () => {
  const reps = splitReplies(["A", "B"]);
  reps[1].sources[1].text_verbatim = "FIXTURE: a different short text";
  const r = withSplit(reps);
  assert.deepEqual(r.quarantined.map((q) => q.ref), ["2027-01-003"]);
  assert.ok(codes(r.quarantined[0].issues).includes("REPEATED_SOURCE_CONFLICT"));
});

test("M1 sources are matched by Slack message timestamp, not by position", () => {
  const reps = splitReplies(["A", "B"]);
  reps[1].sources.reverse();                                         // short source first in the second reply
  const r = withSplit(reps);
  assert.equal(r.status, "complete", JSON.stringify(r.issues));
  assert.equal(r.items.find((i) => i.ref === "2027-01-003").sources[0].text_verbatim, "AB");
});

test("M1 two different long sources in one item are each reassembled", () => {
  const base = fresh()[2];
  base.sources = [slackSource(5), slackSource(6)];
  const mkPart = (n1, n2) => { const it = structuredClone(base); it.sources[0].text_part = n1; it.sources[0].text_parts = 2; it.sources[0].text_verbatim = n1 === 1 ? "A1" : "A2"; it.sources[1].text_part = n2; it.sources[1].text_parts = 2; it.sources[1].text_verbatim = n2 === 1 ? "B1" : "B2"; return it; };
  const r = withSplit([mkPart(1, 1), mkPart(2, 2)]);
  assert.equal(r.status, "complete", JSON.stringify(r.issues));
  const it = r.items.find((i) => i.ref === "2027-01-003");
  assert.deepEqual(it.sources.map((s) => s.text_verbatim), ["A1A2", "B1B2"]);
});

test("M1 a reply that carries the ref but no part of a split source is rejected for that item", () => {
  const reps = splitReplies(["A", "B"]);
  const stray = structuredClone(twoSourceBase()); stray.sources = [slackSource(9)];
  const r = withSplit([...reps, stray]);
  assert.deepEqual(r.quarantined.map((q) => q.ref), ["2027-01-003"]);
  assert.ok(codes(r.quarantined[0].issues).includes("ITEM_PARTS_INVALID"));
});

test("M1 parts that disagree on the item's section are rejected for that item", () => {
  const reps = splitReplies(["A", "B"]);
  reps[1].section = "inside_mesa";
  assert.ok(codes(withSplit(reps).quarantined[0].issues).includes("ITEM_PARTS_INVALID"));
});

test("M1 a plain duplicate ref (two whole items, no split) is still DUPLICATE_REF", () => {
  const items = fresh(); const twin = structuredClone(items[2]); twin.sources = [slackSource(60)];
  const r = parseDigestThread(mk([items[0], items[1], items[2], twin], { headerItemCount: 3, endCount: 4 }));
  assert.ok(codes(r.quarantined[0].issues).includes("DUPLICATE_REF"));
});

test("M1 a split item with a bad sibling reply is quarantined as a whole", () => {
  const reps = splitReplies(["A", "B"]);
  delete reps[1].summary_ai;
  const r = withSplit(reps);
  assert.deepEqual(r.quarantined.map((q) => q.ref), ["2027-01-003"]);
});

// ───────────────────────── M2: publication dates ─────────────────────────

test("M2 normalisePublishedDate: understood formats", () => {
  const cases = {
    "2026-10-13": "2026-10-13", "2026-10-13T08:30:00Z": "2026-10-13", "13 October 2026": "2026-10-13", "13th Oct, 2026": "2026-10-13",
    "October 13, 2026": "2026-10-13", "Oct 13 2026": "2026-10-13", "Sept. 5, 2026": "2026-09-05", "  5   January  2027 ": "2027-01-05", "29 February 2028": "2028-02-29",
  };
  for (const [raw, iso] of Object.entries(cases)) assert.equal(normalisePublishedDate(raw), iso, raw);
});

test("M2 normalisePublishedDate: ambiguous or impossible values are NOT guessed", () => {
  for (const raw of ["03/04/2026", "4-3-2026", "October 2026", "2026", "last Tuesday", "2026-02-30", "31 April 2026", "29 February 2027", "13 Octobre 2026", "", "13/13/2026"]) {
    assert.equal(normalisePublishedDate(raw), null, raw);
  }
});

const pressDigest = (published_date) => { const it = fresh(); it[0].sources[0] = pressSource(1, { published_date }); return parseDigestThread(mk(it)); };

test("M2 a non-ISO press date is accepted, normalised, and the original is kept", () => {
  const r = pressDigest("13 October 2026");
  assert.equal(r.status, "complete");
  assert.equal(r.quarantined.length, 0);
  const p = r.items[0].sources[0];
  assert.equal(p.published_date, "2026-10-13");
  assert.equal(p.published_date_reported, "13 October 2026");
  assert.equal(p.published_date_normalised, true);
  assert.ok(!all(r).includes("DATE_UNPARSEABLE"));
});

test("M2 an ISO date is kept as is and is not flagged as normalised", () => {
  const p = pressDigest("2026-10-13").items[0].sources[0];
  assert.deepEqual([p.published_date, p.published_date_reported, p.published_date_normalised], ["2026-10-13", "2026-10-13", false]);
});

test("M2 an unparseable date keeps the original, gives null, warns, and does NOT quarantine the item", () => {
  for (const raw of ["03/04/2026", "sometime in October", "2026-02-30"]) {
    const r = pressDigest(raw);
    assert.equal(r.status, "complete", raw);
    assert.equal(r.quarantined.length, 0, raw);
    const p = r.items[0].sources[0];
    assert.equal(p.published_date, null, raw);
    assert.equal(p.published_date_reported, raw, raw);
    assert.ok(all(r).includes("DATE_UNPARSEABLE"), raw);
  }
});

test("M2 null and blank dates are fine and silent", () => {
  for (const raw of [null, "", "   "]) {
    const r = pressDigest(raw);
    assert.equal(r.quarantined.length, 0);
    assert.equal(r.items[0].sources[0].published_date, null);
    assert.equal(r.items[0].sources[0].published_date_reported, null);
    assert.ok(!all(r).includes("DATE_UNPARSEABLE"));
  }
});

test("M2 a non-string date is a schema error that quarantines the item", () => {
  const it = fresh(); it[0].sources[0].published_date = 20261013;
  const r = parseDigestThread(mk(it));
  assert.deepEqual(r.quarantined.map((q) => q.ref), ["2027-01-001"]);
});

// ───────────────────────── M3: empty source text ─────────────────────────

const emptyText = (mutate) => { const it = fresh(); mutate(it); return parseDigestThread(mk(it)); };

test("M3 empty text WITH attachments is accepted with a manual-review warning", () => {
  const r = emptyText((it) => { it[2].sources[0].text_verbatim = ""; });                 // student source has a listed file
  assert.equal(r.status, "complete");
  assert.equal(r.quarantined.length, 0);
  assert.equal(r.items[2].sources[0].text_verbatim, "");
  assert.ok(all(r).includes("EMPTY_TEXT_WITH_FILES"));
});

test("M3 whitespace-only text with attachments is treated as empty (warning)", () => {
  const r = emptyText((it) => { it[2].sources[0].text_verbatim = "  \n "; });
  assert.ok(all(r).includes("EMPTY_TEXT_WITH_FILES"));
  assert.equal(r.items[2].sources[0].text_verbatim, "  \n ", "the original text is preserved untouched");
});

test("M3 empty text WITHOUT attachments is quarantined", () => {
  for (const mut of [
    (it) => { it[3].sources[0].text_verbatim = ""; },
    (it) => { it[3].sources[0].text_verbatim = "   "; },
    (it) => { it[3].sources[0].text_verbatim = ""; it[3].sources[0].files_status = "unavailable"; },
  ]) {
    const r = emptyText(mut);
    assert.deepEqual(r.quarantined.map((q) => q.ref), ["2027-01-004"]);
    assert.ok(codes(r.quarantined[0].issues).includes("EMPTY_VERBATIM"));
    assert.equal(r.items.length, 3);
  }
});

test("M3 empty text with no attachment is allowed only if text_verbatim is declared unavailable", () => {
  const r = emptyText((it) => { it[3].sources[0].text_verbatim = ""; it[3].unavailable = ["author_user_id", "text_verbatim"]; });
  assert.equal(r.quarantined.length, 0);
  assert.ok(!all(r).includes("EMPTY_VERBATIM"));
});

test("M3 attachments with an empty file_id do not count as valid attachments", () => {
  const r = emptyText((it) => { it[2].sources[0].text_verbatim = ""; it[2].sources[0].files = [{ file_id: "", name: null, mimetype: null, size: null }]; });
  assert.deepEqual(r.quarantined.map((q) => q.ref), ["2027-01-003"]);
});

// ───────────────────────── M4: permalinks in merged items ─────────────────────────

const base = (t) => expectedPermalink(CHANNEL, t);
const inThread = (t, parent) => expectedReplyPermalink(CHANNEL, t, parent);
/** A merged item: source A is a thread parent, source B is a reply inside a DIFFERENT thread. */
const mergedItem = () => {
  const it = fresh()[1];
  const A = slackSource(20, { thread_ts: null });
  const B = slackSource(21, { thread_ts: ts(130) });                    // thread parent ts(130) is NOT source A's thread
  A.permalink = base(A.message_ts); B.permalink = inThread(B.message_ts, ts(130));
  it.sources = [A, B]; it.thread_replies = []; it.thread_replies_status = "none";
  return it;
};
const reply = (n, permalink, extra = {}) => ({ message_ts: ts(n), author_user_id: "UPARSER92", permalink, text_verbatim: `FIXTURE: reply ${n}`, ...extra });
const merged = (mutate) => { const items = fresh(); items[1] = mergedItem(); mutate?.(items[1]); const r = parseDigestThread(mk(items)); return { r, it: r.items.find((i) => i.ref === "2027-01-002"), all: all(r) }; };

test("M4 a merged item with sources in different threads keeps every well-formed source permalink as reported", () => {
  const { r, it } = merged();
  assert.equal(r.status, "complete", JSON.stringify(r.issues));
  assert.equal(it.sources[0].permalink, base(ts(120)));
  assert.equal(it.sources[1].permalink, inThread(ts(121), ts(130)));
  assert.deepEqual(it.sources.map((s) => s.permalink_corrected), [false, false]);
});

test("M4 a source permalink in the plain form is also valid for a source that sits in a thread", () => {
  const { it } = merged((m) => { m.sources[1].permalink = base(m.sources[1].message_ts); });
  assert.equal(it.sources[1].permalink, base(ts(121)));
  assert.equal(it.sources[1].permalink_corrected, false);
});

test("M4 a source permalink that names ANOTHER source's thread is rebuilt from its OWN thread", () => {
  const { it, all: a } = merged((m) => { m.sources[1].permalink = inThread(m.sources[1].message_ts, ts(120)); });
  assert.equal(it.sources[1].permalink, inThread(ts(121), ts(130)), "rebuilt with the source's own thread");
  assert.equal(it.sources[1].permalink_corrected, true);
  assert.equal(it.sources[1].permalink_reported, inThread(ts(121), ts(120)));
  assert.ok(a.includes("PERMALINK_CORRECTED"));
});

test("M4 malformed source permalinks are rebuilt (wrong host, wrong ts, wrong channel, junk query)", () => {
  for (const bad of ["https://evil.example/archives/C04RK5MMX18/p1", base(ts(999)), `${WORKSPACE}/archives/C0CN3CL9Y1Z/p${ts(120).replace(".", "")}`, `${base(ts(120))}?x=1`, "", "not a url"]) {
    const { it } = merged((m) => { m.sources[0].permalink = bad || "x"; });
    assert.equal(it.sources[0].permalink, base(ts(120)), String(bad));
    assert.equal(it.sources[0].permalink_corrected, true, String(bad));
  }
});

test("M4 a source whose thread is not its own parent never gets a thread parameter invented for it", () => {
  const { it } = merged((m) => { m.sources[0].permalink = "https://evil.example/x"; });
  assert.equal(it.sources[0].permalink, base(ts(120)), "no thread_ts was added to a non-thread source");
});

test("M4 thread replies from BOTH threads of a merged item keep their valid thread permalinks", () => {
  const { r, it, all: a } = merged((m) => {
    m.thread_replies = [reply(125, inThread(ts(125), ts(120))), reply(135, inThread(ts(135), ts(130)))];
    m.thread_replies_status = "complete";
  });
  assert.equal(r.status, "complete", JSON.stringify(r.issues));
  assert.deepEqual(it.thread_replies.map((x) => x.permalink_corrected), [false, false]);
  assert.equal(it.thread_replies[1].permalink, inThread(ts(135), ts(130)), "the 2nd source's thread is not replaced with the 1st source's");
  assert.ok(!a.includes("PERMALINK_CORRECTED"));
});

test("M4 a thread reply in the plain permalink form is kept", () => {
  const { it } = merged((m) => { m.thread_replies = [reply(125, base(ts(125)))]; m.thread_replies_status = "complete"; });
  assert.equal(it.thread_replies[0].permalink, base(ts(125)));
  assert.equal(it.thread_replies[0].permalink_corrected, false);
});

test("M4 a well-formed thread reply permalink for an unlisted thread is KEPT and warned, never replaced", () => {
  const { it, all: a } = merged((m) => { m.thread_replies = [reply(125, inThread(ts(125), ts(777)))]; m.thread_replies_status = "complete"; });
  assert.equal(it.thread_replies[0].permalink, inThread(ts(125), ts(777)));
  assert.equal(it.thread_replies[0].permalink_corrected, false);
  assert.ok(a.includes("PERMALINK_THREAD_UNLISTED"));
});

test("M4 a malformed reply permalink is rebuilt WITHOUT a thread parameter when the thread is ambiguous", () => {
  const { it, all: a } = merged((m) => { m.thread_replies = [reply(125, "https://evil.example/x")]; m.thread_replies_status = "complete"; });
  assert.equal(it.thread_replies[0].permalink, base(ts(125)), "two source threads: no guess");
  assert.equal(it.thread_replies[0].permalink_corrected, true);
  assert.ok(a.includes("PERMALINK_CORRECTED"));
});

test("M4 a malformed reply permalink is rebuilt WITH the thread when there is exactly one candidate thread", () => {
  const items = fresh();                                                  // item 002: both sources share one thread
  items[1].thread_replies[0].permalink = "https://x.invalid/p1";
  const it = parseDigestThread(mk(items)).items[1];
  assert.equal(it.thread_replies[0].permalink, inThread(ts(150), ts(103)));
  assert.equal(it.thread_replies[0].permalink_corrected, true);
});

test("M4 an explicit thread_ts on the reply is used to rebuild a malformed permalink", () => {
  const { it } = merged((m) => { m.thread_replies = [reply(135, "junk", { thread_ts: ts(130) })]; m.thread_replies_status = "complete"; });
  assert.equal(it.thread_replies[0].permalink, inThread(ts(135), ts(130)));
  assert.equal(it.thread_replies[0].thread_ts, ts(130));
});

test("M4 a reply permalink with the wrong channel in cid is malformed and rebuilt", () => {
  const bad = `${base(ts(125))}?thread_ts=${ts(120)}&cid=C0CN3CL9Y1Z`;
  const { it } = merged((m) => { m.thread_replies = [reply(125, bad)]; m.thread_replies_status = "complete"; });
  assert.equal(it.thread_replies[0].permalink_corrected, true);
});

test("M4 permalinks are a FORMAT check only: every source reports slack_existence_verified = false", () => {
  const r = parseDigestThread(mk(fresh()));
  for (const it of r.items) for (const s of it.sources) if (s.kind === "slack") assert.equal(s.slack_existence_verified, false);
});

test("M4 permalink handling does not depend on Slack's URL escaping (&amp; is undone once)", () => {
  const { r } = merged((m) => { m.thread_replies = [reply(135, inThread(ts(135), ts(130)))]; m.thread_replies_status = "complete"; });
  const t = mk([...fresh().slice(0, 1), (() => { const i = mergedItem(); i.thread_replies = [reply(135, inThread(ts(135), ts(130)))]; i.thread_replies_status = "complete"; return i; })(), ...fresh().slice(2)]);
  t[2] = { ...t[2], text: t[2].text.replaceAll("&", "&amp;") };
  assert.equal(parseDigestThread(t).items[1].thread_replies[0].permalink_corrected, false);
  assert.equal(r.status, "complete");
});

// ───────────────────────── L1: Claude footer ─────────────────────────

test("L1 the connector footer on every message produces no warnings at all", () => {
  const r = parseDigestThread(mapMsgs(mk(fresh()), (m) => ({ ...m, text: m.text + FOOT })));
  assert.equal(r.status, "complete", JSON.stringify(r.issues));
  assert.deepEqual(r.issues, []);
});

test("L1 footer variants are ignored on the root", () => {
  for (const foot of ["\n*Sent using* <@U0AGW9Y6K53|Claude>", "\n> *Sent using* <@U0AGW9Y6K53|Claude>", "\nSent using Claude", "\n\n*Sent using* <@U0AGW9Y6K53>\n"]) {
    const t = mk(fresh()); t[0] = { ...t[0], text: t[0].text + foot };
    assert.ok(!all(parseDigestThread(t)).includes("ROOT_TRAILING_CONTENT"), JSON.stringify(foot));
  }
});

test("L1 genuine trailing text after the header END still warns (the footer rule is narrow)", () => {
  for (const extra of ["\nplease ignore", "\nSent using something else entirely", "\n*Sent using* a banana"]) {
    const t = mk(fresh()); t[0] = { ...t[0], text: t[0].text + extra };
    assert.ok(all(parseDigestThread(t)).includes("ROOT_TRAILING_CONTENT"), JSON.stringify(extra));
  }
});

test("L1 a footer between END and extra text still reports the extra text", () => {
  const t = mk(fresh()); t[0] = { ...t[0], text: t[0].text + FOOT + "\nsurprise" };
  assert.ok(all(parseDigestThread(t)).includes("ROOT_TRAILING_CONTENT"));
});

// ───────────────────────── identity: trusted poster, bots, apps, subtypes ─────────────────────────

test("identity: the default trusted poster is exactly U0ARV4NN000 and nobody else", () => {
  assert.equal(parseDigestThread(mk(fresh())).status, "complete");
  for (const user of ["U0B2DH0MZ2A", "U0C3CJ4NT52", "U0CSTT05THP", "U0AGW9Y6K53", "U0ARV4NN001", "u0arv4nn000", " U0ARV4NN000", ""]) {
    rejected(parseDigestThread(mk(fresh(), { poster: user })), "UNTRUSTED_POSTER");
  }
});

test("identity: a missing user, a bot_id or a bot_message subtype on the root is rejected", () => {
  const t1 = mk(fresh()); t1[0] = { ...t1[0], user: undefined }; rejected(parseDigestThread(t1), "UNTRUSTED_POSTER");
  const t2 = mk(fresh()); t2[0] = { ...t2[0], bot_id: "B0CSRQYSLCA" }; rejected(parseDigestThread(t2), "BOT_POSTER");
  const t3 = mk(fresh()); t3[0] = { ...t3[0], subtype: "bot_message" }; rejected(parseDigestThread(t3), "BOT_POSTER");
});

test("identity: the trusted user's ID with a bot_id is still rejected (the bot's own ID is never enough)", () => {
  const t = mk(fresh()); t[0] = { ...t[0], user: "U0ARV4NN000", bot_id: "B0AGXLJPX54" };
  rejected(parseDigestThread(t), "BOT_POSTER");
});

test("identity: any other Slack subtype on the root is rejected (UNEXPECTED_SUBTYPE)", () => {
  for (const subtype of ["file_share", "me_message", "thread_broadcast", "channel_join", "slackbot_response", "message_changed"]) {
    const t = mk(fresh()); t[0] = { ...t[0], subtype };
    rejected(parseDigestThread(t), "UNEXPECTED_SUBTYPE");
  }
});

test("identity: replies from bots, other users, other subtypes or without a user are ignored and cannot satisfy counts", () => {
  const good = mk(fresh());
  for (const over of [{ bot_id: "B1" }, { subtype: "bot_message" }, { subtype: "file_share" }, { user: "U0B2DH0MZ2A" }, { user: null }]) {
    const t = mapMsgs(good, (m, i) => (i === 2 ? { ...m, ...over } : m));
    const r = parseDigestThread(t);
    assert.ok(all(r).includes("REPLY_IGNORED_UNTRUSTED"), JSON.stringify(over));
    assert.equal(r.status, "invalid", JSON.stringify(over));                     // one genuine reply is now missing
    assert.equal(r.items.length, 0);
  }
});

test("identity: a thread_broadcast reply from the trusted user is accepted", () => {
  const t = mapMsgs(mk(fresh()), (m, i) => (i === 2 ? { ...m, subtype: "thread_broadcast" } : m));
  assert.equal(parseDigestThread(t).status, "complete");
});

test("identity: trustedPosterIds is an explicit allow-list; an empty list trusts nobody", () => {
  rejected(parseDigestThread(mk(fresh()), { trustedPosterIds: [] }), "UNTRUSTED_POSTER");
  assert.equal(parseDigestThread(mk(fresh(), { poster: "U0B2DH0MZ2A" }), { trustedPosterIds: ["U0B2DH0MZ2A"] }).status, "complete");
});

test("identity: replies must come from the same trusted account as the root", () => {
  const t = mapMsgs(mk(fresh(), { poster: "U0B2DH0MZ2A" }), (m, i) => (i === 1 ? { ...m, user: "U0C3CJ4NT52" } : m));
  const r = parseDigestThread(t, { trustedPosterIds: ["U0B2DH0MZ2A"] });
  assert.ok(all(r).includes("REPLY_IGNORED_UNTRUSTED"));
  assert.equal(r.status, "invalid");
});

test("identity: a lookalike display name inside the JSON does not make a source trusted or untrusted (IDs only)", () => {
  const items = fresh(); items[0].sources[1].author_display_name = "Nidhi J"; items[0].sources[1].author_user_id = "UPARSER55";
  const r = parseDigestThread(mk(items));
  assert.equal(r.status, "complete");
  assert.equal(r.items[0].sources[1].author_user_id, "UPARSER55");
});

// ───────────────────────── duplicates: messages, sources, refs ─────────────────────────

test("duplicates: the same Slack message supplied twice (pagination overlap) is ignored with a warning", () => {
  const t = mk(fresh()); t.splice(3, 0, { ...t[2] });
  const r = parseDigestThread(t);
  assert.equal(r.status, "complete", JSON.stringify(r.issues));
  assert.ok(all(r).includes("MESSAGE_DUPLICATE_IGNORED"));
  assert.equal(r.items.length, 4);
});

test("duplicates: the root supplied again among the replies is ignored", () => {
  const t = mk(fresh()); t.push({ ...t[0] });
  const r = parseDigestThread(t);
  assert.equal(r.status, "complete");
  assert.ok(all(r).includes("MESSAGE_DUPLICATE_IGNORED"));
});

test("duplicates: two DIFFERENT messages sharing a timestamp reject the whole digest", () => {
  const t = mk(fresh()); t.splice(3, 0, { ...t[2], text: t[2].text.replace("FIXTURE: an example", "FIXTURE: tampered") });
  const r = parseDigestThread(t);
  rejected(r, "MESSAGE_CONFLICT");
});

test("duplicates: the same source message in two items quarantines the later item only", () => {
  const items = fresh(); items[3].sources = [structuredClone(items[2].sources[0])];
  const r = parseDigestThread(mk(items));
  assert.deepEqual(r.quarantined.map((q) => q.ref), ["2027-01-004"]);
  assert.deepEqual(r.items.map((i) => i.ref), ["2027-01-001", "2027-01-002", "2027-01-003"]);
});

test("duplicates: press URLs are compared ignoring case, a trailing slash and a #fragment", () => {
  for (const url of ["https://FIXTURE.example.invalid/press/1", "https://fixture.example.invalid/press/1/", "https://fixture.example.invalid/press/1#top"]) {
    const items = fresh(); items[1].sources.push(pressSource(1, { url }));
    assert.deepEqual(parseDigestThread(mk(items)).quarantined.map((q) => q.ref), ["2027-01-002"], url);
  }
});

test("duplicates: a source repeated inside ONE reply is a duplicate-in-item error", () => {
  const items = fresh(); items[3].sources = [items[3].sources[0], structuredClone(items[3].sources[0])];
  const r = parseDigestThread(mk(items));
  assert.ok(codes(r.quarantined[0].issues).includes("DUPLICATE_SOURCE_IN_ITEM"));
});

test("duplicates: a message used as a source in one item and a thread reply in another is allowed (documented)", () => {
  const items = fresh(); items[3].sources[0].message_ts = items[1].thread_replies[0].message_ts; items[3].sources[0].permalink = expectedPermalink(CHANNEL, items[3].sources[0].message_ts);
  assert.equal(parseDigestThread(mk(items)).quarantined.length, 0);
});

// ───────────────────────── test-data rejection ─────────────────────────

test("test data: every explicit marker and fixture identifier independently rejects an otherwise valid digest", () => {
  const mutations = {
    "header test:true": { headerOver: { test: true } },
    "digest id FIXTURE-": { digestId: "FIXTURE-MBD-2027-01-20261220" },
    "digest id TEST-": { digestId: "TEST-MBD-2027-01-20261220" },
  };
  for (const [name, o] of Object.entries(mutations)) {
    const digestId = o.digestId ?? ID;
    assert.equal(parseDigestThread(buildThread({ marked: false, digestId, items: sampleItems(digestId, { marked: false }), ...(o.headerOver ? { headerOver: o.headerOver } : {}) })).status, "rejected_test", name);
  }
  const itemMutations = {
    "item test:true": (it) => { it[1].test = true; },
    "flag test_data": (it) => { it[2].flags.push("test_data"); },
    "source author FIXTURE": (it) => { it[0].sources[1].author_user_id = "UFIXTURE77"; },
    "file id FIXTURE": (it) => { it[2].sources[0].files[0].file_id = "FFIXTURE9"; },
    "thread reply author FIXTURE": (it) => { it[1].thread_replies[0].author_user_id = "UFIXTURE88"; },
  };
  // Each marker is tested IN ISOLATION: start from a neutral digest (no fixture ids anywhere), prove it is accepted, then add one marker.
  const neutral = () => JSON.parse(JSON.stringify(fresh()).replace(/UFIXTURE(\d\d)/g, "UPARSER$1").replace(/FFIXTURE(\d+)/g, "FPARSER$1"));
  assert.equal(parseDigestThread(buildThread({ marked: false, items: neutral(), keepFixtureIds: true })).status, "complete", "control: the neutral baseline is accepted");
  for (const [name, mut] of Object.entries(itemMutations)) {
    const items = neutral(); mut(items);
    assert.equal(parseDigestThread(buildThread({ marked: false, items, keepFixtureIds: true })).status, "rejected_test", name);
  }
});

test("test data: a rejected test digest returns no items, no quarantine, and a rejected_test status", () => {
  const r = parseDigestThread(buildThread({ marked: true }));
  assert.equal(r.status, "rejected_test");
  assert.equal(r.isTest, true);
  assert.deepEqual([r.items.length, r.quarantined.length, r.ingestable], [0, 0, false]);
});

test("test data: allowTestData parses the digest but it is never ingestable, even if everything else is perfect", () => {
  const r = parseDigestThread(buildThread({ marked: true }), { allowTestData: true });
  assert.equal(r.status, "test");
  assert.equal(r.ingestable, false);
  assert.equal(r.items.length, 4);
});

test("test data: a test marker does not bypass digest-level checks (untrusted poster is still rejected first)", () => {
  rejected(parseDigestThread(buildThread({ marked: true, poster: "U0B2DH0MZ2A" }), { allowTestData: true }), "UNTRUSTED_POSTER");
});

test("test data: ordinary words like test or fixture in real text or names are NOT treated as markers (no false positives)", () => {
  const items = fresh();
  items[0].sources[1].text_verbatim = "We ran a TEST and added a FIXTURE to the lab. test_data is only a flag name.";
  items[0].sources[1].author_display_name = "Fixture Tester";
  items[0].summary_ai = "A test of the fixture programme.";
  const r = parseDigestThread(mk(items));
  assert.equal(r.status, "complete", JSON.stringify(r.issues));
  assert.equal(r.ingestable, true);
});

test("test data: timestamps never decide anything (old and recent timestamps behave identically)", () => {
  const items = fresh();
  items[0].sources[1].message_ts = "1796106695.018429"; items[0].sources[1].permalink = expectedPermalink(CHANNEL, "1796106695.018429");
  const r = parseDigestThread(mk(items));
  assert.equal(r.status, "complete");
  assert.equal(r.items[0].sources[1].posted_at.startsWith("2026-12-01"), true);
});

// ───────────────────────── unknown fields, flags, missing metadata ─────────────────────────

test("unknown item, source and flag values are warnings, never failures", () => {
  const items = fresh();
  items[0].mystery = 1; items[0].sources[1].extra_note = "x"; items[0].sources[0].extra_note = "y"; items[0].flags.push("brand_new_flag");
  const r = parseDigestThread(mk(items));
  assert.equal(r.status, "complete");
  assert.equal(r.quarantined.length, 0);
  for (const c of ["ITEM_UNKNOWN_FIELD", "SOURCE_UNKNOWN_FIELD", "UNKNOWN_FLAG"]) assert.ok(all(r).includes(c), c);
});

test("missing source metadata quarantines only that item; digest-level checks still pass", () => {
  const items = fresh(); delete items[2].sources[0].message_ts;
  const r = parseDigestThread(mk(items));
  assert.equal(r.status, "complete");
  assert.deepEqual(r.quarantined.map((q) => q.ref), ["2027-01-003"]);
  assert.equal(r.items.length, 3);
});

test("a digest-level failure always wins over item quality: perfect items are not returned", () => {
  const r = parseDigestThread(setEnd(mk(fresh()), `${END} ${ID} 9`));
  assert.equal(r.items.length, 0);
  assert.equal(r.counts.accepted, 0);
});
