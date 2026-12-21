import test from "node:test";
import assert from "node:assert/strict";
import { parseDigestThread, isDigestRoot, normaliseSlackText, expectedPermalink, SECTION_KEY } from "../parse-digest.ts";
import { buildThread, sampleItems, itemText, slackify, ts, CHANNEL, MARKER } from "../__fixtures__/digest-fixtures.mjs";

const codes = (r) => r.issues.map((i) => i.code);

test("production path: an UNMARKED in-memory digest is complete and ingestable", () => {
  const r = parseDigestThread(buildThread({ marked: false }));
  assert.equal(r.status, "complete");
  assert.equal(r.ingestable, true);
  assert.equal(r.isTest, false);
  assert.equal(r.items.length, 4);
  assert.equal(r.quarantined.length, 0);
  assert.deepEqual(r.counts, { expectedItems: 4, itemReplies: 4, distinctItems: 4, accepted: 4, quarantined: 0 });
});

test("all four sections are parsed and mapped to the site section keys", () => {
  const r = parseDigestThread(buildThread({ marked: false }));
  assert.deepEqual(r.items.map((i) => i.section), ["mesa_in_the_news", "inside_mesa", "student_spotlight", "mentor_spotlight"]);
  assert.deepEqual(r.items.map((i) => i.sectionKey), ["news", "inside", "students", "mentors"]);
  assert.deepEqual(SECTION_KEY, { mesa_in_the_news: "news", inside_mesa: "inside", student_spotlight: "students", mentor_spotlight: "mentors" });
});

test("source metadata is preserved: ids, timestamps, files, merged sources, thread replies", () => {
  const r = parseDigestThread(buildThread({ marked: false }));
  const [news, inside, student, mentor] = r.items;
  assert.equal(news.sources.length, 2);
  assert.equal(news.sources[0].kind, "web_press");
  assert.equal(news.sources[1].kind, "slack");
  assert.equal(inside.sources.length, 2);
  assert.equal(inside.thread_replies.length, 1);
  assert.equal(inside.thread_replies[0].permalink_corrected, false);
  const s = student.sources[0];
  assert.equal(s.author_user_id, "UPARSER05");
  assert.equal(s.message_ts, ts(105));
  assert.equal(s.posted_at, new Date((1000000000 + 105) * 1000).toISOString());
  assert.equal(s.files[0].file_id, "FPARSER001");
  assert.equal(s.slack_existence_verified, false);
  assert.equal(mentor.sources[0].author_user_id, null);
  assert.deepEqual(mentor.unavailable, ["author_user_id"]);
  assert.deepEqual(codes(r).filter((c) => c === "UNAVAILABLE_NOT_LISTED"), []);
});

test("verbatim text is preserved exactly: newline, rupee sign, ampersand, angle brackets", () => {
  const r = parseDigestThread(buildThread({ marked: false }));
  assert.equal(r.items[1].sources[0].text_verbatim, "FIXTURE: Launch of the example programme.\nSecond line with ₹ 1,00,000 & <angle> brackets.");
});

test("Slack's own escaping is undone exactly once (entities and <url> wrapping)", () => {
  const items = sampleItems("MBD-2027-01-20261220", { marked: false });
  const thread = buildThread({ marked: false, items });
  thread[2] = { ...thread[2], text: slackify(thread[2].text) };           // item 002 arrives escaped, as from the Slack API
  const r = parseDigestThread(thread);
  assert.equal(r.status, "complete");
  assert.equal(r.items[1].sources[0].text_verbatim, "FIXTURE: Launch of the example programme.\nSecond line with ₹ 1,00,000 & <angle> brackets.");
  assert.equal(r.items[0].sources[0].url, "https://fixture.example.invalid/press/1");
  assert.equal(normaliseSlackText("a &amp;lt; b"), "a &lt; b", "no double unescape");
  assert.equal(normaliseSlackText("<https://x.test|x.test>"), "x.test");
  assert.equal(normaliseSlackText("<https://x.test>"), "https://x.test");
});

test("code fences around the blocks are tolerated", () => {
  const thread = buildThread({ marked: false });
  thread[1] = { ...thread[1], text: "```\n" + thread[1].text + "\n```" };
  assert.equal(parseDigestThread(thread).status, "complete");
});

test("isDigestRoot identifies roots by the first line only", () => {
  assert.equal(isDigestRoot(`${MARKER}\nBEGIN\n{}\nEND`), true);
  assert.equal(isDigestRoot(`hello\n${MARKER}`), false);
  assert.equal(isDigestRoot(`${MARKER}_END x items=1`), false);
});

// ── test-data safeguards (explicit markers and fixture identifiers, never timestamps) ──

test("a marked fixture digest is REJECTED by default (rejected_test, nothing returned)", () => {
  const r = parseDigestThread(buildThread({ marked: true }));
  assert.equal(r.status, "rejected_test");
  assert.equal(r.ingestable, false);
  assert.equal(r.isTest, true);
  assert.equal(r.items.length, 0);
  assert.ok(codes(r).includes("TEST_DATA_REJECTED"));
});

