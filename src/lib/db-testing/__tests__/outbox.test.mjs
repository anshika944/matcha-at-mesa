// DATABASE tests for proposed migration 3d (outbox, request tracking, kill switch, environment and sample isolation).
// Real migrations 1, 2, 3a, 3b and 3d in an in-process Postgres (PGlite). Nothing here touches Supabase, Slack or the network.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { as, addAdmin } from "../harness.mjs";
import { createIsolatedProductionDb } from "../isolation.mjs";

const CH = "C0CN3CL9Y1Z", SRC = "C04RK5MMX18", TS = "1800000001.000100", DIGEST = "MBD-2027-01-20261221";
const rejects = (p, re) => assert.rejects(p, re);


// Real-year editions are used here because the database refuses to publish a sample edition. They exist ONLY inside a disposable, in-memory,
// production-equivalent database from isolation.mjs, with the network blocked, and each one is destroyed (and checked) after its test.
const opened = [];
afterEach(async () => { for (const d of opened.splice(0)) await d.closeIsolated(); });
async function world() {
  const db = await createIsolatedProductionDb(["m1", "m2", "p3a", "p3b", "p3d"]); opened.push(db);
  const admin = await addAdmin(db, { role: "admin", slack: "U0C3CJ4NT52", name: "Anshika" });
  const editor = await addAdmin(db, { role: "editor", slack: null, name: "Editor" });
  await db.exec(`insert into public.slack_digests (digest_id, edition_key, channel_id, root_ts, poster_user_id, header, ingest_status)
                 values ('${DIGEST}','2027-01','${CH}','${TS}','U0ARV4NN000','{}','drafted')`);
  const svc = async (sql, params = []) => { await db.exec("set role service_role"); try { return (await db.query(sql, params)).rows; } finally { await db.exec("reset role"); } };
  const enq = (over = {}) => svc("select public.enqueue_outbox($1::jsonb) as r", [JSON.stringify({ kind: "missing_info_request", digest_id: DIGEST, dedupe_key: "k1", body: "hello <@U0C3CJ4NT52>", request_ids: [], ...over })]).then((r) => r[0].r);
  return { db, admin, editor, svc, enq };
}
const asRole = (w, role, userId, sql, params = []) => as(w.db, role, userId, async (d) => (await d.query(sql, params)).rows);
const ins = (w, over = {}) => { const o = { channel_id: CH, thread_ts: TS, body: "b", dedupe_key: `d${Math.random()}`, ...over }; return w.svc("insert into public.slack_outbox (kind, dedupe_key, digest_id, channel_id, thread_ts, body) values ('missing_info_request',$1,$2,$3,$4,$5)", [o.dedupe_key, o.digest ?? DIGEST, o.channel_id, o.thread_ts, o.body]); };

test("the database refuses any row addressed to #general_mesa_squad or any other channel, even for the service role", async () => {
  const w = await world();
  await rejects(ins(w, { channel_id: SRC }), /configured newsletter channel|outbox_only_newsletter_channel/);
  await rejects(ins(w, { channel_id: "C0OTHER0001" }), /configured newsletter channel|outbox_only_newsletter_channel/);
  // Second, independent layer: with the guard trigger switched off AND the settings row altered, the CHECK constraint alone still refuses.
  await w.db.exec(`alter table public.slack_outbox disable trigger outbox_guard; update public.automation_settings set newsletter_channel_id = '${SRC}'`);
  await rejects(w.svc("insert into public.slack_outbox (kind, dedupe_key, digest_id, channel_id, thread_ts, body) values ('missing_info_request','x',$1,$2,$3,'b')", [DIGEST, SRC, TS]), /outbox_only_newsletter_channel/);
  await w.db.exec(`alter table public.slack_outbox enable trigger outbox_guard; update public.automation_settings set newsletter_channel_id = '${CH}'`);
  await ins(w);   // the legitimate row is accepted
  assert.equal((await w.svc("select count(*)::int c from public.slack_outbox"))[0].c, 1);
});

