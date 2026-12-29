// Routine hand-off: body checks, parsing with full provenance, duplicate handling, authentication, and "nothing here can approve or publish".
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { acceptIntake, validateIntakeBody, syntheticThread, MAX_MESSAGES, MAX_MESSAGE_CHARS } from "../intake.ts";
import { intakeAuthorised } from "../../../intake/auth.ts";
import { sourceKey } from "../../digest/parse-digest.ts";
import { buildThread } from "../../digest/__fixtures__/digest-fixtures.mjs";

/** The fixture digest, moved to a sample edition (2091-03) so no real-year data is used. */
const sample = (o = {}) => buildThread({ marked: false, ...o }).map((m) => m.text.replaceAll("2027-01", "2091-03").replaceAll("20261220", "20910220").replace(/"number":2\b/, "\"number\":772"));
const NOW = () => new Date("2091-02-20T05:43:00Z");

test("a well formed hand-off is accepted as ONE app-collected digest with all four sections", () => {
  const { report, accepted } = acceptIntake({ messages: sample(), now: NOW });
  assert.equal(report.disposition, "would_ingest", JSON.stringify(report));
  assert.equal(accepted.length, 1);
  const d = accepted[0];
  assert.equal(d.posterUserId, "COLLECTOR");
  assert.equal(d.posterAppId, null);
  assert.equal(d.channelId, "C0CN3CL9Y1Z");
  assert.deepEqual(d.newItems.map((i) => i.sectionKey), ["news", "inside", "students", "mentors"]);
});

test("provenance survives: source timestamps, author ids, permalinks, verbatim text and files", () => {
  const { accepted } = acceptIntake({ messages: sample(), now: NOW });
  const slack = accepted[0].newItems.flatMap((i) => i.sources).filter((s) => s.kind === "slack");
  assert.ok(slack.length >= 3);
  for (const s of slack) {
    assert.match(s.message_ts, /^\d{10}\.\d{6}$/);
    assert.ok(s.permalink.startsWith("https://mesa-school.slack.com/archives/C04RK5MMX18/p"), s.permalink);
    assert.ok(s.text_verbatim.length > 0);
    assert.equal(s.slack_existence_verified, false);
  }
});

test("a re-sent digest and a re-sent source are not stored twice", () => {
  const first = acceptIntake({ messages: sample(), now: NOW });
  const again = acceptIntake({ messages: sample(), now: NOW, knownDigestIds: new Set([first.accepted[0].result.digestId]) });
  assert.equal(again.report.disposition, "duplicate_of_stored");
  assert.equal(again.accepted.length, 0);
  const one = first.accepted[0].newItems[0].sources[0];
  const partial = acceptIntake({ messages: sample(), now: NOW, knownSourceKeys: new Map([[sourceKey(one), "MBD-2091-03-20910101"]]) });
  assert.equal(partial.report.itemsDuplicateSource, 1);
  assert.equal(partial.report.itemsAccepted, first.report.itemsAccepted - 1);
});

test("an incomplete digest (end message missing) and a test digest are not accepted", () => {
  const m = sample(); m.pop();
  assert.equal(acceptIntake({ messages: m, now: NOW }).report.disposition, "incomplete_end_missing");
  const fixture = buildThread({ marked: true }).map((x) => x.text);
  assert.equal(acceptIntake({ messages: fixture, now: NOW }).report.disposition, "rejected_test");
});

