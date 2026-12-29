// Phase 5, Step 1 regression tests (H1, M1, M9, L2, L4, L5) for the proposed migrations 3d and 3e.
// PGlite only: an in-process Postgres with the real migrations. Nothing here touches Supabase, Slack, Anthropic or the network.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import crypto from "node:crypto";
import { freshDb, as, addAdmin, sampleSlot } from "../harness.mjs";

const CH = "C0CN3CL9Y1Z", ANSHIKA = "U0C3CJ4NT52", SRC = "C04RK5MMX18";
const GUARD = /can only be changed by the service role/;
const root = new URL("../../../../supabase/proposed/", import.meta.url);
const sha16 = (f) => crypto.createHash("sha256").update(fs.readFileSync(new URL(f, root), "utf8").replace(/\r\n/g, "\n")).digest("hex").slice(0, 16);

const svcOn = (db) => async (q, p = []) => { await db.exec("set role service_role"); try { return (await db.query(q, p)).rows; } finally { await db.exec("reset role"); } };
const asAdmin = (db, a, q, p = []) => as(db, "authenticated", a.userId, async (d) => d.query(q, p));

// ═════════════════════════ the files that must NOT change ═════════════════════════
test("3a, 3b and 3c are byte-identical to the reviewed baseline (commit c7b3a1e)", () => {
  assert.equal(sha16("20261216000003a_digest_ingestion_additive.sql"), "a95f32293295dd42");
  assert.equal(sha16("20261216000003b_content_invalidation_and_rollback.sql"), "6d9ee9379fcc6b18");
  assert.equal(sha16("20261216000003c_drop_redundant_channel_columns.sql"), "a29b935f04e5ac0c");
});

// ═════════════════════════ H1: 3c and 3d can coexist ═════════════════════════
test("H1: with 3c applied (columns dropped) the settings guard still works: allowed changes succeed, protected ones are refused", async () => {
  const db = await freshDb(["m1", "m2", "p3a", "p3b", "p3c", "p3d", "p3e"]);
  const adm = await addAdmin(db, { role: "admin", slack: ANSHIKA, name: "Anshika" });
  const cols = (await db.query("select column_name from information_schema.columns where table_name='automation_settings'")).rows.map((r) => r.column_name);
  assert.ok(!cols.includes("request_channel_id") && !cols.includes("approval_channel_id"), "3c really dropped the columns");
  await asAdmin(db, adm, "update public.automation_settings set dry_run = true");   // used to fail with: record "new" has no field "request_channel_id"
  await assert.rejects(asAdmin(db, adm, "update public.automation_settings set admin_slack_ids = array['U0ATTACKER1']::text[]"), GUARD);
  await assert.rejects(asAdmin(db, adm, "update public.automation_settings set environment = 'staging'"), GUARD);
  await assert.rejects(asAdmin(db, adm, "update public.automation_settings set newsletter_channel_id = '" + SRC + "'"), GUARD);
  await assert.rejects(asAdmin(db, adm, "update public.automation_settings set notifications_enabled = true"), GUARD);
});

test("H1: without 3c (the live shape) the old channel columns are still protected from dashboard admins", async () => {
  const db = await freshDb(["m1", "m2", "p3a", "p3b", "p3d"]);
  const adm = await addAdmin(db, { role: "admin", slack: ANSHIKA, name: "Anshika" });
  await assert.rejects(asAdmin(db, adm, "update public.automation_settings set request_channel_id = '" + SRC + "'"), GUARD);
  await assert.rejects(asAdmin(db, adm, "update public.automation_settings set approval_channel_id = '" + SRC + "'"), GUARD);
});

test("H1/M1: a column added to automation_settings later is protected by default (fail closed); the service role may still change it", async () => {
  const db = await freshDb(["m1", "m2", "p3a", "p3b", "p3d"]);
  const adm = await addAdmin(db, { role: "admin", slack: ANSHIKA, name: "Anshika" });
  await db.exec("alter table public.automation_settings add column future_switch boolean not null default false");
  await assert.rejects(asAdmin(db, adm, "update public.automation_settings set future_switch = true"), GUARD);
  await svcOn(db)("update public.automation_settings set future_switch = true");
});

