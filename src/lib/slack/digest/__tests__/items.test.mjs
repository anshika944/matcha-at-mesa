import test from "node:test";
import assert from "node:assert/strict";
import { parseDigestThread } from "../parse-digest.ts";
import { buildThread, sampleItems, slackSource, pressSource, ts, MARKER } from "../__fixtures__/digest-fixtures.mjs";

const ID = "MBD-2027-01-20261220";
const fresh = () => sampleItems(ID, { marked: false });
const parse = (items, o = {}) => parseDigestThread(buildThread({ marked: false, items, ...o }));
const codes = (list) => list.map((i) => i.code);
const quarantinedRefs = (r) => r.quarantined.map((q) => q.ref);

/** One bad item must be quarantined while the other three survive and the digest stays complete. */
function expectOneQuarantined(r, ref, code) {
  assert.equal(r.status, "complete", JSON.stringify(r.issues));
  assert.equal(r.ingestable, true);
  assert.equal(r.items.length, 3, "the three valid items are retained");
  assert.deepEqual(quarantinedRefs(r), [ref]);
  assert.ok(codes(r.quarantined[0].issues).includes(code), `expected ${code}, got ${codes(r.quarantined[0].issues)}`);
  assert.equal(r.counts.accepted, 3);
  assert.equal(r.counts.quarantined, 1);
}

test("malformed JSON in one item: quarantined, others kept, count still satisfied", () => {
  const items = fresh();
  const list = [items[0], `${MARKER} BEGIN_ITEM\n{ "ref": "2027-01-002", oops\n${MARKER} END_ITEM`, items[2], items[3]];
  const r = parse(list);
  assert.equal(r.status, "complete");
  assert.equal(r.items.length, 3);
  assert.equal(r.quarantined.length, 1);
  assert.equal(r.quarantined[0].ref, null);
  assert.ok(codes(r.quarantined[0].issues).includes("ITEM_JSON_MALFORMED"));
});

test("unterminated item block is quarantined", () => {
  const items = fresh();
  const r = parse([items[0], `${MARKER} BEGIN_ITEM\n${JSON.stringify(items[1])}`, items[2], items[3]]);
  assert.equal(r.status, "complete");
  assert.equal(r.items.length, 3);
  assert.ok(codes(r.quarantined[0].issues).includes("ITEM_BLOCK_UNTERMINATED"));
});

for (const field of ["summary_ai", "section", "sources", "thread_replies", "flags", "unavailable", "related_refs", "thread_replies_status"]) {
  test(`missing required item field "${field}" quarantines that item`, () => {
    const items = fresh();
    delete items[1][field];
    expectOneQuarantined(parse(items), "2027-01-002", "FIELD_MISSING");
  });
}

for (const field of ["channel_id", "message_ts", "thread_ts", "author_user_id", "author_display_name", "permalink", "permalink_method", "text_verbatim", "text_part", "text_parts", "files", "files_status"]) {
  test(`missing required source field "${field}" quarantines that item`, () => {
    const items = fresh();
    delete items[2].sources[0][field];
    expectOneQuarantined(parse(items), "2027-01-003", "FIELD_MISSING");
  });
}

test("unknown section is quarantined", () => {
  const items = fresh(); items[0].section = "sports";
  expectOneQuarantined(parse(items), "2027-01-001", "FIELD_INVALID");
});

test("bad message_ts / author id shapes are quarantined", () => {
  const a = fresh(); a[2].sources[0].message_ts = "12345";
  expectOneQuarantined(parse(a), "2027-01-003", "FIELD_INVALID");
  const b = fresh(); b[2].sources[0].author_user_id = "not an id";
  expectOneQuarantined(parse(b), "2027-01-003", "FIELD_INVALID");
});

test("a source from another channel is quarantined (only #general_mesa_squad is allowed)", () => {
  const items = fresh(); items[2].sources[0].channel_id = "C0CN3CL9Y1Z";
  expectOneQuarantined(parse(items), "2027-01-003", "SOURCE_CHANNEL_MISMATCH");
});

test("item that names a different digest is quarantined", () => {
  const items = fresh(); items[3].digest_id = "MBD-2027-01-20261219";
  expectOneQuarantined(parse(items), "2027-01-004", "ITEM_DIGEST_MISMATCH");
});

test("ref shape and edition are checked", () => {
  const a = fresh(); a[0].ref = "ONE";
  const ra = parse(a);
  assert.equal(ra.status, "complete");
  assert.equal(ra.quarantined.length, 1);
  assert.ok(codes(ra.quarantined[0].issues).includes("REF_INVALID"));
  const b = fresh(); b[0].ref = "2027-02-001";
  expectOneQuarantined(parse(b), "2027-02-001", "REF_EDITION_MISMATCH");
});

test("press source must be https with publisher and headline", () => {
  const a = fresh(); a[0].sources[0] = pressSource(1, { url: "http://insecure.example.invalid/x" });
  expectOneQuarantined(parse(a), "2027-01-001", "FIELD_INVALID");
  const b = fresh(); b[0].sources[0] = pressSource(1, { publisher: "" });
  expectOneQuarantined(parse(b), "2027-01-001", "FIELD_INVALID");
});

test("empty verbatim text with NO attachment must be declared unavailable, otherwise the item is quarantined", () => {
  const items = fresh(); items[3].sources[0].text_verbatim = "";          // mentor item: no files
  expectOneQuarantined(parse(items), "2027-01-004", "EMPTY_VERBATIM");
  const ok = fresh(); ok[3].sources[0].text_verbatim = ""; ok[3].unavailable = ["author_user_id", "text_verbatim"];
  assert.equal(parse(ok).quarantined.length, 0);
});

