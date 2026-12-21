import test from "node:test";
import assert from "node:assert/strict";
import { parseDigestThread } from "../parse-digest.ts";
import { buildThread, sampleItems, itemText, endText, ts, MARKER, TRUSTED, CHANNEL } from "../__fixtures__/digest-fixtures.mjs";

const ID = "MBD-2027-01-20261220";
const mk = (o = {}) => buildThread({ marked: false, ...o });
const codes = (r) => r.issues.map((i) => i.code);
const expectRejected = (r, code, status = "invalid") => {
  assert.equal(r.status, status, `${r.status}: ${JSON.stringify(r.issues)}`);
  assert.equal(r.ingestable, false);
  assert.equal(r.items.length, 0, "a digest-level failure must return NO items");
  assert.ok(codes(r).includes(code), `expected ${code}, got ${codes(r)}`);
};

// ── root ──
test("empty thread", () => expectRejected(parseDigestThread([]), "ROOT_MISSING"));

test("root that is a thread reply is rejected", () => {
  const t = mk(); t[0] = { ...t[0], thread_ts: ts(-5) };
  expectRejected(parseDigestThread(t), "ROOT_IS_REPLY");
});

test("wrong or missing marker line", () => {
  const t = mk(); t[0] = { ...t[0], text: t[0].text.replace(MARKER, "HELLO") };
  expectRejected(parseDigestThread(t), "ROOT_MARKER_INVALID");
  const t2 = mk(); t2[0] = { ...t2[0], text: `intro\n${t2[0].text}` };
  expectRejected(parseDigestThread(t2), "ROOT_MARKER_INVALID");
});

test("missing BEGIN / END lines in the root", () => {
  const t = mk(); t[0] = { ...t[0], text: t[0].text.replace("\nBEGIN", "") };
  expectRejected(parseDigestThread(t), "ROOT_FORMAT_INVALID");
  const t2 = mk(); t2[0] = { ...t2[0], text: t2[0].text.replace(/\nEND$/, "") };
  expectRejected(parseDigestThread(t2), "ROOT_FORMAT_INVALID");
});

test("untrusted poster and bot poster are rejected (root)", () => {
  expectRejected(parseDigestThread(mk({ poster: "U0B2DH0MZ2A" })), "UNTRUSTED_POSTER");
  const t = mk(); t[0] = { ...t[0], bot_id: "B0CSRQYSLCA" };
  expectRejected(parseDigestThread(t), "BOT_POSTER");
  const t2 = mk(); t2[0] = { ...t2[0], subtype: "bot_message" };
  expectRejected(parseDigestThread(t2), "BOT_POSTER");
  const t3 = mk(); t3[0] = { ...t3[0], user: null };
  expectRejected(parseDigestThread(t3), "UNTRUSTED_POSTER");
});

// ── header ──
test("malformed header JSON", () => {
  const t = mk(); t[0] = { ...t[0], text: `${MARKER}\nBEGIN\n{not json\nEND` };
  expectRejected(parseDigestThread(t), "HEADER_JSON_MALFORMED");
});

test("header missing fields / wrong types", () => {
  const t = mk({ headerOver: { item_count: undefined } });
  expectRejected(parseDigestThread(t), "HEADER_FIELD_MISSING");
  const t2 = mk({ headerOver: { generated_by: "someone" } });
  expectRejected(parseDigestThread(t2), "HEADER_FIELD_INVALID");
  const t3 = mk({ headerOver: { schema: "WRONG" } });
  expectRejected(parseDigestThread(t3), "HEADER_FIELD_INVALID");
});

test("digest_id shape, edition consistency, number, release date, scan channel", () => {
  const items = sampleItems("BAD-ID", { marked: false });
  expectRejected(parseDigestThread(buildThread({ marked: false, digestId: "BAD-ID", items })), "DIGEST_ID_INVALID");
  expectRejected(parseDigestThread(mk({ headerOver: { edition: { id: "2027-02", number: 3, release_date: "2027-02-05" } } })), "EDITION_ID_MISMATCH");
  expectRejected(parseDigestThread(mk({ headerOver: { edition: { id: "2027-01", number: 1, release_date: "2027-01-05" } } })), "EDITION_NUMBER_MISMATCH");
  expectRejected(parseDigestThread(mk({ headerOver: { edition: { id: "2027-01", number: 2, release_date: "2027-01-06" } } })), "RELEASE_DATE_MISMATCH");
  expectRejected(parseDigestThread(mk({ headerOver: { scan: { channel_id: "C0CN3CL9Y1Z", from: "2026-11-20", to: "2026-12-20" } } })), "SCAN_CHANNEL_MISMATCH");
  expectRejected(parseDigestThread(mk({ headerOver: { scan: { channel_id: CHANNEL, from: "2026-12-20", to: "2026-11-20" } } })), "SCAN_RANGE_INVALID");
});

test("impossible run date in the digest_id", () => {
  const id = "MBD-2027-01-20261399";
  expectRejected(parseDigestThread(buildThread({ marked: false, digestId: id, items: sampleItems(id, { marked: false }) })), "DIGEST_ID_DATE_INVALID");
});

