// END-TO-END test of the notification path, against a REAL Postgres engine (PGlite) running migrations 1, 2, 3a, 3b and 3d:
//   digest -> drafts -> missing-information requests -> ONE queued message -> notifier -> RECORDING FAKE Slack.
// Nothing here contacts Slack, Supabase or any network service. "Posting" happens only against an in-memory fake.
import test from "node:test";
import assert from "node:assert/strict";
import { freshDb } from "../../db-testing/harness.mjs";
import { pgliteStore, pgliteOutboxStore } from "../../db-testing/pglite-supabase.mjs";
import { runPipeline } from "../pipeline.ts";
import { createMockProvider } from "../../ai/newsletter-ai.ts";
import { createSlackPoster } from "../../slack/poster.ts";
import { runNotifier } from "../../notify/notifier.ts";
import { buildThread, sampleItems } from "../../slack/digest/__fixtures__/digest-fixtures.mjs";
import { fakeSlackPost } from "../../notify/__tests__/fake-slack.mjs";

const APP = "A08SF47R6P4", CH = "C0CN3CL9Y1Z", SRC = "C04RK5MMX18", TOKEN = "xoxb-fake-not-a-real-token";
const W = ["harbour", "lantern", "orchard", "glacier", "meadow", "compass", "violin", "canyon", "thicket", "marble", "saffron", "tundra", "pewter", "bramble", "quartz", "lagoon"];
const provider = createMockProvider();
function thread(digestId) {
  let k = 0;
  const yr = digestId.slice(4, 11);                                             // "2099-01" for a sample digest
  const remap = (o) => JSON.parse(JSON.stringify(o).replaceAll("2027-01", yr).replace('\\"number\\":2,', `\\"number\\":${(Number(yr.slice(0, 4)) - 2026) * 12 + (Number(yr.slice(5)) - 12) + 1},`));   // refs, the header's edition id and its edition number (the parser derives it from the month)
  const items = sampleItems(digestId, { marked: false }).map((it) => ({ ...it,
    sources: it.sources.map((x) => (x.source_type === "slack" ? { ...x, text_verbatim: `Synthetic ${W[k++]} note about ${W[k++]} and ${W[k++]}.` } : { ...x, headline_verbatim: `Synthetic ${W[k++]} headline on ${W[k++]} ${W[k++]}` })),
    thread_replies: it.thread_replies.map((r) => ({ ...r, text_verbatim: `Synthetic ${W[k++]} reply on ${W[k++]}.` })) }));
  return remap(buildThread({ marked: false, digestId, items })).map((m) => ({ ...m, app_id: APP, thread_ts: m.thread_ts ?? m.ts }));
}
const reader = (t) => ({ async history() { return { items: [{ ...t[0] }], complete: true }; }, async replies(ts) { return { items: t[0].ts === ts ? [...t] : [], complete: true }; } });
async function setup(env = "production") {
  const db = await freshDb(["m1", "m2", "p3a", "p3b", "p3d"]);
  if (env !== "production") await db.exec(`update public.automation_settings set environment='${env}'`);
  await db.exec("alter table public.newsletter_stories disable trigger stories_lock; alter table public.newsletter_stories disable trigger stories_bump_ins");
  await db.exec(env === "production"
    ? "insert into public.newsletter_editions (title, slug, month, year, status) values ('Matcha at Mesa — December 2026','december-2026',12,2026,'draft')"
    : "select 1");
  await db.exec("alter table public.newsletter_stories enable trigger stories_lock; alter table public.newsletter_stories enable trigger stories_bump_ins");
  return db;
}
const num = async (db, sql) => (await db.query(sql)).rows[0].c;
const decemberFp = async (db) => (await db.query("select md5(row_to_json(e)::text) h from public.newsletter_editions e where slug='december-2026'")).rows[0]?.h;