test("the database refuses broadcasts, channel links, the source channel id, unknown mentions, empty and oversized bodies", async () => {
  const w = await world();
  for (const [body, re] of [["<!channel> hi", /outbox_no_broadcast/], ["<!here>", /outbox_no_broadcast/], ["hi @channel", /outbox_no_broadcast/], ["@here", /outbox_no_broadcast/], ["<#C0CN3CL9Y1Z>", /outbox_no_channel_ref/],
    [`see ${SRC}`, /outbox_no_channel_ref/], ["<@U0RANDOM999> hi", /outbox_mentions_approvers_only/], ["", /check/], ["x".repeat(3501), /check/]])
    await rejects(ins(w, { body }), re);
  await ins(w, { body: "<@U0B2DH0MZ2A> <@U0C3CJ4NT52> fine" });
});

test("a row can only reply inside a known digest thread (wrong thread, unknown digest, wrong channel for the thread)", async () => {
  const w = await world();
  await rejects(ins(w, { thread_ts: "1800000009.000900" }), /known digest thread/);
  await rejects(ins(w, { digest: "MBD-2027-02-20270101" }), /foreign key|known digest/);
});

test("december-2026 is protected: nothing can be queued for a digest attached to it", async () => {
  const w = await world();
  await w.db.exec("alter table public.newsletter_stories disable trigger stories_lock");
  await w.db.exec("insert into public.newsletter_editions (title, slug, month, year, status) values ('Dec','december-2026',12,2026,'draft')");
  await w.db.exec(`update public.slack_digests set edition_id = (select id from public.newsletter_editions where slug='december-2026')`);
  await rejects(ins(w), /december-2026 is protected/);
});

test("signed-in admins and editors can read the outbox but never write it; anon sees nothing", async () => {
  const w = await world(); await ins(w);
  assert.equal((await asRole(w, "authenticated", w.admin.userId, "select count(*)::int c from public.slack_outbox"))[0].c, 1);
  assert.equal((await asRole(w, "authenticated", w.editor.userId, "select count(*)::int c from public.slack_outbox"))[0].c, 1);
  for (const u of [w.admin.userId, w.editor.userId]) {
    await rejects(asRole(w, "authenticated", u, `insert into public.slack_outbox (kind, dedupe_key, digest_id, channel_id, thread_ts, body) values ('missing_info_request','z','${DIGEST}','${CH}','${TS}','b')`), /permission denied/);
    await rejects(asRole(w, "authenticated", u, "update public.slack_outbox set status='cancelled'"), /permission denied/);
    await rejects(asRole(w, "authenticated", u, "delete from public.slack_outbox"), /permission denied/);
  }
  await rejects(asRole(w, "anon", null, "select * from public.slack_outbox"), /permission denied/);
});

test("the five outbox functions cannot be executed by anon or any signed-in user", async () => {
  const w = await world();
  const calls = ["select public.ensure_requests('x')", "select public.enqueue_outbox('{}')", "select public.claim_outbox(1)", `select public.mark_outbox_sent('${crypto.randomUUID()}','1800000000.000100')`, `select public.mark_outbox_failed('${crypto.randomUUID()}','x',false)`];
  for (const c of calls) { await rejects(asRole(w, "anon", null, c), /permission denied/); await rejects(asRole(w, "authenticated", w.admin.userId, c), /permission denied/); }
});

test("content and addressing are immutable; only valid status transitions; rows are never deleted", async () => {
  const w = await world(); await w.enq();
  await rejects(w.svc("update public.slack_outbox set body='changed'"), /immutable/);
  await rejects(w.svc("update public.slack_outbox set thread_ts='1800000009.000900'"), /immutable/);
  await rejects(w.svc("update public.slack_outbox set status='sent', slack_ts='1800000002.000100', sent_at=now()"), /invalid outbox transition/);   // queued -> sent skips 'sending'
  await rejects(w.svc("delete from public.slack_outbox"), /never deleted/);
  await w.svc("update public.slack_outbox set status='cancelled'");
  await rejects(w.svc("update public.slack_outbox set status='queued'"), /invalid outbox transition/);   // a cancelled row stays cancelled
});