test("run date that would normally prepare another edition is only a warning", () => {
  const id = "MBD-2027-01-20261101";           // run on 1 Nov would prepare 2026-11, not 2027-01
  const r = parseDigestThread(buildThread({ marked: false, digestId: id, items: sampleItems(id, { marked: false }) }));
  assert.equal(r.status, "complete");
  assert.ok(codes(r).includes("RUN_DATE_EDITION_MISMATCH"));
});

// ── END marker and counts (incomplete / incorrect) ──
test("missing END reply: incomplete, nothing ingestable, no items returned", () => {
  const r = parseDigestThread(mk({ omitEnd: true }));
  expectRejected(r, "END_MISSING", "incomplete");
});

test("a digest with fewer item replies than promised and no END is incomplete", () => {
  const t = mk({ omitEnd: true }); t.splice(3, 2);
  expectRejected(parseDigestThread(t), "END_MISSING", "incomplete");
});

test("END with the wrong digest id", () => expectRejected(parseDigestThread(mk({ endDigestId: "MBD-2027-01-20261221" })), "END_DIGEST_MISMATCH"));

test("END with a wrong item count (matches neither header nor reply count)", () => expectRejected(parseDigestThread(mk({ endCount: 9 })), "END_COUNT_MISMATCH"));

test("END malformed and duplicated", () => {
  const t = mk(); t[t.length - 1] = { ...t[t.length - 1], text: `${MARKER}_END ${ID}` };
  expectRejected(parseDigestThread(t), "END_MALFORMED");
  const t2 = mk(); t2.push({ ...t2[t2.length - 1], ts: ts(60) });
  expectRejected(parseDigestThread(t2), "END_DUPLICATE");
});

test("header item_count larger than the items found (END agrees with the header)", () => {
  const t = mk({ headerItemCount: 5, endCount: 5 });
  expectRejected(parseDigestThread(t), "ITEM_COUNT_MISMATCH");
});

test("header item_count smaller than the items found", () => {
  const t = mk({ headerItemCount: 3, endCount: 3 });
  expectRejected(parseDigestThread(t), "ITEM_COUNT_MISMATCH");
});

test("a digest with zero items but a valid END is complete with no items", () => {
  const r = parseDigestThread(mk({ items: [] }));
  assert.equal(r.status, "complete");
  assert.equal(r.items.length, 0);
});

// ── replies from other accounts ──
test("forged replies from another user or a bot are ignored and cannot satisfy the count", () => {
  const t = mk();
  t.splice(2, 1);                                            // drop one genuine item reply
  t.push({ ts: ts(40), thread_ts: ts(0), user: "U0B2DH0MZ2A", text: itemText(sampleItems(ID, { marked: false })[1]) });
  t.push({ ts: ts(41), thread_ts: ts(0), user: TRUSTED, bot_id: "B0CSRQYSLCA", text: itemText(sampleItems(ID, { marked: false })[1]) });
  const r = parseDigestThread(t);
  assert.ok(codes(r).filter((c) => c === "REPLY_IGNORED_UNTRUSTED").length === 2);
  assert.equal(r.status, "invalid");                         // header promises 4, only 3 genuine
  assert.ok(codes(r).includes("ITEM_COUNT_MISMATCH") || codes(r).includes("END_COUNT_MISMATCH"));
});

test("replies outside the thread and unrecognised trusted replies are ignored with warnings", () => {
  const t = mk();
  t.push({ ts: ts(70), thread_ts: ts(999), user: TRUSTED, text: "something else" });
  t.push({ ts: ts(71), thread_ts: ts(0), user: TRUSTED, text: "thanks everyone" });
  const r = parseDigestThread(t);
  assert.equal(r.status, "complete");
  assert.ok(codes(r).includes("REPLY_NOT_IN_THREAD"));
  assert.ok(codes(r).includes("REPLY_UNRECOGNISED"));
});

test("reply order does not matter", () => {
  const t = mk(); const [root, ...rest] = t;
  assert.equal(parseDigestThread([root, ...rest.reverse()]).status, "complete");
});

test("an item reply after END is a warning, not a failure", () => {
  const t = mk();
  const first = t.splice(1, 1)[0];                           // move one item after END
  t.push({ ...first, ts: ts(80) });
  const r = parseDigestThread(t);
  assert.equal(r.status, "complete");
  assert.ok(codes(r).includes("END_NOT_LAST"));
});

test("a digest-level failure beats item quality: valid items are not returned when END is wrong", () => {
  const r = parseDigestThread(mk({ endCount: 9 }));
  assert.equal(r.items.length, 0);
  assert.equal(r.counts.accepted, 0);
});

test("options: another trusted poster list works", () => {
  const r = parseDigestThread(mk({ poster: "U0B2DH0MZ2A" }), { trustedPosterIds: ["U0B2DH0MZ2A"] });
  assert.equal(r.status, "complete");
});

test("END text builder matches the documented format", () => assert.equal(endText(ID, 4), `${MARKER}_END ${ID} items=4`));
