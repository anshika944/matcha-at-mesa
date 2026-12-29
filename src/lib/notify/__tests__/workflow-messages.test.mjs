// Draft-workflow message builders and the two Slack credentials. Pure functions, no network. Sample years only (2090 and later).
import test from "node:test";
import assert from "node:assert/strict";
import { buildDraftSharedMessage, buildDraftRevisedMessage, buildApprovalRequestMessage, buildPublicationMessage, editionLabel } from "../messages.ts";
import { scanOutbound } from "../outbound-scan.ts";
import { readerToken, notifierToken, assertSeparateCredentials } from "../../slack/credentials.ts";

const SRC = "C04RK5MMX18";
const facts = (o = {}) => ({
  digest_id: "MBD-2092-03-20920220", edition_key: "2092-03", content_version: 3, slug: "march-2092", blockers: 2,
  sections: [
    { section_key: "news", stories: 2, open_requests: 1 }, { section_key: "inside", stories: 0, open_requests: 0 },
    { section_key: "students", stories: 1, open_requests: 2 }, { section_key: "mentors", stories: 1, open_requests: 0 },
  ], ...o,
});
const BUILDERS = [
  ["draft_shared", (f) => buildDraftSharedMessage(f, "https://staging.example.test/")],
  ["draft_revised", (f) => buildDraftRevisedMessage(f, "https://staging.example.test")],
  ["approval_request", (f) => buildApprovalRequestMessage(f, "https://staging.example.test")],
  ["publication_confirmation", (f) => buildPublicationMessage(f, "https://staging.example.test")],
];

test("editionLabel names the month and year, and falls back safely", () => {
  assert.equal(editionLabel("2092-03"), "March 2092");
  assert.equal(editionLabel("nonsense"), "this edition");
});

test("every builder passes the outbound scan, never names the source channel, and labels sample data", () => {
  for (const [kind, build] of BUILDERS) {
    const m = build(facts());
    assert.deepEqual(scanOutbound(m.body), [], kind);
    assert.ok(!m.body.includes(SRC), kind);
    assert.ok(!/<!|<#/.test(m.body), kind);
    assert.ok(m.body.includes("[SAMPLE - test data, please ignore]"), `${kind} is labelled as sample data`);
    assert.ok(m.body.includes("March 2092"), `${kind} names the edition and month`);
  }
});

test("a real-year edition mentions only the two approvers", () => {
  const m = buildDraftSharedMessage(facts({ digest_id: "MBD-2025-03-20250220", edition_key: "2025-03" }), "https://staging.example.test");
  const mentions = [...m.body.matchAll(/<@([A-Z0-9]+)>/g)].map((x) => x[1]).sort();
  assert.deepEqual(mentions, ["U0B2DH0MZ2A", "U0C3CJ4NT52"]);
});

test("the shared draft lists all four segments, the full draft link, missing info and review instructions", () => {
  const b = buildDraftSharedMessage(facts(), "https://staging.example.test/").body;
  for (const label of ["Mesa in the News", "Inside Mesa", "Student Spotlight", "Mentor Spotlight"]) assert.ok(b.includes(label), label);
  assert.ok(b.includes("no stories yet"));
  assert.ok(b.includes("Full draft: https://staging.example.test/admin/editions/march-2092"));
  assert.ok(b.includes("Missing information: 3 item(s)"));
  assert.ok(/does not approve anything/.test(b));
});

test("dedupe keys make every message once per digest or once per version", () => {
  const f = facts();
  assert.equal(buildDraftSharedMessage(f).dedupeKey, "draft_shared:MBD-2092-03-20920220");
  assert.equal(buildDraftRevisedMessage(f).dedupeKey, "draft_revised:MBD-2092-03-20920220:v3");
  assert.equal(buildDraftRevisedMessage(facts({ content_version: 4 })).dedupeKey, "draft_revised:MBD-2092-03-20920220:v4");
  assert.equal(buildApprovalRequestMessage(f).dedupeKey, "approval_request:MBD-2092-03-20920220:v3");
  assert.equal(buildPublicationMessage(f).dedupeKey, "publication_confirmation:MBD-2092-03-20920220");
});

test("the approval request names the exact version and says a reply cannot approve", () => {
  const b = buildApprovalRequestMessage(facts(), "https://staging.example.test").body;
  assert.ok(b.includes("draft version 3"));
  assert.ok(b.includes("Open items: 2"));
  assert.ok(/reaction, does nothing/.test(b));
  assert.ok(buildApprovalRequestMessage(facts({ blockers: 0 })).body.includes("No open items"));
});

test("a message without a base URL still reads correctly and has no link", () => {
  const b = buildDraftSharedMessage(facts()).body;
  assert.ok(b.includes("The full draft is in the admin dashboard."));
});

test("credentials: reader and notifier are separate, and errors never print a value", () => {
  const secret = "xoxb-super-secret-value";
  assert.equal(readerToken({ SLACK_READER_TOKEN: secret }), secret);
  assert.equal(notifierToken({ SLACK_NOTIFIER_TOKEN: secret }), secret);
  assert.throws(() => readerToken({}), /SLACK_READER_TOKEN is not set/);
  assert.throws(() => notifierToken({}), /SLACK_NOTIFIER_TOKEN is not set/);
  assert.throws(() => readerToken({ SLACK_BOT_TOKEN: secret }), (e) => /renamed/.test(e.message) && !e.message.includes(secret));
  assert.throws(() => assertSeparateCredentials({ SLACK_READER_TOKEN: secret, SLACK_NOTIFIER_TOKEN: secret }), (e) => /different credentials/.test(e.message) && !e.message.includes(secret));
  assert.throws(() => assertSeparateCredentials({ SLACK_BOT_TOKEN: secret, SLACK_READER_TOKEN: secret, SLACK_NOTIFIER_TOKEN: "other" }), (e) => /retired/.test(e.message) && !e.message.includes(secret));
  assert.doesNotThrow(() => assertSeparateCredentials({ SLACK_READER_TOKEN: "a", SLACK_NOTIFIER_TOKEN: "b" }));
});