test("enqueue takes the channel and thread from the stored digest, ignores caller-supplied addressing, and is idempotent", async () => {
  const w = await world();
  const a = await w.enq({ channel_id: SRC, thread_ts: "1800000009.000900" });   // extra fields are simply not read
  assert.equal(a.status, "queued");
  const row = (await w.svc("select channel_id, thread_ts, status, attempts from public.slack_outbox"))[0];
  assert.deepEqual({ ...row }, { channel_id: CH, thread_ts: TS, status: "queued", attempts: 0 });
  assert.equal((await w.enq()).status, "duplicate");
  assert.equal((await w.svc("select count(*)::int c from public.slack_outbox"))[0].c, 1);
  await rejects(w.enq({ digest_id: "MBD-2027-02-20270101", dedupe_key: "k2" }), /not drafted/);
  await rejects(w.enq({ kind: "other_kind", dedupe_key: "k3" }), /check/);
});

test("per-digest flood limit: at most 10 unsent messages", async () => {
  const w = await world();
  for (let i = 0; i < 10; i++) await w.enq({ dedupe_key: `f${i}` });
  await rejects(w.enq({ dedupe_key: "f10" }), /too many unsent/);
});

test("claim: nothing is handed out while the kill switch is off; then rows are claimed once, never twice", async () => {
  const w = await world(); await w.enq({ dedupe_key: "a" }); await w.enq({ dedupe_key: "b" });
  const claim = (n = 5, at = null) => w.svc("select public.claim_outbox($1, coalesce($2::timestamptz, now())) as r", [n, at]).then((r) => r[0].r);
  assert.deepEqual(await claim(), [], "kill switch off");
  assert.equal((await w.svc("select count(*)::int c from public.slack_outbox where status='queued'"))[0].c, 2);
  await w.db.exec("update public.automation_settings set notifications_enabled = true");
  const first = await claim(1), second = await claim(5);
  assert.equal(first.length, 1); assert.equal(second.length, 1);
  assert.notEqual(first[0].id, second[0].id, "overlapping runs never receive the same row");
  assert.deepEqual(await claim(), []);
  assert.equal(first[0].attempts, 1);
  assert.ok(!("body" in {}) && typeof first[0].body === "string");
});

test("mark_sent records the Slack timestamp once, flips linked requests to 'sent', and a second mark fails", async () => {
  const w = await world();
  await w.db.exec("update public.automation_settings set notifications_enabled = true");
  const ed = (await w.db.query("insert into public.newsletter_editions (title, slug, month, year, status) values ('J','january-2027',1,2027,'draft') returning id")).rows[0].id;
  const req = (await w.db.query("insert into public.missing_content_requests (edition_id, request_description, requested_from, digest_id, request_status) values ($1,'d','U1',$2,'pending') returning id", [ed, DIGEST])).rows[0].id;
  await w.enq({ request_ids: [req] });
  assert.ok((await w.svc("select outbox_id from public.missing_content_requests"))[0].outbox_id, "request linked to the message");
  const [c] = (await w.svc("select public.claim_outbox(5) as r"))[0].r;
  await w.svc("select public.mark_outbox_sent($1::uuid, '1800000002.000100')", [c.id]);
  const r = (await w.svc("select request_status, slack_channel_id, slack_thread_ts from public.missing_content_requests"))[0];
  assert.deepEqual({ ...r }, { request_status: "sent", slack_channel_id: CH, slack_thread_ts: TS });
  await rejects(w.svc("select public.mark_outbox_sent($1::uuid, '1800000003.000100')", [c.id]), /not in sending state/);
  await w.enq({ dedupe_key: "other" });
  const [c2] = (await w.svc("select public.claim_outbox(5) as r"))[0].r;
  await rejects(w.svc("select public.mark_outbox_sent($1::uuid, '1800000002.000100')", [c2.id]), /unique|duplicate/);   // a Slack ts can be recorded once
});