test("duplicate source message across two items: the LATER item is quarantined, the earlier kept", () => {
  const items = fresh();
  items[3].sources = [structuredClone(items[2].sources[0])];             // mentor item re-uses the student's source message
  const r = parse(items);
  assert.equal(r.status, "complete");
  assert.deepEqual(r.items.map((i) => i.ref), ["2027-01-001", "2027-01-002", "2027-01-003"]);
  assert.deepEqual(quarantinedRefs(r), ["2027-01-004"]);
  assert.ok(codes(r.quarantined[0].issues).includes("DUPLICATE_SOURCE"));
  assert.match(r.quarantined[0].issues[0].message, /2027-01-003/);
});

test("duplicate press URL across items is also a duplicate source", () => {
  const items = fresh();
  items[1].sources.push(pressSource(1));                                 // same URL as item 001
  const r = parse(items);
  assert.deepEqual(quarantinedRefs(r), ["2027-01-002"]);
  assert.ok(codes(r.quarantined[0].issues).includes("DUPLICATE_SOURCE"));
});

test("the same source twice inside one item is quarantined", () => {
  const items = fresh();
  items[2].sources = [items[2].sources[0], structuredClone(items[2].sources[0])];
  expectOneQuarantined(parse(items), "2027-01-003", "DUPLICATE_SOURCE_IN_ITEM");
});

test("two replies with the same ref (both first parts) are quarantined as DUPLICATE_REF", () => {
  const items = fresh();
  const twin = structuredClone(items[2]); twin.sources = [slackSource(60)];
  const r = parse([items[0], items[1], items[2], twin], { headerItemCount: 3, endCount: 4 });
  assert.equal(r.status, "complete");
  assert.deepEqual(quarantinedRefs(r), ["2027-01-003"]);
  assert.ok(codes(r.quarantined[0].issues).includes("DUPLICATE_REF"));
  assert.equal(r.items.length, 2);
});

test("a split item with a missing part is quarantined (and others kept)", () => {
  const items = fresh();
  const a = structuredClone(items[2]); a.sources[0].text_parts = 3; a.sources[0].text_verbatim = "one";
  const c = structuredClone(items[2]); c.sources[0].text_part = 3; c.sources[0].text_parts = 3; c.sources[0].text_verbatim = "three";
  const r = parse([items[0], items[1], a, c, items[3]], { headerItemCount: 4, endCount: 4 });
  assert.equal(r.status, "complete");
  assert.deepEqual(quarantinedRefs(r), ["2027-01-003"]);
  assert.ok(codes(r.quarantined[0].issues).includes("ITEM_PARTS_INCOMPLETE"));
});

test("split item whose parts disagree on text_parts, or repeat a part, is quarantined", () => {
  const items = fresh();
  const a = structuredClone(items[2]); a.sources[0].text_parts = 2;
  const b = structuredClone(items[2]); b.sources[0].text_part = 2; b.sources[0].text_parts = 3;
  const r = parse([items[0], items[1], a, b, items[3]], { headerItemCount: 4, endCount: 4 });
  assert.deepEqual(quarantinedRefs(r), ["2027-01-003"]);
  assert.ok(codes(r.quarantined[0].issues).includes("ITEM_PARTS_INVALID"));
});

test("a continuation that names a message not in the first part is quarantined", () => {
  const items = fresh();
  const a = structuredClone(items[2]); a.sources[0].text_parts = 2;
  const b = structuredClone(items[2]); b.sources = [slackSource(61, { text_part: 2, text_parts: 2 })];
  const r = parse([items[0], items[1], a, b, items[3]], { headerItemCount: 4, endCount: 4 });
  assert.deepEqual(quarantinedRefs(r), ["2027-01-003"]);
});

test("unknown fields and unknown flags are warnings, not failures", () => {
  const items = fresh(); items[0].mystery = 1; items[0].flags.push("brand_new_flag");
  const r = parse(items);
  assert.equal(r.status, "complete");
  assert.equal(r.quarantined.length, 0);
  assert.ok(codes(r.issues).includes("ITEM_UNKNOWN_FIELD"));
  assert.ok(codes(r.issues).includes("UNKNOWN_FLAG"));
});

test("related_refs that point nowhere are a warning", () => {
  const items = fresh(); items[0].related_refs = ["2027-01-099"];
  const r = parse(items);
  assert.equal(r.status, "complete");
  assert.ok(codes(r.issues).includes("RELATED_REF_UNKNOWN"));
});

test("a wrong reported thread-reply permalink is replaced and flagged", () => {
  const items = fresh(); items[1].thread_replies[0].permalink = "https://x.invalid/p1";
  const r = parse(items);
  assert.equal(r.items[1].thread_replies[0].permalink_corrected, true);
  assert.match(r.items[1].thread_replies[0].permalink, /thread_ts=.*&cid=C04RK5MMX18$/);
});

test("null author without declaring it unavailable is only a warning", () => {
  const items = fresh(); items[3].unavailable = [];
  const r = parse(items);
  assert.equal(r.status, "complete");
  assert.ok(codes(r.issues).includes("UNAVAILABLE_NOT_LISTED"));
});

test("every bad item at once: all quarantined, digest still complete, zero items accepted", () => {
  const items = fresh().map((it) => { delete it.summary_ai; return it; });
  const r = parse(items);
  assert.equal(r.status, "complete");
  assert.equal(r.items.length, 0);
  assert.equal(r.quarantined.length, 4);
  assert.equal(ts(0).length, 17);
});