test("garbage and wrong shapes are rejected without echoing any text", () => {
  for (const messages of [["hello", "world"], ["MATCHA_NEWSLETTER_DIGEST_V1\nBEGIN\n{bad json\nEND", "x"]]) {
    const r = acceptIntake({ messages, now: NOW });
    assert.equal(r.accepted.length, 0);
    assert.ok(!JSON.stringify(r.report).includes("hello"));
  }
  assert.deepEqual(validateIntakeBody(null), { ok: false, code: "not_an_object" });
  assert.deepEqual(validateIntakeBody({}), { ok: false, code: "messages_missing" });
  assert.deepEqual(validateIntakeBody({ messages: ["a"] }), { ok: false, code: "too_few_messages" });
  assert.deepEqual(validateIntakeBody({ messages: Array(MAX_MESSAGES + 1).fill("x") }), { ok: false, code: "too_many_messages" });
  assert.deepEqual(validateIntakeBody({ messages: ["a", 3] }), { ok: false, code: "message_not_text" });
  assert.deepEqual(validateIntakeBody({ messages: ["a", "x".repeat(MAX_MESSAGE_CHARS + 1)] }), { ok: false, code: "message_too_long" });
  assert.equal(validateIntakeBody({ messages: ["a", "b"] }).ok, true);
});

test("a body cannot choose its own poster, channel or trust: only the text is read", () => {
  const msgs = sample();
  const r = acceptIntake({ messages: msgs, now: NOW, ...{ posterUserId: "U0EVIL", channelId: "C04RK5MMX18" } });
  assert.equal(r.accepted[0].posterUserId, "COLLECTOR");
  assert.equal(r.accepted[0].channelId, "C0CN3CL9Y1Z");
});

test("synthetic hand-off timestamps increase, never collide inside a digest, and differ between digests", () => {
  const a = syntheticThread(["a", "b", "c"], NOW()), b = syntheticThread(["z", "b", "c"], NOW());
  assert.deepEqual(a.map((m) => m.ts), [...a.map((m) => m.ts)].sort());
  assert.equal(new Set(a.map((m) => m.ts)).size, 3);
  assert.notEqual(a[0].ts, b[0].ts);
  assert.ok(a.every((m) => /^\d{10}\.\d{6}$/.test(m.ts)));
});

test("authentication: a separate secret, at least 32 characters, never the cron secret, constant-time compare", () => {
  const secret = "s".repeat(40);
  const env = { INTAKE_SECRET: secret, CRON_SECRET: "c".repeat(40) };
  assert.equal(intakeAuthorised(`Bearer ${secret}`, env), true);
  assert.equal(intakeAuthorised(`Bearer ${env.CRON_SECRET}`, env), false, "the cron secret is not an intake secret");
  assert.equal(intakeAuthorised(`Bearer ${secret}x`, env), false);
  assert.equal(intakeAuthorised(`bearer ${secret}`, env), false);
  assert.equal(intakeAuthorised(secret, env), false);
  assert.equal(intakeAuthorised(null, env), false);
  assert.equal(intakeAuthorised(`Bearer ${secret}`, { INTAKE_SECRET: secret, CRON_SECRET: secret }), false, "sharing one value with cron fails closed");
  assert.equal(intakeAuthorised("Bearer short", { INTAKE_SECRET: "short" }), false);
  assert.equal(intakeAuthorised(`Bearer ${secret}`, {}), false);
});

test("the intake route is POST only, flag gated, checks auth before reading the body, and imports nothing that can approve or publish", () => {
  const src = fs.readFileSync(new URL("../../../../app/api/intake/digest/route.ts", import.meta.url), "utf8");
  assert.ok(/export async function POST/.test(src) && !/export async function (GET|PUT|PATCH|DELETE)/.test(src));
  assert.ok(src.indexOf("flags.intake()") < src.indexOf("intakeAuthorised(") && src.indexOf("intakeAuthorised(") < src.indexOf("request.text()"));
  for (const bad of ["workflow/service", "attestations", "decideStory", "decideEdition", "publishEdition", "createSlackPoster", "notifierToken", "readerToken", "SLACK_"]) assert.ok(!src.includes(bad), `route must not reference ${bad}`);
  const run = fs.readFileSync(new URL("../../../pipeline/run.ts", import.meta.url), "utf8");
  const fn = run.slice(run.indexOf("export async function runIntake"), run.indexOf("export async function runFollowUpQueue"));
  for (const bad of ["readerFor", "sourceReader", "newsletterReader", "notifierToken", "createSlackPoster"]) assert.ok(!fn.includes(bad), `runIntake must not use ${bad}`);
});