// ═════════════════════════ M1: service-controlled settings ═════════════════════════
test("M1: a full admin cannot change any service-controlled setting; each safer-direction change is allowed", async () => {
  const db = await freshDb(["m1", "m2", "p3a", "p3b", "p3d"]);
  const svc = svcOn(db);
  const adm = await addAdmin(db, { role: "admin", slack: ANSHIKA, name: "Anshika" });
  const get = async () => (await svc("select enabled, dry_run, schedule_cron, timezone, window_mode, approval_expiry_hours, notifications_enabled, environment, admin_slack_ids, newsletter_channel_id from public.automation_settings where id=1"))[0];
  const before = JSON.stringify(await get());
  const refused = [
    "enabled = true", "dry_run = false", "schedule_cron = '* * * * *'", "timezone = 'UTC'", "window_mode = 'previous_calendar_month'",
    "approval_expiry_hours = 720", "approval_expiry_hours = 169", "notifications_enabled = true", "environment = 'local'",
    "admin_slack_ids = '{}'", "newsletter_channel_id = null", "id = 1, enabled = true",
  ];
  for (const set of refused) await assert.rejects(asAdmin(db, adm, `update public.automation_settings set ${set}`), GUARD, set);
  assert.equal(JSON.stringify(await get()), before, "nothing changed");

  // The service role may change everything (this is how enabling is done, by a person with the key).
  await svc("update public.automation_settings set enabled = true, notifications_enabled = true, dry_run = false, approval_expiry_hours = 300");
  // Safer-direction changes by a dashboard admin: allowed.
  await asAdmin(db, adm, "update public.automation_settings set enabled = false");
  await asAdmin(db, adm, "update public.automation_settings set dry_run = true");
  await asAdmin(db, adm, "update public.automation_settings set notifications_enabled = false");
  await asAdmin(db, adm, "update public.automation_settings set approval_expiry_hours = 24");
  const after = await get();
  assert.deepEqual([after.enabled, after.dry_run, after.notifications_enabled, after.approval_expiry_hours], [false, true, false, 24]);
  // updated_at moves with any allowed change and is never itself a reason to refuse.
  assert.ok((await svc("select updated_at from public.automation_settings"))[0].updated_at);
});

test("M1: an editor and anon cannot change settings at all (row level security), and nobody on the dashboard can insert or delete the row", async () => {
  const db = await freshDb(["m1", "m2", "p3a", "p3b", "p3d"]);
  const svc = svcOn(db);
  const editor = await addAdmin(db, { role: "editor", slack: null, name: "Editor" });
  const adm = await addAdmin(db, { role: "admin", slack: ANSHIKA, name: "Anshika" });
  await svc("update public.automation_settings set dry_run = false");
  const r = await asAdmin(db, editor, "update public.automation_settings set dry_run = true");
  assert.equal(r.affectedRows, 0);
  assert.equal((await svc("select dry_run from public.automation_settings"))[0].dry_run, false);
  await assert.rejects(as(db, "anon", null, (d) => d.query("update public.automation_settings set dry_run = true")), /permission denied/);
  await assert.rejects(asAdmin(db, adm, "insert into public.automation_settings (id) values (2)"));
  await assert.rejects(asAdmin(db, adm, "delete from public.automation_settings"), /permission denied/);
  assert.equal((await svc("select count(*)::int c from public.automation_settings"))[0].c, 1);
});

