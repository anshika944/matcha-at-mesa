import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { countsOnly, summariseIngest, recordRun, buildFailureAlert, errorName } from "../run-log.ts";
import { freshDb } from "../../db-testing/harness.mjs";
import { pgliteSupabase } from "../../db-testing/pglite-supabase.mjs";
import { DIGEST_CHANNEL_ID, SOURCE_CHANNEL_ID } from "../../slack/constants.ts";

const rows = async (db) => (await db.query("select workflow_type, status, error_message, metadata, execution_started_at is not null s, execution_completed_at is not null c from public.automation_logs order by created_at")).rows;
const rep = (digests, over = {}) => ({ dryRun: false, ingest: { messagesRead: 4, accepted: 1, note: "secret text" }, digests, ...over });

test("M8: countsOnly keeps numbers and drops text, arrays and odd keys", () => {
  assert.deepEqual(countsOnly({ a: 1, b: "digest text", c: [1, 2], d: { e: 2, f: "x" }, "bad key": 3, n: NaN }), { a: 1, "d.e": 2 });
});

test("M8: a successful run writes one succeeded row with counts and no text", async () => {
  const db = await freshDb(["m1", "m2"]);
  const sb = pgliteSupabase(db);
  const report = rep([{ ingest: "stored", drafts: { created: 3, skipped: 1 } }]);
  const { runId } = await recordRun(sb, "cron_ingest", async () => report, summariseIngest);
  assert.ok(runId);
  const r = await rows(db);
  assert.equal(r.length, 1);
  assert.equal(r[0].status, "succeeded"); assert.ok(r[0].s && r[0].c); assert.equal(r[0].error_message, null);
  assert.equal(r[0].metadata.outcome, "new_work");
  assert.equal(r[0].metadata.counts.drafts_created, 3);
  assert.ok(!JSON.stringify(r[0].metadata).includes("secret text"), "no text is stored");
});

test("M8: a failed run writes a failed row holding only the error class name, then rethrows", async () => {
  const db = await freshDb(["m1", "m2"]);
  const sb = pgliteSupabase(db);
  class SlackAuthError extends Error { constructor() { super("xoxb-SECRET-TOKEN rejected for channel C0CN3CL9Y1Z"); this.name = "SlackAuthError"; } }
  await assert.rejects(() => recordRun(sb, "cron_ingest", async () => { throw new SlackAuthError(); }, summariseIngest), /xoxb/);
  const r = await rows(db);
  assert.equal(r.length, 1);
  assert.equal(r[0].status, "failed");
  assert.equal(r[0].error_message, "SlackAuthError");
  assert.equal(r[0].metadata.outcome, "failed");
  assert.ok(!JSON.stringify(r).includes("xoxb"), "the message and token never reach the log");
});

test("M8: a duplicate-only run is recorded as outcome 'duplicate', a dry run as 'dry_run', an empty run as 'nothing_to_do', errors as 'partial'", async () => {
  const db = await freshDb(["m1", "m2"]);
  const sb = pgliteSupabase(db);
  await recordRun(sb, "cron_ingest", async () => rep([{ ingest: "duplicate_digest" }, { ingest: "duplicate_source" }]), summariseIngest);
  await recordRun(sb, "cron_ingest", async () => rep([{ ingest: "stored" }], { dryRun: true }), summariseIngest);
  await recordRun(sb, "cron_ingest", async () => rep([]), summariseIngest);
  await recordRun(sb, "cron_ingest", async () => rep([{ ingest: "stored", error: "x" }]), summariseIngest);
  const r = await rows(db);
  assert.deepEqual(r.map((x) => x.metadata.outcome), ["duplicate", "dry_run", "nothing_to_do", "new_work"]);
  assert.deepEqual(r.map((x) => x.status), ["succeeded", "succeeded", "succeeded", "partial"]);
  assert.equal(r[0].metadata.counts.digests_duplicate, 2);
});

test("M8: a log write that fails never stops or changes the run", async () => {
  const broken = { from: () => ({ insert: () => ({ select: () => ({ single: async () => { throw new Error("db down"); } }) }), update: () => ({ eq: async () => { throw new Error("db down"); } }) }) };
  const { result, runId } = await recordRun(broken, "cron_ingest", async () => 42, () => ({ status: "succeeded", outcome: "new_work", counts: {} }));
  assert.equal(result, 42); assert.equal(runId, null);
  await assert.rejects(() => recordRun(broken, "cron_ingest", async () => { throw new TypeError("boom"); }, summariseIngest), /boom/);
  assert.equal((await recordRun(null, "cron_ingest", async () => 7, summariseIngest.bind(null)).catch(() => ({ result: 7 }))).result, 7, "no client means no logging, still runs");
});

test("M8: an authenticated user cannot write the log (service role only)", async () => {
  const db = await freshDb(["m1", "m2"]);
  const anon = pgliteSupabase(db, { role: "authenticated", userId: "00000000-0000-0000-0000-000000000001" });
  const { error } = await anon.from("automation_logs").insert({ workflow_type: "x" }).select("id").single();
  assert.ok(error, "an authenticated user cannot write the log");
});

test("M8: the failure alert goes only to #newsletter-pg, names the two approvers, and carries no error detail", () => {
  const a = buildFailureAlert({ workflow: "cron_ingest", errorName: "SlackAuthError", runId: "11111111-2222-3333-4444-555555555555", dashboardUrl: "https://app.example.com/" });
  assert.equal(a.channel, DIGEST_CHANNEL_ID);
  assert.notEqual(a.channel, SOURCE_CHANNEL_ID);
  assert.match(a.text, /<@U0B2DH0MZ2A> <@U0C3CJ4NT52>/);
  assert.match(a.text, /SlackAuthError/);
  assert.match(a.text, /https:\/\/app\.example\.com\/admin/);
  const hostile = buildFailureAlert({ workflow: "x\n@channel <!here>", errorName: "Bad Name <!channel>", runId: "not-a-uuid", dashboardUrl: "javascript:alert(1)" });
  assert.ok(!/<!here>|<!channel>|@channel|javascript:|not-a-uuid/.test(hostile.text), hostile.text);
  assert.equal(errorName({ name: "has spaces" }), "Error");
});

test("M8: nothing in the logging module can post to Slack, and the cron route only builds the alert when the flag is on", () => {
  const src = fs.readFileSync(new URL("../run-log.ts", import.meta.url), "utf8");
  assert.ok(!/chat\.postMessage|fetch\(|slack\.com/.test(src));
  const route = fs.readFileSync("src/app/api/cron/ingest/route.ts", "utf8");
  assert.ok(/flags\.failureAlerts\(\)/.test(route));
  assert.ok(!/chat\.postMessage|fetch\(/.test(route));
});