test("with allowTestData the fixture parses but is NEVER ingestable", () => {
  const r = parseDigestThread(buildThread({ marked: true }), { allowTestData: true });
  assert.equal(r.status, "test");
  assert.equal(r.ingestable, false);
  assert.equal(r.items.length, 4);
});

test("header marker alone (test:true) rejects the digest", () => {
  const r = parseDigestThread(buildThread({ marked: false, headerOver: { test: true } }));
  assert.equal(r.status, "rejected_test");
});

test("a FIXTURE-/TEST- digest_id prefix alone rejects the digest, even with no test:true anywhere", () => {
  for (const prefix of ["FIXTURE", "TEST"]) {
    const digestId = `${prefix}-MBD-2027-01-20261220`;
    const items = sampleItems(digestId, { marked: false });
    const r = parseDigestThread(buildThread({ marked: false, digestId, items }));
    assert.equal(r.status, "rejected_test", prefix);
  }
});

test("a single test-marked ITEM inside an otherwise unmarked digest rejects the whole digest", () => {
  const items = sampleItems("MBD-2027-01-20261220", { marked: false });
  items[2].test = true;
  assert.equal(parseDigestThread(buildThread({ marked: false, items })).status, "rejected_test");
  const items2 = sampleItems("MBD-2027-01-20261220", { marked: false });
  items2[1].flags.push("test_data");
  assert.equal(parseDigestThread(buildThread({ marked: false, items: items2 })).status, "rejected_test");
});

test("a fixture author id inside an unmarked digest rejects it (identifier safeguard)", () => {
  const items = sampleItems("MBD-2027-01-20261220", { marked: false });
  items[0].sources[1].author_user_id = "UFIXTURE77";
  assert.equal(parseDigestThread(buildThread({ marked: false, items, keepFixtureIds: true })).status, "rejected_test");
  // and the same digest WITHOUT the fixture id is accepted, proving the id was the only trigger
  items[0].sources[1].author_user_id = "UPARSER77";
  assert.equal(parseDigestThread(buildThread({ marked: false, items })).status, "complete");
});

test("timestamps alone do not decide anything: fake 2001 timestamps in an unmarked digest still parse as complete", () => {
  const r = parseDigestThread(buildThread({ marked: false }));
  assert.equal(r.status, "complete");
  assert.match(r.items[0].sources[1].posted_at, /^2001-/);
});

test("reconstructed permalinks are a format check only: a wrong permalink is replaced and flagged, never trusted", () => {
  const items = sampleItems("MBD-2027-01-20261220", { marked: false });
  items[2].sources[0].permalink = "https://evil.example/archives/C04RK5MMX18/p1";
  const r = parseDigestThread(buildThread({ marked: false, items }));
  const src = r.items[2].sources[0];
  assert.equal(src.permalink, expectedPermalink(CHANNEL, ts(105)));
  assert.equal(src.permalink_corrected, true);
  assert.equal(src.permalink_reported, "https://evil.example/archives/C04RK5MMX18/p1");
  assert.equal(src.slack_existence_verified, false);
  assert.ok(codes(r).includes("PERMALINK_CORRECTED"));
  assert.equal(r.status, "complete");
});

test("a split item (continuation replies) is reassembled byte for byte", () => {
  const digestId = "MBD-2027-01-20261220";
  const items = sampleItems(digestId, { marked: false });
  const long = items[2];
  const full = "FIXTURE: part one. " + "x".repeat(30) + " part two. END.";
  const a = structuredClone(long); a.sources[0].text_verbatim = full.slice(0, 20); a.sources[0].text_parts = 2;
  const b = structuredClone(long); b.sources[0].text_verbatim = full.slice(20); b.sources[0].text_part = 2; b.sources[0].text_parts = 2;
  const list = [items[0], items[1], a, b, items[3]];
  const thread = buildThread({ marked: false, items: list, headerItemCount: 4, endCount: 4 });
  const r = parseDigestThread(thread);
  assert.equal(r.status, "complete", JSON.stringify(r.issues));
  assert.equal(r.items[2].sources[0].text_verbatim, full);
  assert.equal(r.items[2].replyTs.length, 2);
});

test("END items= may equal the item replies sent (two replies, one split item)", () => {
  const digestId = "MBD-2027-01-20261220";
  const items = sampleItems(digestId, { marked: false });
  const a = structuredClone(items[2]); a.sources[0].text_parts = 2; a.sources[0].text_verbatim = "ab";
  const b = structuredClone(items[2]); b.sources[0].text_part = 2; b.sources[0].text_parts = 2; b.sources[0].text_verbatim = "cd";
  const thread = buildThread({ marked: false, items: [items[0], items[1], a, b, items[3]], headerItemCount: 4, endCount: 5 });
  assert.equal(parseDigestThread(thread).status, "complete");
});

test("itemText round-trips through a plain Slack-like message", () => {
  const it = sampleItems("MBD-2027-01-20261220", { marked: false })[0];
  assert.match(itemText(it), /BEGIN_ITEM[\s\S]*END_ITEM$/);
});