// ═════════════════════════ 3e worlds ═════════════════════════
async function world3e() {
  const db = await freshDb(["m1", "m2", "p3a", "p3b", "p3d", "p3e"], { sample: true });
  const svc = svcOn(db);
  const adm = await addAdmin(db, { role: "admin", slack: ANSHIKA, name: "Anshika" });
  let n = 0;
  async function mk({ fields = ["publisher"], edStatus = "draft", december = false } = {}) {
    n++;
    const { year, mo, mm, slug } = sampleSlot(n);
    const ed = (await svc("insert into public.newsletter_editions (title, slug, month, year, status) values ($1,$2,$4,$3,'draft') returning id", [`T ${slug}`, slug, year, mo]))[0];
    const sec = (await svc("select id from public.newsletter_sections where edition_id=$1 and section_key='news'", [ed.id]))[0].id;
    const st = (await svc(`insert into public.newsletter_stories (edition_id, section_id, story_type, headline, short_description, full_content, source_type, editorial_status, content_origin, display_order, missing_info)
      values ($1,$2,'news','Original headline','Original summary text here.','Original body','slack','draft','ai_generated',1,$3) returning id`,
      [ed.id, sec, JSON.stringify(fields.map((f) => ({ field: f, why: "x", origin: "rule" })))]))[0].id;
    const digestId = `MBD-${year}-${mm}-${year}${mm}01`, rootTs = `18${String(n).padStart(8, "0")}.000100`;
    await svc("insert into public.slack_digests (digest_id, edition_key, edition_id, channel_id, root_ts, poster_user_id, poster_app_id, header, ingest_status) values ($1,$2,$3,$4,$5,'U0ARV4NN000','A08SF47R6P4','{}'::jsonb,'drafted')", [digestId, `${year}-${mm}`, ed.id, CH, rootTs]);
    const digestRow = (await svc("select id from public.slack_digests where digest_id=$1", [digestId]))[0].id;
    const ref = `${year}-${mm}-001`, obTs = `1800000001.${String(n).padStart(6, "0")}`;
    await svc("insert into public.digest_items (digest_row_id, ref, section_key, summary_ai, parsed, story_id, processing_status) values ($1,$2,'news','s','{}'::jsonb,$3,'needs_info')", [digestRow, ref, st]);
    const ob = (await svc("insert into public.slack_outbox (kind, dedupe_key, digest_id, channel_id, thread_ts, body) values ('missing_info_request',$1,$2,$3,$4,'x') returning id", [`k${n}`, digestId, CH, rootTs]))[0].id;
    await svc("update public.slack_outbox set status='sending', attempts=1, claimed_at=now() where id=$1", [ob]);
    await svc("update public.slack_outbox set status='sent', slack_ts=$2, sent_at=now() where id=$1", [ob, obTs]);
    const rq = (await svc(`insert into public.missing_content_requests (edition_id, section_id, story_id, request_description, requested_from, fields_needed, digest_id, digest_item_ref, request_key, request_status, outbox_id)
      values ($1,$2,$3,'d','x',$4,$5,$6,$7,'sent',$8) returning id`, [ed.id, sec, st, JSON.stringify(fields.map((f) => ({ field: f, why: "x" }))), digestId, ref, `${digestId}:${ref}`, ob]))[0].id;
    if (edStatus !== "draft") await svc("update public.newsletter_editions set status=$1 where id=$2", [edStatus, ed.id]);
    if (december) {
      await svc("update public.newsletter_editions set slug = 'old-' || $1 where slug='december-2026'", [String(3000 + n)]);
      await svc("update public.newsletter_editions set slug='december-2026' where id=$1", [ed.id]);
    }
    return { edId: ed.id, storyId: st, digestId, root: rootTs, ref, reqId: rq, obTs };
  }
  let msg = 0;
  const mts = () => `1800000${String(100 + ++msg).padStart(3, "0")}.000100`;
  const clar = (w, o = {}) => svc("select public.apply_clarification($1::jsonb) as r", [JSON.stringify({ channel: CH, thread_ts: w.root, message_ts: mts(), user: ANSHIKA, ref: w.ref, field: "publisher", value: "The Example Times", message_at: "2027-01-15T09:00:00Z", ...o })]).then((r) => r[0].r);
  const propose = async (w) => {
    const ids = (await svc("select id from public.request_responses where story_id=$1", [w.storyId])).map((r) => r.id);
    const base = (await svc("select public.story_content_hash($1) h", [w.storyId]))[0].h;
    return (await svc("select public.create_revision_proposal($1::jsonb) r", [JSON.stringify({ story_id: w.storyId, response_ids: ids, base_hash: base, provider: "mock", headline: "New headline", short_description: "New summary.", full_content: "New body", missing: [] })]))[0].r;
  };
  return { db, svc, adm, mk, clar, propose, mts };
}

// ═════════════════════════ M9: foreign keys vs immutability triggers ═════════════════════════
test("M9: every foreign key on story_revisions and admin_audit_log is ON DELETE RESTRICT", async () => {
  const { db } = await world3e();
  const rows = (await db.query(`select conrelid::regclass::text t, conname, confdeltype from pg_constraint where contype='f' and conrelid in ('public.story_revisions'::regclass,'public.admin_audit_log'::regclass)`)).rows;
  assert.ok(rows.length >= 7, `expected the revision and audit foreign keys, saw ${rows.length}`);
  assert.deepEqual(rows.filter((r) => r.confdeltype !== "r"), []);
});