test("mark_failed: a retry waits for next_attempt_at, stops after 5 attempts, a non-retry is final, codes are normalised", async () => {
  const w = await world(); await w.enq();
  await w.db.exec("update public.automation_settings set notifications_enabled = true");
  const t0 = new Date("2030-01-01T00:00:00Z");
  const at = (m) => new Date(t0.getTime() + m * 60_000).toISOString();
  const claim = (m) => w.svc("select public.claim_outbox(5, $1::timestamptz) as r", [at(m)]).then((r) => r[0].r);
  let [c] = await claim(0);
  await w.svc("select public.mark_outbox_failed($1::uuid, 'ratelimited', true, 120, $2::timestamptz)", [c.id, at(0)]);
  assert.deepEqual(await claim(1), [], "not yet due (120 s)");
  [c] = await claim(3); assert.equal(c.attempts, 2);
  await w.svc("select public.mark_outbox_failed($1::uuid, 'Bad Code <x>', true, 1, $2::timestamptz)", [c.id, at(3)]);
  assert.equal((await w.svc("select last_error_code c from public.slack_outbox"))[0].c, "unknown");
  for (let m = 10, k = 3; k < 5; m += 10, k++) { [c] = await claim(m); await w.svc("select public.mark_outbox_failed($1::uuid, 'ratelimited', true, 1, $2::timestamptz)", [c.id, at(m)]); }
  [c] = await claim(60); assert.equal(c.attempts, 5);
  const r = (await w.svc("select public.mark_outbox_failed($1::uuid, 'ratelimited', true, 1, $2::timestamptz) as r", [c.id, at(60)]))[0].r;
  assert.equal(r.status, "failed", "after 5 attempts a retry is refused");
  assert.deepEqual(await claim(500), []);
});

test("a message stuck in 'sending' is NEVER re-sent: it is failed as ambiguous", async () => {
  const w = await world(); await w.enq();
  await w.db.exec("update public.automation_settings set notifications_enabled = true");
  const t0 = new Date("2030-01-01T00:00:00Z");
  const [c] = (await w.svc("select public.claim_outbox(5, $1::timestamptz) as r", [t0.toISOString()]))[0].r;   // worker 'crashes' here, after claiming
  const later = new Date(t0.getTime() + 11 * 60_000).toISOString();
  assert.deepEqual((await w.svc("select public.claim_outbox(5, $1::timestamptz) as r", [later]))[0].r, []);
  const row = (await w.svc("select status, last_error_code from public.slack_outbox where id=$1", [c.id]))[0];
  assert.deepEqual({ ...row }, { status: "failed", last_error_code: "ambiguous_send" });
});

test("settings guard: a dashboard admin cannot change environment, approvers, newsletter channel or turn notifications ON; they can turn them OFF; other settings still work", async () => {
  const w = await world(); const A = (sql) => asRole(w, "authenticated", w.admin.userId, sql);
  await rejects(A("update public.automation_settings set environment='staging'"), /only be changed by the service role/);
  await rejects(A("update public.automation_settings set admin_slack_ids = array['U0ATTACKER1']::text[]"), /only be changed by the service role/);
  await rejects(A("update public.automation_settings set admin_slack_ids = array_append(admin_slack_ids, 'U0ATTACKER1')"), /only be changed by the service role/);
  await rejects(A("update public.automation_settings set newsletter_channel_id = 'C04RK5MMX18'"), /only be changed by the service role/);
  await rejects(A("update public.automation_settings set notifications_enabled = true"), /only be changed by the service role/);
  await A("update public.automation_settings set dry_run = true");                        // Phase 5: dry run may be switched ON (safer) or left as is; turning it OFF is covered in phase5-step1-db.test.mjs
  await w.svc("update public.automation_settings set notifications_enabled = true");     // service role may enable
  await A("update public.automation_settings set notifications_enabled = false");        // an admin may always switch OFF
  assert.equal((await w.svc("select notifications_enabled n from public.automation_settings"))[0].n, false);
  await w.svc("update public.automation_settings set environment='staging'");            // service role may set environment
  assert.equal((await w.svc("select environment e from public.automation_settings"))[0].e, "staging");
});