test("PRODUCTION-mode data: a real digest creates requests and queues exactly ONE consolidated message, once", async () => {
  const db = await setup(); const store = pgliteStore(db); const dec = await decemberFp(db);
  const rep = await runPipeline({ reader: reader(thread("MBD-2027-01-20261221")), store, provider, dryRun: false, notifications: { dashboardBase: "https://example.test/" } });
  const d = rep.digests[0];
  assert.equal(d.drafts.created, 4);
  assert.ok(d.notify.requests >= 2 && d.notify.queued === true && !d.notify.error, JSON.stringify(d.notify));
  assert.equal(await num(db, "select count(*)::int c from public.slack_outbox"), 1, "ONE message for the whole digest, not one per story");
  const o = (await db.query("select * from public.slack_outbox")).rows[0];
  assert.deepEqual({ ch: o.channel_id, status: o.status, ts: o.thread_ts }, { ch: CH, status: "queued", ts: (await db.query("select root_ts from public.slack_digests")).rows[0].root_ts });
  assert.match(o.body, /<@U0B2DH0MZ2A> <@U0C3CJ4NT52>/);
  assert.match(o.body, /https:\/\/example\.test\/admin\/editions\/january-2027/);
  assert.doesNotMatch(o.body, /Synthetic|harbour|lantern/, "no source text in the message");
  const heads = (await db.query("select headline from public.newsletter_stories where source_type <> 'seed'")).rows.map((r) => r.headline);
  for (const h of heads) assert.ok(!o.body.includes(h), "no headline in the message");
  assert.equal(await num(db, "select count(*)::int c from public.missing_content_requests where outbox_id is not null"), d.notify.requests);
  assert.equal(await num(db, "select count(*)::int c from public.missing_content_requests where request_status='pending'"), d.notify.requests, "not 'sent' until actually posted");
  // Idempotent: calling again changes nothing.
  assert.deepEqual(await store.ensureRequests("MBD-2027-01-20261221"), []);
  assert.equal((await store.enqueueOutbox({ kind: "missing_info_request", digest_id: "MBD-2027-01-20261221", dedupe_key: o.dedupe_key, body: o.body, request_ids: [] })).status, "duplicate");
  const again = await runPipeline({ reader: reader(thread("MBD-2027-01-20261221")), store, provider, dryRun: false, notifications: {} });
  assert.equal(again.digests.length, 0);
  assert.equal(await num(db, "select count(*)::int c from public.slack_outbox"), 1);
  assert.equal(await num(db, "select count(*)::int c from public.newsletter_editions where status='published'"), 0);
  assert.equal(await decemberFp(db), dec, "December 2026 untouched");
});

test("without the notifications option nothing is created (flag off = no requests, no outbox)", async () => {
  const db = await setup();
  await runPipeline({ reader: reader(thread("MBD-2027-01-20261221")), store: pgliteStore(db), provider, dryRun: false });
  assert.equal(await num(db, "select count(*)::int c from public.slack_outbox"), 0);
  assert.equal(await num(db, "select count(*)::int c from public.missing_content_requests"), 0);
});

test("a failure while queueing never undoes or fails the drafts", async () => {
  const db = await setup(); const store = pgliteStore(db);
  store.enqueueOutbox = async () => { throw new Error("enqueue_outbox: boom"); };
  const rep = await runPipeline({ reader: reader(thread("MBD-2027-01-20261221")), store, provider, dryRun: false, notifications: {} });
  assert.equal(rep.digests[0].drafts.created, 4); assert.match(rep.digests[0].notify.error, /boom/);
  assert.equal(await num(db, "select count(*)::int c from public.newsletter_stories where source_type <> 'seed'"), 4);
});

test("NOTIFIER against the recording fake: dry run and kill switch post nothing; with the switch on exactly one reply goes to #newsletter-pg; a second run posts nothing", async () => {
  const db = await setup(); const store = pgliteStore(db); const ob = pgliteOutboxStore(db);
  await runPipeline({ reader: reader(thread("MBD-2027-01-20261221")), store, provider, dryRun: false, notifications: {} });
  const f = fakeSlackPost(); const poster = createSlackPoster({ token: TOKEN, fetchImpl: f.fetchImpl });
  const dry = await runNotifier({ store: ob, poster: null, dryRun: true });
  assert.equal(dry.wouldSend, 1); assert.equal(f.calls.length, 0);
  const off = await runNotifier({ store: ob, poster, dryRun: false, sleep: async () => {} });       // kill switch is OFF in the database
  assert.deepEqual([off.claimed, off.sent], [0, 0]); assert.equal(f.calls.length, 0);
  await db.exec("update public.automation_settings set notifications_enabled = true");
  const on = await runNotifier({ store: ob, poster, dryRun: false, sleep: async () => {} });
  assert.deepEqual([on.claimed, on.sent, on.failed], [1, 1, 0]);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].body.channel, CH); assert.notEqual(f.calls[0].body.channel, SRC);
  assert.equal(f.calls[0].body.thread_ts, (await db.query("select root_ts from public.slack_digests")).rows[0].root_ts);
  const row = (await db.query("select status, slack_ts, attempts from public.slack_outbox")).rows[0];
  assert.deepEqual({ status: row.status, attempts: row.attempts, hasTs: !!row.slack_ts }, { status: "sent", attempts: 1, hasTs: true });
  assert.equal(await num(db, "select count(*)::int c from public.missing_content_requests where request_status='sent'"), await num(db, "select count(*)::int c from public.missing_content_requests"));
  const second = await runNotifier({ store: ob, poster, dryRun: false, sleep: async () => {} });
  assert.deepEqual([second.claimed, second.sent], [0, 0]); assert.equal(f.calls.length, 1);
});