test("M9: deleting a story, edition or admin that has revisions or audit rows is refused cleanly (restrict violation) and nothing is lost", async () => {
  const { db, svc, adm, mk, clar, propose } = await world3e();
  const w = await mk();
  assert.equal((await clar(w)).result, "accepted");
  const p = await propose(w);
  assert.equal(p.result, "proposed");
  await asAdmin(db, adm, "select public.discard_revision($1, 'no thanks')", [p.revision_id]);   // writes a revision decision AND an audit row
  const expectFk = async (sql, params, constraint) => {
    await assert.rejects(svc(sql, params), (e) => {
      assert.equal(e.code, "23001", e.message);   // restrict_violation (RESTRICT reports 23001; NO ACTION would report 23503)
      assert.match(e.constraint ?? "", constraint);
      assert.doesNotMatch(e.message, /never deleted|append-only/, "the refusal comes from the foreign key, not from a trigger raised mid-cascade");
      return true;
    });
  };
  // The story is also referenced by other tables; remove those references first so only the revision/audit rows stand in the way.
  await svc("delete from public.request_responses where story_id=$1", [w.storyId]).catch(() => {});
  await expectFk("delete from public.newsletter_stories where id=$1", [w.storyId], /story_revisions|admin_audit_log|missing_content_requests|digest_items|request_responses/);
  await expectFk("delete from public.newsletter_editions where id=$1", [w.edId], /story_revisions|admin_audit_log|newsletter_stories|missing_content_requests|slack_digests|story_approvals/);
  await expectFk("delete from public.admin_users where id=$1", [adm.adminId], /admin_audit_log|story_revisions/);
  assert.equal((await svc("select count(*)::int c from public.story_revisions"))[0].c, 1);
  assert.equal((await svc("select count(*)::int c from public.admin_audit_log"))[0].c, 1);
  assert.equal((await svc("select count(*)::int c from public.admin_users where id=$1", [adm.adminId]))[0].c, 1);
});

test("M9: the isolated cases name the revision/audit foreign key itself", async () => {
  const { svc, adm, mk } = await world3e();
  const w = await mk();
  // A failed attempt row references only the story and the edition.
  await svc("insert into public.story_revisions (story_id, edition_id, status, input_key, failure_code) values ($1,$2,'failed','k','boom')", [w.storyId, w.edId]);
  await svc("delete from public.missing_content_requests where story_id=$1", [w.storyId]);
  await svc("delete from public.digest_items where story_id=$1", [w.storyId]);
  await assert.rejects(svc("delete from public.newsletter_stories where id=$1", [w.storyId]), (e) => e.code === "23001" && /story_revisions/.test(e.constraint));
  // An audit row references only the admin.
  await svc("insert into public.admin_audit_log (admin_id, action) values ($1, 'revision_discarded')", [adm.adminId]);
  await assert.rejects(svc("delete from public.admin_users where id=$1", [adm.adminId]), (e) => e.code === "23001" && /admin_audit_log/.test(e.constraint));
});

// ═════════════════════════ L2: TRUNCATE ═════════════════════════
test("L2: the service role cannot TRUNCATE the outbox or the audit and revision tables; it can still read and insert", async () => {
  const { db, svc, adm, mk } = await world3e();
  const w = await mk();
  await svc("insert into public.admin_audit_log (admin_id, action) values ($1, 'revision_discarded')", [adm.adminId]);
  for (const t of ["slack_outbox", "admin_audit_log", "story_revisions", "slack_reply_audit"]) {
    assert.equal((await db.query(`select has_table_privilege('service_role', 'public.${t}', 'truncate') p`)).rows[0].p, false, t);
    await assert.rejects(svc(`truncate public.${t}`), /permission denied/, t);
    await svc(`select count(*) from public.${t}`);
  }
  assert.ok((await svc("select count(*)::int c from public.admin_audit_log"))[0].c >= 1, "audit rows survived");
  assert.ok((await svc("select count(*)::int c from public.slack_outbox where id is not null"))[0].c >= 1, "outbox rows survived");
  assert.ok(w.storyId);
});

// ═════════════════════════ L4: apply_clarification error handling ═════════════════════════
test("L4: a malformed 'now' or 'message_at' is handled, never raised", async () => {
  const { svc, mk, clar } = await world3e();
  const w = await mk();
  const bad = await clar(w, { now: "not-a-date" });
  assert.deepEqual([bad.result, bad.reason], ["ignored", "bad_timestamp"]);
  const ok = await clar(w, { message_at: "garbage" });          // message_at is not used by the database, so it can no longer break a call
  assert.equal(ok.result, "accepted");
  assert.equal((await svc("select count(*)::int c from public.request_responses where request_id=$1", [w.reqId]))[0].c, 1);
});

