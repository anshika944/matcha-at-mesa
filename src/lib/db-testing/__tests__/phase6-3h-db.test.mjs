// Phase 6, migration 3h: the source-channel policy and the draft-sharing workflow, in the combined 3a..3h state.
// PGlite only. Nothing here touches Supabase, Slack, Anthropic or the network. Editions are sample editions (years 2090 and later).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { freshDb, as, addAdmin } from "../harness.mjs";

const NEWS = "C0CN3CL9Y1Z", SRC = "C04RK5MMX18", ANSHIKA = "U0C3CJ4NT52";
const ALL = ["m1", "m2", "p3a", "p3b", "p3d", "p3e", "p3f", "p3g", "p3h"];
const sqlFile = (f) => fs.readFileSync(new URL(`../../../../supabase/proposed/${f}`, import.meta.url), "utf8");
const svcOn = (db) => async (q, p = []) => { await db.exec("set role service_role"); try { return (await db.query(q, p)).rows; } finally { await db.exec("reset role"); } };
const fails = async (p, re) => assert.rejects(p, (e) => re.test(String(e.message)));
let seq = 0;

async function world({ collector = true } = {}) {
  const db = await freshDb(ALL, { sample: true });
  const svc = svcOn(db);
  const adm = await addAdmin(db, { role: "admin", slack: ANSHIKA, name: "Anshika" });
  const editor = await addAdmin(db, { role: "editor", slack: null, name: "Editor" });
  seq++;
  const year = 2090 + (seq % 11), slug = `march-${year}`, digestId = `MBD-${year}-03-${year}0301`, root = `179${String(seq).padStart(7, "0")}.000100`;
  const ed = (await svc("insert into public.newsletter_editions (title, slug, month, year, status) values ($1,$2,3,$3,'draft') returning id", [`T ${slug}`, slug, year]))[0];
  const poster = collector ? "COLLECTOR" : "U0ARV4NN000";
  await svc(`insert into public.slack_digests (digest_id, edition_key, edition_id, channel_id, root_ts, poster_user_id, poster_app_id, header, ingest_status)
             values ($1,$2,$3,$4,$5,$6,$7,'{}'::jsonb,'drafted')`, [digestId, `${year}-03`, ed.id, NEWS, root, poster, collector ? null : "A08SF47R6P4"]);
  const enqueue = (o) => svc("select public.enqueue_outbox($1::jsonb) as r", [JSON.stringify({ digest_id: digestId, ...o })]);
  const insertOutbox = (o) => svc("insert into public.slack_outbox (kind, dedupe_key, digest_id, channel_id, thread_ts, body) values ($1,$2,$3,$4,$5,$6)",
    [o.kind, o.key, digestId, o.channel ?? NEWS, o.thread ?? null, o.body ?? "[STAGING TEST] hello"]);
  const asU = (u, q, p = []) => as(db, "authenticated", u.userId, (d) => d.query(q, p));
  const asAnon = (q, p = []) => as(db, "anon", null, (d) => d.query(q, p));
  /** A story, an item and a Slack source for the digest, so source changes can be recorded. */
  async function addSource() {
    const dg = (await svc("select id from public.slack_digests where digest_id=$1", [digestId]))[0];
    const sec = (await svc("select id from public.newsletter_sections where edition_id=$1 and section_key='news'", [ed.id]))[0];
    const st = (await svc(`insert into public.newsletter_stories (edition_id, section_id, story_type, headline, source_type, editorial_status, display_order)
      values ($1,$2,'news','Synthetic story','slack','draft',1) returning id`, [ed.id, sec.id]))[0];
    const it = (await svc(`insert into public.digest_items (digest_row_id, ref, section_key, summary_ai, parsed, processing_status, story_id)
      values ($1,$2,'news','Synthetic summary','{}'::jsonb,'drafted',$3) returning id`, [dg.id, `${year}-03-001`, st.id]))[0];
    const key = `slack:${SRC}:179${String(seq).padStart(7, "0")}.000200`;
    const src = (await svc(`insert into public.digest_item_sources (item_id, source_key, source_kind, slack_channel_id, message_ts, text_verbatim)
      values ($1,$2,'slack',$3,$4,'Synthetic source text for the test') returning id`, [it.id, key, SRC, key.split(":")[2]]))[0];
    return { key, id: src.id, storyId: st.id };
  }
  return { db, svc, adm, editor, ed, year, slug, digestId, root, enqueue, insertOutbox, asU, asAnon, addSource };
}