test("a crash AFTER posting but BEFORE recording never causes a second post: the row is failed as ambiguous", async () => {
  const db = await setup(); const ob = pgliteOutboxStore(db, { now: () => new Date() });
  await runPipeline({ reader: reader(thread("MBD-2027-01-20261221")), store: pgliteStore(db), provider, dryRun: false, notifications: {} });
  await db.exec("update public.automation_settings set notifications_enabled = true");
  const f = fakeSlackPost(); const poster = createSlackPoster({ token: TOKEN, fetchImpl: f.fetchImpl });
  const crashing = { ...ob, markSent: async () => { throw new Error("process died"); } };
  await assert.rejects(runNotifier({ store: crashing, poster, dryRun: false, sleep: async () => {} }), /process died/);
  assert.equal(f.calls.length, 1);
  assert.equal((await db.query("select status from public.slack_outbox")).rows[0].status, "sending");
  // Next run, 11 minutes later: the row must NOT be re-sent.
  const later = pgliteOutboxStore(db, { now: () => new Date(Date.now() + 11 * 60_000) });
  const rep = await runNotifier({ store: later, poster, dryRun: false, sleep: async () => {} });
  assert.deepEqual([rep.claimed, rep.sent], [0, 0]); assert.equal(f.calls.length, 1, "still exactly one post");
  assert.deepEqual({ ...(await db.query("select status, last_error_code from public.slack_outbox")).rows[0] }, { status: "failed", last_error_code: "ambiguous_send" });
});

test("a 429 from Slack re-queues the message with the wait, and the retry then succeeds exactly once", async () => {
  const db = await setup();
  await runPipeline({ reader: reader(thread("MBD-2027-01-20261221")), store: pgliteStore(db), provider, dryRun: false, notifications: {} });
  await db.exec("update public.automation_settings set notifications_enabled = true");
  const f = fakeSlackPost({ failWith: [{ status: 429, retryAfter: 30 }] }); const poster = createSlackPoster({ token: TOKEN, fetchImpl: f.fetchImpl });
  let clock = Date.now(); const ob = pgliteOutboxStore(db, { now: () => new Date(clock) });
  const r1 = await runNotifier({ store: ob, poster, dryRun: false, sleep: async () => {} });
  assert.deepEqual([r1.sent, r1.retried], [0, 1]);
  assert.equal((await db.query("select status, last_error_code from public.slack_outbox")).rows[0].last_error_code, "ratelimited");
  const early = await runNotifier({ store: ob, poster, dryRun: false, sleep: async () => {} });
  assert.equal(early.claimed, 0, "not due yet");
  clock += 31_000;
  const r2 = await runNotifier({ store: ob, poster, dryRun: false, sleep: async () => {} });
  assert.equal(r2.sent, 1); assert.equal(f.calls.length, 2);
  assert.equal((await db.query("select attempts from public.slack_outbox")).rows[0].attempts, 2);
});

test("STAGING-mode data: a sample digest is labelled, mentions nobody, and is the ONLY kind of digest a staging database accepts", async () => {
  const db = await setup("staging"); const store = pgliteStore(db);
  const rep = await runPipeline({ reader: reader(thread("MBD-2099-01-20990101")), store, provider, dryRun: false, notifications: {} });
  assert.equal(rep.digests[0].drafts?.slug, "january-2099", JSON.stringify(rep.digests[0]));
  const ed = (await db.query("select title, is_sample, status from public.newsletter_editions where slug='january-2099'")).rows[0];
  assert.deepEqual({ ...ed, status: undefined }, { title: "[SAMPLE] Matcha at Mesa — January 2099", is_sample: true, status: undefined });
  const body = (await db.query("select body from public.slack_outbox")).rows[0].body;
  assert.match(body, /^\[SAMPLE - test data, please ignore\]/); assert.doesNotMatch(body, /<@/);
  const real = await runPipeline({ reader: reader(thread("MBD-2027-01-20261221")), store, provider, dryRun: false, notifications: {} });
  assert.equal(real.digests[0].ingest, "failed"); assert.match(real.digests[0].error, /not allowed in a staging database/);
  assert.equal(await num(db, "select count(*)::int c from public.newsletter_editions where year = 2027"), 0, "the real January 2027 edition cannot exist in staging");
});

test("PRODUCTION database refuses a sample digest: it can never contaminate the real January 2027 newsletter", async () => {
  const db = await setup(); const store = pgliteStore(db);
  const rep = await runPipeline({ reader: reader(thread("MBD-2099-01-20990101")), store, provider, dryRun: false, notifications: {} });
  assert.equal(rep.digests[0].ingest, "failed"); assert.match(rep.digests[0].error, /not allowed in the production database/);
  assert.equal(await num(db, "select count(*)::int c from public.slack_digests"), 0);
  assert.equal(await num(db, "select count(*)::int c from public.newsletter_editions where year >= 2090"), 0);
  assert.equal(await num(db, "select count(*)::int c from public.slack_outbox"), 0);
});