test("L4: two deliveries racing on the same Slack message are audited as ignored (concurrent_duplicate), not raised, and store one answer", async () => {
  const { svc, mk, clar, mts } = await world3e();
  const a = await mk(), b = await mk();
  const ts = mts();
  // Models the race: the other delivery's row is committed after our pre-checks but before our insert. A row for the same
  // (channel, message_ts, field) on another request passes every pre-check (they look at this request) and then hits the unique key.
  await svc(`insert into public.request_responses (request_id, story_id, digest_id, channel_id, thread_ts, message_ts, slack_user_id, field, value)
             values ($1,$2,$3,$4,$5,$6,$7,'publisher','Other')`, [b.reqId, b.storyId, b.digestId, CH, b.root, ts, ANSHIKA]);
  const r = await clar(a, { message_ts: ts });
  assert.deepEqual([r.result, r.reason], ["ignored", "concurrent_duplicate"]);
  assert.equal((await svc("select count(*)::int c from public.request_responses where request_id=$1", [a.reqId]))[0].c, 0, "the losing attempt left nothing behind");
  const audit = await svc("select outcome, reason from public.slack_reply_audit where message_ts=$1 and digest_id=$2", [ts, a.digestId]);
  assert.deepEqual(audit.map((x) => ({ ...x })), [{ outcome: "ignored", reason: "concurrent_duplicate" }]);
  assert.equal((await clar(a)).result, "accepted", "a later, genuine answer is still accepted");
});

// ═════════════════════════ L5: hash and failure records ═════════════════════════
test("L5: story_content_hash differs when text moves across a field boundary, and is stable and content-sensitive otherwise", async () => {
  const { svc, mk } = await world3e();
  const a = await mk(), b = await mk();
  const set = (id, h, s, f) => svc("update public.newsletter_stories set headline=$2, short_description=$3, full_content=$4 where id=$1", [id, h, s, f]);
  await set(a.storyId, "x|y", "z", "body");
  await set(b.storyId, "x", "y|z", "body");        // old '|'-joined input was identical for these two
  const hash = async (id) => (await svc("select public.story_content_hash($1) h", [id]))[0].h;
  assert.notEqual(await hash(a.storyId), await hash(b.storyId));
  const h1 = await hash(a.storyId);
  assert.equal(await hash(a.storyId), h1, "stable");
  await set(a.storyId, "x|y", "z", "body!");
  assert.notEqual(await hash(a.storyId), h1, "content-sensitive");
});

test("L5: record_revision_failure refuses published, archived, protected (December seed) and deleted-story targets, and still records on an open edition", async () => {
  const { svc, mk, clar } = await world3e();
  const ids = ["00000000-0000-4000-8000-000000000001"];
  const fail = (w) => svc("select public.record_revision_failure($1, $2::uuid[], 'ai_failed') r", [w.storyId, ids]).then((r) => r[0].r);

  const open = await mk(); await clar(open);
  const real = (await svc("select id from public.request_responses where story_id=$1", [open.storyId])).map((r) => r.id);
  assert.equal((await svc("select public.record_revision_failure($1, $2::uuid[], 'ai_failed') r", [open.storyId, real]))[0].r.result, "recorded");

  const published = await mk({ edStatus: "draft_generated" });
  await svc("update public.newsletter_editions set status='archived' where id=$1", [published.edId]);
  assert.deepEqual(await fail(published), { result: "refused", reason: "edition_closed" });

  const dec = await mk({ december: true });
  assert.deepEqual(await fail(dec), { result: "refused", reason: "protected_edition" });

  const gone = await mk();
  await svc("update public.newsletter_stories set deleted_at = now() where id=$1", [gone.storyId]);
  assert.deepEqual(await fail(gone), { result: "refused", reason: "story_not_found" });
  assert.equal((await svc("select count(*)::int c from public.story_revisions where status='failed' and story_id in ($1,$2,$3)", [published.storyId, dec.storyId, gone.storyId]))[0].c, 0, "nothing was recorded for the refused targets");
});