const SHARE = { kind: "draft_shared", dedupe_key: "draft_shared:X", body: "[STAGING TEST] draft is ready" };

test("3h: a collector digest starts pending and a routine digest does not", async () => {
  const w = await world();
  const r = (await w.svc("select collected_by, thread_pending from public.slack_digests where digest_id=$1", [w.digestId]))[0];
  assert.deepEqual(r, { collected_by: "collector", thread_pending: true });
  const w2 = await world({ collector: false });
  const r2 = (await w2.svc("select collected_by, thread_pending from public.slack_digests where digest_id=$1", [w2.digestId]))[0];
  assert.deepEqual(r2, { collected_by: "routine", thread_pending: false });
});

test("3h: a collector digest cannot live outside the newsletter channel", async () => {
  const w = await world();
  await fails(w.svc("update public.slack_digests set channel_id=$1 where digest_id=$2", [SRC, w.digestId]), /collector_in_newsletter|channel/i);
});

test("3h: draft_shared is a top-level message, once, and only while the digest is pending", async () => {
  const w = await world();
  const r = (await w.enqueue(SHARE))[0].r;
  assert.equal(r.status, "queued");
  const row = (await w.svc("select thread_ts, channel_id from public.slack_outbox where digest_id=$1", [w.digestId]))[0];
  assert.equal(row.thread_ts, null);
  assert.equal(row.channel_id, NEWS);
});

test("3h: a second draft_shared row for the same digest is refused", async () => {
  const w = await world();
  await w.enqueue(SHARE);
  await fails(w.enqueue({ ...SHARE, dedupe_key: "draft_shared:Y" }), /duplicate|unique|outbox_one_draft_share/i);
});