test("sample isolation, PRODUCTION: sample data (year >= 2090) cannot exist; real editions are fine", async () => {
  const w = await world();
  await rejects(w.db.exec("insert into public.newsletter_editions (title, slug, month, year, status) values ('S','january-2099',1,2099,'draft')"), /not allowed in the production database/);
  await rejects(w.db.exec(`insert into public.slack_digests (digest_id, edition_key, channel_id, root_ts, poster_user_id, header) values ('MBD-2099-01-20990101','2099-01','${CH}','1800000005.000100','U0ARV4NN000','{}')`), /not allowed in the production database/);
  await w.db.exec("insert into public.newsletter_editions (title, slug, month, year, status) values ('J','january-2027',1,2027,'draft')");
  await rejects(w.db.exec("update public.newsletter_editions set year = 2099 where slug='january-2027'"), /not allowed in the production database/);
  assert.equal((await w.db.query("select is_sample from public.newsletter_editions where slug='january-2027'")).rows[0].is_sample, false);
});

test("sample isolation, STAGING: only samples exist, they are labelled, and can never be published; real editions are refused", async () => {
  const w = await world();
  await w.db.exec("update public.automation_settings set environment='staging'");
  await rejects(w.db.exec("insert into public.newsletter_editions (title, slug, month, year, status) values ('J','january-2027',1,2027,'draft')"), /not allowed in a staging database/);
  await rejects(w.db.exec(`insert into public.slack_digests (digest_id, edition_key, channel_id, root_ts, poster_user_id, header) values ('MBD-2027-02-20270201','2027-02','${CH}','1800000005.000100','U0ARV4NN000','{}')`), /not allowed in a staging database/);
  await w.db.exec("insert into public.newsletter_editions (title, slug, month, year, status) values ('Matcha at Mesa — January 2099','january-2099',1,2099,'draft')");
  const e = (await w.db.query("select title, is_sample from public.newsletter_editions where slug='january-2099'")).rows[0];
  assert.deepEqual({ ...e }, { title: "[SAMPLE] Matcha at Mesa — January 2099", is_sample: true });
  await rejects(w.db.exec("insert into public.newsletter_editions (title, slug, month, year, status, published_at) values ('P','february-2099',2,2099,'published', now())"), /sample edition can never be published/);
  await rejects(w.db.exec("update public.newsletter_editions set status='published' where slug='january-2099'"), /./);
  assert.equal((await w.db.query("select count(*)::int c from public.newsletter_editions where status='published'")).rows[0].c, 0);
});

// REGRESSION (found in Phase 2): the sample/environment guard triggers call a function clients cannot execute. They must be SECURITY
// DEFINER, otherwise a dashboard admin (or the service role) inserting an edition would fail with "permission denied".
test("a signed-in admin and the service role can still create editions and digests after 3d (the guard triggers run as definer)", async () => {
  const w = await world();
  const ed = await asRole(w, "authenticated", w.admin.userId, "insert into public.newsletter_editions (title, slug, month, year, status) values ('Admin made','february-2030',2,2030,'draft') returning id");
  assert.ok(ed[0].id);
  const ed2 = await w.svc("insert into public.newsletter_editions (title, slug, month, year, status) values ('Service made','march-2030',3,2030,'draft') returning id");
  assert.ok(ed2[0].id);
  await asRole(w, "authenticated", w.admin.userId, "update public.newsletter_editions set tagline='x' where slug='february-2030'");
  await rejects(asRole(w, "authenticated", w.admin.userId, "insert into public.newsletter_editions (title, slug, month, year, status) values ('S','jan-2099',1,2099,'draft')"), /not allowed in the production database/);
});