// ═════════════════════════ M2: accept_revision keeps gaps it did not close and never erases text ═════════════════════════
async function proposeWith(w, x, over) {
  const ids = (await w.svc("select id from public.request_responses where story_id=$1", [x.storyId])).map((r) => r.id);
  const base = (await w.svc("select public.story_content_hash($1) h", [x.storyId]))[0].h;
  const r = (await w.svc("select public.create_revision_proposal($1::jsonb) r", [JSON.stringify({ story_id: x.storyId, response_ids: ids, base_hash: base, provider: "mock", headline: "New headline", short_description: "New summary.", full_content: "New body", missing: [], ...over })]))[0].r;
  assert.equal(r.result, "proposed", JSON.stringify(r));
  return (await w.svc("select id from public.story_revisions where story_id=$1 and status='proposed'", [x.storyId]))[0].id;
}
const gapsOf = async (w, x) => (await w.svc("select missing_info m from public.newsletter_stories where id=$1", [x.storyId]))[0].m.map((x) => x.field).sort();

test("M2: a chosen field whose proposal is empty is refused, nothing changes, and the proposal stays open", async () => {
  const w = await world3e();
  const x = await w.mk({ fields: ["publisher", "link"] });
  assert.equal((await w.clar(x)).result, "accepted");
  const rev = await proposeWith(w, x, { full_content: null, short_description: "   ", external_url: "" });
  const before = (await w.svc("select headline, short_description, full_content, external_url, missing_info from public.newsletter_stories where id=$1", [x.storyId]))[0];
  for (const f of ["full_content", "short_description", "external_url"]) {
    await assert.rejects(asAdmin(w.db, w.adm, "select public.accept_revision($1,$2::text[])", [rev, [f]]), /would erase the current text/, f);
  }
  assert.deepEqual((await w.svc("select headline, short_description, full_content, external_url, missing_info from public.newsletter_stories where id=$1", [x.storyId]))[0], before);
  assert.equal((await w.svc("select status from public.story_revisions where id=$1", [rev]))[0].status, "proposed");
  assert.equal((await w.svc("select count(*)::int c from public.admin_audit_log where revision_id=$1", [rev]))[0].c, 0, "a refused accept writes no audit row");
  // fields that do have text can still be accepted from the same proposal
  await asAdmin(w.db, w.adm, "select public.accept_revision($1,$2::text[])", [rev, ["headline"]]);
  assert.equal((await w.svc("select headline, full_content from public.newsletter_stories where id=$1", [x.storyId]))[0].full_content, before.full_content);
});

test("M2: a gap closes only when a field that can answer it was accepted; a partial accept keeps every other gap", async () => {
  const w = await world3e();
  // publisher is answered in the text, link by external_url; the consent gap can never be closed by accepting text
  const mkRev = async (extra = {}) => {
    const x = await w.mk({ fields: ["publisher", "link"] });
    await w.svc("update public.newsletter_stories set missing_info = $2::jsonb where id=$1", [x.storyId, JSON.stringify([{ field: "publisher", why: "x" }, { field: "link", why: "x" }, { field: "student_consent", why: "x" }])]);
    assert.equal((await w.clar(x)).result, "accepted");
    return { x, rev: await proposeWith(w, x, { external_url: "https://example.com/story", missing: [], ...extra }) };
  };
  let { x, rev } = await mkRev();
  await asAdmin(w.db, w.adm, "select public.accept_revision($1,$2::text[])", [rev, ["headline"]]);
  assert.deepEqual(await gapsOf(w, x), ["link", "publisher", "student_consent"], "accepting only the headline closes nothing");
  ({ x, rev } = await mkRev());
  await asAdmin(w.db, w.adm, "select public.accept_revision($1,$2::text[])", [rev, ["full_content"]]);
  assert.deepEqual(await gapsOf(w, x), ["link", "student_consent"], "the body can answer the publisher, not the link, and never the consent");
  ({ x, rev } = await mkRev());
  await asAdmin(w.db, w.adm, "select public.accept_revision($1,$2::text[])", [rev, ["external_url"]]);
  assert.deepEqual(await gapsOf(w, x), ["publisher", "student_consent"], "the link closes with the url only");
  ({ x, rev } = await mkRev());
  await asAdmin(w.db, w.adm, "select public.accept_revision($1,$2::text[])", [rev, ["short_description", "full_content", "external_url"]]);
  assert.deepEqual(await gapsOf(w, x), ["student_consent"], "consent is only ever recorded as an attestation");
});