test("3h: follow-up kinds are refused while the digest thread is pending", async () => {
  const w = await world();
  for (const kind of ["missing_info_request", "draft_revised", "approval_request", "publication_confirmation"]) {
    await fails(w.enqueue({ kind, dedupe_key: `${kind}:1`, body: "[STAGING TEST] x" }), /shared in #newsletter-pg|before other messages/i);
  }
});

test("3h: sending draft_shared adopts its timestamp as the digest thread, and then follow-ups reply inside it", async () => {
  const w = await world();
  const id = (await w.enqueue(SHARE))[0].r.outbox_id;
  await w.svc("update public.automation_settings set notifications_enabled = true");
  await w.svc("select public.claim_outbox(1, now())");
  const ts = "1790000999.000300";
  await w.svc("select public.mark_outbox_sent($1, $2, now())", [id, ts]);
  const dg = (await w.svc("select root_ts, thread_pending from public.slack_digests where digest_id=$1", [w.digestId]))[0];
  assert.deepEqual(dg, { root_ts: ts, thread_pending: false });
  const f = (await w.enqueue({ kind: "draft_revised", dedupe_key: "draft_revised:1", body: "[STAGING TEST] revised" }))[0].r;
  assert.equal(f.status, "queued");
  assert.equal((await w.svc("select thread_ts from public.slack_outbox where id=$1", [f.outbox_id]))[0].thread_ts, ts);
  // a second draft_shared is no longer possible
  await fails(w.insertOutbox({ kind: "draft_shared", key: "draft_shared:Z" }), /once|pending|unique/i);
});

test("3h: the source channel is refused as an outbox target and inside any message body", async () => {
  const w = await world();
  await fails(w.insertOutbox({ kind: "draft_shared", key: "a", channel: SRC }), /newsletter channel|outbox_only_newsletter_channel|check/i);
  await fails(w.enqueue({ ...SHARE, dedupe_key: "b", body: `see ${SRC}` }), /outbox_no_channel_ref|check/i);
  await fails(w.enqueue({ ...SHARE, dedupe_key: "c", body: "hi <!channel>" }), /outbox_no_broadcast|check/i);
  await fails(w.enqueue({ ...SHARE, dedupe_key: "d", body: "hi <@U0SOMEONEELSE>" }), /outbox_mentions_approvers_only|check/i);
  await fails(w.enqueue({ ...SHARE, dedupe_key: "e", body: "see <#C0CN3CL9Y1Z>" }), /outbox_no_channel_ref|check/i);
});

test("3h: an unknown kind is refused, and a draft_shared row with a thread is refused", async () => {
  const w = await world();
  await fails(w.enqueue({ kind: "newsletter_post", dedupe_key: "k", body: "x" }), /kind_check|check|shared in #newsletter-pg/i);
  await fails(w.insertOutbox({ kind: "draft_shared", key: "t", thread: w.root }), /outbox_thread_rule|once|check/i);
  await fails(w.insertOutbox({ kind: "missing_info_request", key: "m", thread: null }), /outbox_thread_rule|null|check|shared in #newsletter-pg/i);
});

test("3h: record_source_change validates its input and is idempotent", async () => {
  const w = await world();
  const s = await w.addSource();
  const call = (st, h) => w.svc("select public.record_source_change($1,$2,$3) as r", [s.key, st, h ?? null]).then((r) => r[0].r);
  await fails(call("gone"), /state must be/i);
  await fails(call("edited"), /hash/i);
  await fails(call("edited", "abc"), /hash/i);
  assert.equal((await w.svc("select public.record_source_change('slack:nope','deleted',null) as r"))[0].r.result, "unknown_source");
  assert.equal((await call("current")).result, "unchanged");
  const hash = "a".repeat(64);
  assert.equal((await call("edited", hash)).result, "recorded");
  assert.equal((await call("edited", hash)).result, "unchanged");
  assert.equal((await call("deleted")).result, "recorded");
  assert.equal((await call("deleted")).result, "unchanged");
  // a deleted message stays deleted, even if a later check says edited or current
  assert.equal((await call("edited", "b".repeat(64))).result, "unchanged");
  assert.equal((await call("current")).result, "unchanged");
  assert.equal((await w.svc("select source_state from public.digest_item_sources where id=$1", [s.id]))[0].source_state, "deleted");
  const audit = (await w.svc("select action from public.admin_audit_log where story_id=$1 order by created_at", [s.storyId])).map((r) => r.action);
  assert.deepEqual(audit.filter((a) => a.startsWith("source_")), ["source_edited", "source_deleted"]);
});

test("3h: only the service role can record a source change; signed-in users and anon cannot", async () => {
  const w = await world();
  const s = await w.addSource();
  await fails(w.asU(w.adm, "select public.record_source_change($1,'deleted',null)", [s.key]), /permission denied/i);
  await fails(w.asAnon("select public.record_source_change($1,'deleted',null)", [s.key]), /permission denied/i);
  await fails(w.asAnon("select public.digest_workflow_facts($1)", [w.digestId]), /permission denied/i);
});

test("3h: a changed source blocks the edition until a full admin acknowledges it; an editor cannot", async () => {
  const w = await world();
  const s = await w.addSource();
  const blockers = async () => (await w.svc("select public.edition_blockers($1) as b", [w.ed.id]))[0].b.filter((b) => /edited or deleted/.test(b));
  assert.equal((await blockers()).length, 0);
  await w.svc("select public.record_source_change($1,'deleted',null)", [s.key]);
  assert.equal((await blockers()).length, 1);
  await fails(w.asU(w.editor, "select public.acknowledge_source_change($1,'seen')", [s.id]), /only a signed-in admin/i);
  await fails(w.asU(w.adm, "select public.acknowledge_source_change($1,'<b>x</b>')", [s.id]), /plain text/i);
  await w.asU(w.adm, "select public.acknowledge_source_change($1,'reviewed')", [s.id]);
  assert.equal((await blockers()).length, 0);
  await fails(w.asU(w.adm, "select public.acknowledge_source_change($1,'again')", [s.id]), /already reviewed/i);
});

test("3h: digest_workflow_facts returns counts and labels only", async () => {
  const w = await world();
  await w.addSource();
  const f = (await w.svc("select public.digest_workflow_facts($1) as f", [w.digestId]))[0].f;
  assert.equal(f.thread_pending, true);
  assert.equal(f.slug, w.slug);
  assert.equal(typeof f.blockers, "number");
  assert.equal(f.sections.length, 4);
  const text = JSON.stringify(f);
  assert.ok(!text.includes("Synthetic source text"), "no source text in the facts");
  assert.equal((await w.svc("select public.digest_workflow_facts('MBD-nope') as f"))[0].f, null);
});

test("3h rollback: with data it refuses without the confirm flag, then backs up and restores the 3g schema", async () => {
  const w = await world();
  const id = (await w.enqueue(SHARE))[0].r.outbox_id;
  assert.ok(id);
  const s = await w.addSource();
  await w.svc("select public.record_source_change($1,'deleted',null)", [s.key]);
  const down = sqlFile("down_3h_rollback.sql");
  await fails(w.db.exec(down), /backup|confirm/i);
  await w.db.exec("rollback").catch(() => {});
  await w.db.exec("set app.confirm_backup = 'yes'");
  await w.db.exec(down);
  const t = async (q) => (await w.db.query(q)).rows;
  assert.equal((await t("select count(*)::int n from public.rollback_3h_outbox_backup"))[0].n, 1);
  assert.equal((await t("select count(*)::int n from public.rollback_3h_source_backup"))[0].n >= 1, true);
  assert.equal((await t("select count(*)::int n from information_schema.columns where table_name='slack_digests' and column_name in ('collected_by','thread_pending')"))[0].n, 0);
  assert.equal((await t("select count(*)::int n from information_schema.routines where routine_name in ('record_source_change','acknowledge_source_change','edition_source_changes','digest_workflow_facts')"))[0].n, 0);
  const kinds = (await t("select pg_get_constraintdef(oid) d from pg_constraint where conname='slack_outbox_kind_check'"))[0].d;
  assert.ok(!/draft_shared/.test(kinds));
});

test("3h preflight and verify: expected values, and verify detects tampering", async () => {
  const db = await freshDb(ALL.slice(0, -1), { sample: true });
  const stmts = sqlFile("preflight_3h_readonly.sql").split(/;\s*\n/).map((x) => x.replace(/^(\s*--.*\n)+/g, "").trim()).filter((x) => /^select/i.test(x));
  assert.equal(stmts.length, 5);
  const out = []; for (const s of stmts) { const v = Object.values((await db.query(s)).rows[0])[0]; out.push(typeof v === "boolean" ? v : Number(v)); }
  assert.deepEqual(out, [true, 0, 0, 0, 1]);
  await db.exec(sqlFile("20261225000003h_source_channel_and_draft_workflow.sql"));
  assert.ok(Number(Object.values((await db.query(stmts[1])).rows[0])[0]) > 0, "check 2 detects an already-applied 3h");
  const bad = async () => (await db.query(sqlFile("verify_after_3h.sql").replace(/^--.*$/gm, ""))).rows.filter((r) => r.ok !== true && !/December/.test(r.check)).map((r) => r.check);
  assert.deepEqual(await bad(), []);
  await db.exec("grant execute on function public.record_source_change(text,text,text) to authenticated");
  assert.ok((await bad()).some((c) => /anon and signed-in/.test(c)));
  await db.exec("revoke execute on function public.record_source_change(text,text,text) from authenticated; update public.slack_channels set access_method='connector_digest' where slack_channel_id='C04RK5MMX18'");
  assert.ok((await bad()).some((c) => /source channel/.test(c)));
});

test("3h: earlier migrations and rollbacks are unchanged and the 3h files are pinned", async () => {
  const crypto = await import("node:crypto");
  const h = (f) => crypto.createHash("sha256").update(sqlFile(f).replace(/\r\n/g, "\n")).digest("hex").slice(0, 16);
  assert.deepEqual(
    ["20261216000003a_digest_ingestion_additive.sql", "20261216000003b_content_invalidation_and_rollback.sql", "20261216000003c_drop_redundant_channel_columns.sql", "20261221000003d_automation_outbox.sql",
      "20261222000003e_clarifications_and_revisions.sql", "20261223000003f_attestations_gates_reconciliation.sql", "20261224000003g_consent_binding_and_reconcile_controls.sql", "down_3a_3b_3c_rollback.sql"].map(h),
    ["a95f32293295dd42", "6d9ee9379fcc6b18", "a29b935f04e5ac0c", "20e70e04e31de040", "7b01905ae97060e9", "d7f5a1fa5c5021f2", "a39a93d0ff16ad55", "d4c8a3edeed0f178"]);
  assert.deepEqual(["20261225000003h_source_channel_and_draft_workflow.sql", "down_3h_rollback.sql"].map(h), ["ffcfed264eb76de0", "58dfe6d6ee457309"]);
});
