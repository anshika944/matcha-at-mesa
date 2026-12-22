import test from "node:test";
import assert from "node:assert/strict";
import { buildMissingInfoMessage, isSampleDigest } from "../messages.ts";
import { scanOutbound } from "../outbound-scan.ts";
import { DIGEST_CHANNEL_ID, SOURCE_CHANNEL_ID, assertDigestChannel, assertNotSourceChannel } from "../../slack/channels.ts";
import { DIGEST_CHANNEL_ID as READER_CHANNEL } from "../../slack/client.ts";

const reqs = [
  { ref: "2027-01-002", section_key: "students", fields: ["student_consent", "photo_clearance"] },
  { ref: "2027-01-001", section_key: "news", fields: ["publisher", "link", "publication_date"] },
  { ref: "2027-01-003", section_key: "mentors", fields: ["mentor_consent", "unknown_field_name"] },
];

test("a real digest message mentions only the two approvers, lists refs, sections and field NAMES, and nothing else", () => {
  const m = buildMissingInfoMessage({ digestId: "MBD-2027-01-20261221", requests: reqs, dashboardUrl: "https://example.test/admin/editions/january-2027" });
  assert.match(m.body, /<@U0B2DH0MZ2A> <@U0C3CJ4NT52>/);
  assert.ok(m.body.indexOf("Mesa in the News") < m.body.indexOf("Student Spotlight"), "sections in fixed order");
  assert.match(m.body, /2027-01-001: publisher, link to the article, publication date/);
  assert.match(m.body, /2027-01-003: mentor consent, other detail/, "unknown field names never pass through");
  assert.match(m.body, /https:\/\/example\.test\/admin\/editions\/january-2027/);
  assert.match(m.body, /not read automatically yet/, "honest about what is not built");
  assert.deepEqual(scanOutbound(m.body), []);
  assert.equal(scanOutbound(m.body).length, 0);
});

test("a SAMPLE digest is clearly labelled and mentions nobody", () => {
  assert.equal(isSampleDigest("MBD-2099-01-20990101"), true);
  assert.equal(isSampleDigest("MBD-2027-01-20261221"), false);
  const m = buildMissingInfoMessage({ digestId: "MBD-2099-01-20990101", requests: reqs });
  assert.match(m.body, /^\[SAMPLE - test data, please ignore\]/);
  assert.doesNotMatch(m.body, /<@/);
  assert.deepEqual(scanOutbound(m.body), [], "a sample digest id like 2099-01-20990101 must not trip the card-number rule");
});

test("the dedupe key is stable for the same content regardless of order, and changes when the content changes", () => {
  const a = buildMissingInfoMessage({ digestId: "MBD-2027-01-20261221", requests: reqs });
  const b = buildMissingInfoMessage({ digestId: "MBD-2027-01-20261221", requests: [...reqs].reverse() });
  const c = buildMissingInfoMessage({ digestId: "MBD-2027-01-20261221", requests: reqs.slice(1) });
  assert.equal(a.dedupeKey, b.dedupeKey);
  assert.notEqual(a.dedupeKey, c.dedupeKey);
});

test("no requests means no message", () => { assert.throws(() => buildMissingInfoMessage({ digestId: "MBD-2027-01-20261221", requests: [] })); });

test("outbound scan rejects broadcasts, channel links, the source channel, other people and private data", () => {
  assert.ok(scanOutbound("hi <!channel>").includes("broadcast"));
  assert.ok(scanOutbound("hi @here").includes("broadcast"));
  assert.ok(scanOutbound("see <#C0CN3CL9Y1Z>").includes("channel_reference"));
  assert.ok(scanOutbound(`post to ${SOURCE_CHANNEL_ID}`).includes("source_channel"));
  assert.ok(scanOutbound("<@U0RANDOM999> look").includes("unknown_mention"));
  assert.ok(scanOutbound("contact priya@example.com").includes("private_data"));
  assert.ok(scanOutbound("call 98765 43210").includes("private_data"));
  assert.ok(scanOutbound("x".repeat(3501)).includes("too_long"));
  assert.ok(scanOutbound("  ").includes("empty"));
  assert.deepEqual(scanOutbound("<@U0B2DH0MZ2A> plain text"), []);
});

test("channel guards: the source channel is refused by name, only #newsletter-pg passes, and the reader and the guard agree", () => {
  assert.throws(() => assertNotSourceChannel(SOURCE_CHANNEL_ID), /read-only/);
  assert.throws(() => assertDigestChannel(SOURCE_CHANNEL_ID), /read-only/);
  assert.throws(() => assertDigestChannel("C0SOMEOTHER1"), /only #newsletter-pg/);
  assert.doesNotThrow(() => assertDigestChannel(DIGEST_CHANNEL_ID));
  assert.equal(READER_CHANNEL, DIGEST_CHANNEL_ID);
});

test("with reply handling switched on the message explains the answer format, still contains no source text, and answerable fields are named by key", () => {
  const base = { digestId: "MBD-2027-01-20261221", requests: [{ ref: "2027-01-002", section_key: "inside", fields: ["date_or_timeframe"] }, { ref: "2027-01-003", section_key: "students", fields: ["student_consent", "photo_clearance"] }] };
  const on = buildMissingInfoMessage({ ...base, repliesEnabled: true });
  assert.match(on.body, /answer ITEM FIELD: value/);
  assert.match(on.body, /2027-01-002: date_or_timeframe/);
  assert.match(on.body, /2027-01-003: student consent \(dashboard only\), photo clearance \(dashboard only\)/);
  assert.equal(/[<>]/.test(on.body.replace(/<@[A-Z0-9]+>/g, "")), false, "no angle brackets other than the two approver mentions");
  const off = buildMissingInfoMessage(base);
  assert.match(off.body, /not read automatically yet/);
  assert.equal(on.dedupeKey, off.dedupeKey, "the wording does not change the identity of the message");
});