test("M2: gaps the proposal still lists stay, new gaps in the proposal are added, and a request resolves only when its own fields are closed", async () => {
  const w = await world3e();
  const x = await w.mk({ fields: ["publisher", "link"] });
  await w.svc("update public.newsletter_stories set missing_info = $2::jsonb where id=$1", [x.storyId, JSON.stringify([{ field: "publisher", why: "x" }, { field: "link", why: "x" }])]);
  assert.equal((await w.clar(x)).result, "accepted");
  const rev = await proposeWith(w, x, { external_url: "https://example.com/story", missing: [{ field: "publisher", why: "still unclear" }, { field: "publication_date", why: "new gap" }] });
  await asAdmin(w.db, w.adm, "select public.accept_revision($1,$2::text[])", [rev, ["short_description", "full_content", "external_url"]]);
  assert.deepEqual(await gapsOf(w, x), ["publication_date", "publisher"], "link closed by the url; publisher stays because the proposal lists it; the new gap is added");
  assert.equal((await w.svc("select request_status s from public.missing_content_requests where id=$1", [x.reqId]))[0].s, "sent", "the request needs publisher, which is still missing");
});

// ═════════════════════════ Phase 5 follow-up: acceptance cannot close a request that was only partly answered ═════════════════════════
test("M2: accepting a proposal does not close a request whose other answerable field was never answered, even when the proposal lists no gaps", async () => {
  const w = await world3e();
  const x = await w.mk({ fields: ["publisher", "link"] });
  await w.svc("update public.newsletter_stories set missing_info = $2::jsonb where id=$1", [x.storyId, JSON.stringify([{ field: "publisher", why: "x" }, { field: "link", why: "x" }])]);
  assert.equal((await w.clar(x)).result, "accepted", "only publisher is answered");
  const rev = await proposeWith(w, x, { external_url: "https://example.com/story", missing: [] });
  await asAdmin(w.db, w.adm, "select public.accept_revision($1,$2::text[])", [rev, ["short_description", "full_content", "external_url"]]);
  assert.equal((await w.svc("select request_status s from public.missing_content_requests where id=$1", [x.reqId]))[0].s, "sent", "link has no answer, so the request stays open and keeps blocking approval");
  const a = (await w.svc("select detail from public.admin_audit_log where revision_id=$1 and action='revision_accepted'", [rev]))[0].detail;
  assert.deepEqual(a.requests_resolved, [], "the audit row says no request was closed");
});

test("M2: a fully answered request is closed by acceptance and the audit row names it", async () => {
  const w = await world3e();
  const x = await w.mk({ fields: ["publisher"] });
  await w.svc("update public.newsletter_stories set missing_info = $2::jsonb where id=$1", [x.storyId, JSON.stringify([{ field: "publisher", why: "x" }])]);
  assert.equal((await w.clar(x)).result, "accepted");
  const rev = await proposeWith(w, x, { missing: [] });
  await asAdmin(w.db, w.adm, "select public.accept_revision($1,$2::text[])", [rev, ["short_description", "full_content"]]);
  const q = (await w.svc("select request_status s, resolved_by is not null r from public.missing_content_requests where id=$1", [x.reqId]))[0];
  assert.deepEqual({ ...q }, { s: "resolved", r: true });
  const a = (await w.svc("select detail from public.admin_audit_log where revision_id=$1 and action='revision_accepted'", [rev]))[0].detail;
  assert.deepEqual(a.requests_resolved, [x.reqId]);
  assert.deepEqual(a.gaps_remaining, []);
});

test("M2: a discarded proposal changes neither the gaps nor the request status, and says so in the audit", async () => {
  const w = await world3e();
  const x = await w.mk({ fields: ["publisher"] });
  assert.equal((await w.clar(x)).result, "accepted");
  const rev = await proposeWith(w, x, { missing: [] });
  const before = { gaps: await gapsOf(w, x), st: (await w.svc("select request_status s from public.missing_content_requests where id=$1", [x.reqId]))[0].s };
  await asAdmin(w.db, w.adm, "select public.discard_revision($1,$2)", [rev, "not good enough"]);
  assert.deepEqual({ gaps: await gapsOf(w, x), st: (await w.svc("select request_status s from public.missing_content_requests where id=$1", [x.reqId]))[0].s }, before);
  assert.equal((await w.svc("select count(*)::int c from public.admin_audit_log where revision_id=$1 and action='revision_discarded'", [rev]))[0].c, 1);
  assert.equal((await w.svc("select count(*)::int c from public.admin_audit_log where revision_id=$1 and action='revision_accepted'", [rev]))[0].c, 0);
});
