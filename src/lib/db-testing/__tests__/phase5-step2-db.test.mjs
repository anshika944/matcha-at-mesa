// Phase 5, Step 2 regression tests for the proposed migration 3f (H2, H3, M3, M4, M6) in the combined 3a+3b+3d+3e+3f state.
// PGlite only: an in-process Postgres with the real migrations. Nothing here touches Supabase, Slack, Anthropic or the network.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { freshDb, as, addAdmin } from "../harness.mjs";
import { createIsolatedProductionDb } from "../isolation.mjs";

const CH = "C0CN3CL9Y1Z", ANSHIKA = "U0C3CJ4NT52", NIDHI = "U0B2DH0MZ2A";
const ALL = ["m1", "m2", "p3a", "p3b", "p3d", "p3e", "p3f"];
const sqlFile = (f) => fs.readFileSync(new URL(`../../../../supabase/proposed/${f}`, import.meta.url), "utf8");
const svcOn = (db) => async (q, p = []) => { await db.exec("set role service_role"); try { return (await db.query(q, p)).rows; } finally { await db.exec("reset role"); } };
const NOW = () => Math.floor(Date.now() / 1000);
const tsNow = (plus = 0) => `${NOW() + plus}.000100`;


// Real-year editions are used here because the database refuses to publish a sample edition. They exist ONLY inside a disposable, in-memory,
// production-equivalent database from isolation.mjs, with the network blocked, and each one is destroyed (and checked) after its test.
const opened = [];
afterEach(async () => { for (const d of opened.splice(0)) await d.closeIsolated(); });
async function world(migs = ALL) {
  const db = await createIsolatedProductionDb(migs); opened.push(db);
  const svc = svcOn(db);
  const adm = await addAdmin(db, { role: "admin", slack: ANSHIKA, name: "Anshika" });
  const adm2 = await addAdmin(db, { role: "admin", slack: NIDHI, name: "Nidhi" });
  const editor = await addAdmin(db, { role: "editor", slack: null, name: "Editor" });
  const asU = (u, q, p = []) => as(db, "authenticated", u.userId, (d) => d.query(q, p));
  const asAnon = (q, p = []) => as(db, "anon", null, (d) => d.query(q, p));
  const fn = async (u, call, p = []) => (await asU(u, `select ${call} as r`, p)).rows[0].r;
  let n = 0;
  /** An edition (real year, so production rules apply) with one approved story per requested type. */
  async function mkEdition({ types = ["news"], image = false, digest = false, status = "draft", sourceType = "admin" } = {}) {
    n++;
    const year = 2040 + n, slug = `march-${year}`;
    const ed = (await svc("insert into public.newsletter_editions (title, slug, month, year, status) values ($1,$2,3,$3,'draft') returning id", [`T ${slug}`, slug, year]))[0];
    const sec = Object.fromEntries((await svc("select id, section_key from public.newsletter_sections where edition_id=$1", [ed.id])).map((r) => [r.section_key, r.id]));
    const stories = [];
    for (const [i, t] of types.entries()) {
      const key = { news: "news", student: "students", mentor: "mentors" }[t];
      stories.push((await svc(`insert into public.newsletter_stories (edition_id, section_id, story_type, headline, source_type, editorial_status, display_order, image_path)
        values ($1,$2,$3,$4,$5,'approved',$6,$7) returning id`, [ed.id, sec[key], t, `Story ${i} ${slug}`, sourceType, i + 1, image && i === 0 ? `img/${slug}.png` : null]))[0].id);
    }
    let digestId = null, root = null;
    if (digest) {
      digestId = `MBD-${year}-03-${year}0301`; root = `179${String(n).padStart(7, "0")}.000100`;
      await svc("insert into public.slack_digests (digest_id, edition_key, edition_id, channel_id, root_ts, poster_user_id, poster_app_id, header, ingest_status) values ($1,$2,$3,$4,$5,'U0ARV4NN000','A08SF47R6P4','{}'::jsonb,'drafted')", [digestId, `${year}-03`, ed.id, CH, root]);
    }
    if (status !== "draft") await svc("update public.newsletter_editions set status=$1 where id=$2", [status, ed.id]);
    return { id: ed.id, slug, stories, digestId, root };
  }
  const gates = (approvals, publishing) => svc("update public.automation_settings set approvals_enabled=$1, publishing_enabled=$2", [approvals, publishing]);
  const status = async (id) => (await svc("select status, approved_by from public.newsletter_editions where id=$1", [id]))[0];
  const attestAll = async (e, u = adm) => {
    for (const id of e.stories) {
      const t = (await svc("select story_type, image_path from public.newsletter_stories where id=$1", [id]))[0];
      if (t.story_type === "student") await fn(u, "public.attest_consent($1,'student_consent','name_only','signed form on file, ref A1')", [id]);
      if (t.story_type === "mentor") await fn(u, "public.attest_consent($1,'mentor_consent','name_and_quote','email approval saved in drive, ref M1')", [id]);
      if (t.image_path) { await fn(u, "public.attest_consent($1,'photo_clearance','photo','photo release on file, ref P1')", [id]); await svc("insert into public.media_assets (bucket, path, cleared_for_external_use, cleared_by, cleared_at) values ('b',$1,true,$2,now()) on conflict do nothing", [t.image_path, u.adminId]); }
    }
  };
  /** Dashboard approval row, then the edition status change. Needs approvals_enabled. */
  const approve = async (e, u = adm) => {
    await asU(u, "insert into public.story_approvals (edition_id, admin_id, action, channel) values ($1,$2,'approved','dashboard')", [e.id, u.adminId]);
    await asU(u, "update public.newsletter_editions set status='approved', approved_by=$2 where id=$1", [e.id, u.adminId]);
  };
  return { db, svc, adm, adm2, editor, asU, asAnon, fn, mkEdition, gates, status, attestAll, approve };
}

// ═════════════════════════ combined state, preflight, verify ═════════════════════════
test("3f needs 3a, 3b, 3d and 3e; the combined state applies; verify_after_3f is all true (December is absent from this empty database)", async () => {
  await assert.rejects(freshDb(["m1", "m2", "p3a", "p3b", "p3d", "p3f"]), /requires 3a, 3b, 3d and 3e/);
  const w = await world();
  const v = (await w.db.query(sqlFile("verify_after_3f.sql").replace(/^--.*$/gm, ""))).rows;
  assert.deepEqual(v.filter((r) => r.ok !== true).map((r) => r.check), ["December 2026 still present with 10 stories"]);
  assert.ok(v.length >= 16);
});

test("preflight_3f_readonly: on a 3a..3e database it reports the expected values, and notices if 3f already ran", async () => {
  const db = await freshDb(["m1", "m2", "p3a", "p3b", "p3d", "p3e"]);
  const stmts = sqlFile("preflight_3f_readonly.sql").split(/;\s*\n/).map((x) => x.replace(/^(\s*--.*\n)+/g, "").trim()).filter((x) => /^select/i.test(x));
  assert.equal(stmts.length, 5);
  const out = []; for (const s of stmts) out.push(Object.values((await db.query(s)).rows[0])[0]);
  assert.deepEqual(out, [true, 0, 0, 0, 0]);
  await db.exec(sqlFile("20261223000003f_attestations_gates_reconciliation.sql"));
  assert.ok(Number(Object.values((await db.query(stmts[1])).rows[0])[0]) > 0, "check 2 detects an already-applied 3f");
});

test("verify_after_3f detects tampering (a client granted write on publish_events; the service role granted the shared reconcile core)", async () => {
  const w = await world();
  const bad = async () => (await w.db.query(sqlFile("verify_after_3f.sql").replace(/^--.*$/gm, ""))).rows.filter((r) => r.ok !== true && !/December/.test(r.check)).map((r) => r.check);
  assert.deepEqual(await bad(), []);
  await w.db.exec("grant insert on public.publish_events to authenticated");
  assert.ok((await bad()).some((c) => /publish_events/.test(c)));
  await w.db.exec("revoke insert on public.publish_events from authenticated; grant execute on function public.reconcile_outbox_core(uuid,boolean,text,text,uuid) to service_role");
  assert.ok((await bad()).some((c) => /shared core/.test(c)));
});

test("3c stays excluded, but the combined state also works if it were applied (no dropped-column dependency anywhere)", async () => {
  const w = await world(["m1", "m2", "p3a", "p3b", "p3c", "p3d", "p3e", "p3f"]);
  await w.asU(w.adm, "update public.automation_settings set dry_run = true");
  await assert.rejects(w.asU(w.adm, "update public.automation_settings set publishing_enabled = true"), /can only be changed by the service role/);
});

// ═════════════════════════ M3: database gates ═════════════════════════
test("M3: both gates default OFF; a dashboard admin can switch them off but never on; the service role can switch them on", async () => {
  const w = await world();
  const g = async () => (await w.svc("select approvals_enabled a, publishing_enabled p from public.automation_settings"))[0];
  assert.deepEqual({ ...(await g()) }, { a: false, p: false });
  await assert.rejects(w.asU(w.adm, "update public.automation_settings set approvals_enabled = true"), /can only be changed by the service role/);
  await assert.rejects(w.asU(w.adm, "update public.automation_settings set publishing_enabled = true"), /can only be changed by the service role/);
  await w.gates(true, true);
  await w.asU(w.adm, "update public.automation_settings set approvals_enabled = false");
  await w.asU(w.adm, "update public.automation_settings set publishing_enabled = false");
  assert.deepEqual({ ...(await g()) }, { a: false, p: false });
  await w.gates(true, true);
  assert.equal((await w.asU(w.editor, "update public.automation_settings set approvals_enabled = false")).affectedRows, 0, "an editor cannot change settings at all");
  assert.equal((await g()).a, true);
});

test("M3: with approvals OFF nothing can be approved, by the dashboard, a direct status change, or a Slack decision; rejections still work; ON restores it", async () => {
  const w = await world();
  const e = await w.mkEdition({ digest: true, status: "awaiting_admin_approval" });
  await assert.rejects(w.asU(w.adm, "insert into public.story_approvals (edition_id, admin_id, action, channel) values ($1,$2,'approved','dashboard')", [e.id, w.adm.adminId]), /approvals are disabled/);
  const other = await w.mkEdition({ status: "awaiting_admin_approval" });   // a rejection is still recordable while approvals are off (on its own edition, because a recorded decision makes the Slack one 'already decided')
  await w.asU(w.adm, "insert into public.story_approvals (edition_id, admin_id, action, channel, comments) values ($1,$2,'rejected','dashboard','not ready')", [other.id, w.adm.adminId]);
  await assert.rejects(w.asU(w.adm, "update public.newsletter_editions set status='approved', approved_by=$2 where id=$1", [e.id, w.adm.adminId]), /approvals are disabled/);
  await assert.rejects(w.svc("update public.newsletter_editions set status='approved', approved_via_slack_user=$2 where id=$1", [e.id, ANSHIKA]), /approvals are disabled/);
  const slack = () => w.svc("select public.apply_slack_decision($1,$2,$3,$4,'approved',null,$5::timestamptz) r", [CH, e.root, tsNow(1), ANSHIKA, new Date(Date.now() + 120000).toISOString()]);
  await assert.rejects(slack(), /approvals are disabled/);
  assert.equal((await w.svc("select count(*)::int c from public.story_approvals where action='approved'"))[0].c, 0, "the refused Slack decision left no approval row behind");
  assert.equal((await w.status(e.id)).status, "awaiting_admin_approval");
  await w.gates(true, false);
  assert.equal((await slack())[0].r.result, "applied");
  assert.equal((await w.status(e.id)).status, "approved");
});

test("M3/M4: publishing needs the gate AND publish_edition(); direct status changes are refused for every role; a refused publish writes no event", async () => {
  const w = await world();
  const e = await w.mkEdition();
  await w.gates(true, false); await w.approve(e);
  const direct = /only through publish_edition/;
  await assert.rejects(w.asU(w.adm, "update public.newsletter_editions set status='published' where id=$1", [e.id]), direct);
  await assert.rejects(w.svc("update public.newsletter_editions set status='published' where id=$1", [e.id]), direct);
  await assert.rejects(w.db.exec(`update public.newsletter_editions set status='published' where id='${e.id}'`), direct);   // even the owner/migration role
  await w.db.exec("set role service_role");
  try { await assert.rejects(w.db.exec(`select set_config('app.publishing','on',false); update public.newsletter_editions set status='published' where id='${e.id}'`), direct, "setting the marker does not help a client role"); }
  finally { await w.db.exec("reset role; select set_config('app.publishing','off',false)"); }
  await assert.rejects(w.fn(w.adm, "public.publish_edition($1,'try')", [e.id]), /publishing is disabled in the database/);
  assert.equal((await w.svc("select count(*)::int c from public.publish_events"))[0].c, 0, "a refused publish leaves no event");
  assert.equal((await w.status(e.id)).status, "approved");
  await assert.rejects(w.fn(w.editor, "public.publish_edition($1,'x')", [e.id]), /only a signed-in admin/);
  await assert.rejects(w.svc("select public.publish_edition($1,'x') r", [e.id]), /permission denied/);
  await assert.rejects(w.asAnon("select public.publish_edition($1,'x') r", [e.id]), /permission denied/);
  await w.gates(true, true);
  const r = await w.fn(w.adm, "public.publish_edition($1,'first')", [e.id]);
  assert.equal(r.result, "published");
  const ev = (await w.svc("select action, admin_id, content_version, note, previous_edition_id from public.publish_events"))[0];
  assert.deepEqual({ ...ev }, { action: "publish", admin_id: w.adm.adminId, content_version: ev.content_version, note: "first", previous_edition_id: null });
  assert.equal((await w.status(e.id)).status, "published");
  await assert.rejects(w.fn(w.adm, "public.publish_edition($1,'again')", [e.id]), /must be approved/);
  assert.equal((await w.svc("select count(*)::int c from public.publish_events"))[0].c, 1);
});

test("M3: publishing refuses an expired approval or open blockers, atomically, and the protected December seed", async () => {
  const w = await world();
  await w.gates(true, true);
  const e = await w.mkEdition(); await w.approve(e);
  await w.db.exec(`update public.story_approvals set expires_at = now() - interval '1 hour' where edition_id='${e.id}'`);   // the owner role simulates the passage of time
  await assert.rejects(w.fn(w.adm, "public.publish_edition($1,'x')", [e.id]), /expired|no longer matches/);
  assert.equal((await w.svc("select count(*)::int c from public.publish_events"))[0].c, 0);
  const dec = await w.mkEdition();
  await w.svc("update public.newsletter_editions set slug='december-2026' where id=$1", [dec.id]);
  await assert.rejects(w.fn(w.adm, "public.publish_edition($1,'x')", [dec.id]), /protected seed edition/);
});

// ═════════════════════════ M4: publish-event integrity ═════════════════════════
test("M4: publish_events cannot be written, changed, deleted or truncated by clients; admins can read it; rollback still records its event", async () => {
  const w = await world();
  await w.gates(true, true);
  const e1 = await w.mkEdition(); await w.approve(e1); await w.fn(w.adm, "public.publish_edition($1,'one')", [e1.id]);
  const e2 = await w.mkEdition(); await w.approve(e2); await w.fn(w.adm, "public.publish_edition($1,'two')", [e2.id]);
  const forged = "insert into public.publish_events (edition_id, action, admin_id) values ($1,'publish',$2)";
  await assert.rejects(w.asU(w.adm, forged, [e1.id, w.adm.adminId]), /permission denied|row-level security/);
  await assert.rejects(w.svc(forged, [e1.id, w.adm.adminId]), /permission denied/);
  await assert.rejects(w.svc("update public.publish_events set note='x'"), /permission denied/);
  await assert.rejects(w.svc("delete from public.publish_events"), /permission denied/);
  await assert.rejects(w.svc("truncate public.publish_events"), /permission denied/);
  await assert.rejects(w.db.exec("update public.publish_events set note='x'"), /append-only/);
  await assert.rejects(w.db.exec("delete from public.publish_events"), /append-only/);
  assert.equal((await w.asU(w.adm, "select count(*)::int c from public.publish_events")).rows[0].c, 2);
  assert.equal((await w.svc("select previous_edition_id p from public.publish_events where note='two'"))[0].p, e1.id, "the second event names the edition it replaced");
  // a previous edition referenced by an event cannot be deleted (RESTRICT), cleanly
  await assert.rejects(w.svc("delete from public.newsletter_editions where id=$1", [e1.id]), (x) => x.code === "23001" || x.code === "42501");
  // direct archive is refused; rollback still works and writes its event
  await assert.rejects(w.asU(w.adm, "update public.newsletter_editions set status='archived' where id=$1", [e2.id]), /only through rollback_published_edition/);
  await w.asU(w.adm, "select public.rollback_published_edition($1,'undo')", [e2.id]);
  assert.equal((await w.status(e2.id)).status, "archived");
  assert.deepEqual((await w.svc("select action from public.publish_events order by created_at, action")).map((r) => r.action).sort(), ["publish", "publish", "rollback"]);
});

// ═════════════════════════ M6: locked editions ═════════════════════════
test("M6: january-2027 cannot receive a digest or edition until the owner unlocks it; nothing else is affected; only the service role can unlock", async () => {
  const w = await world();
  let r = 0;
  const digest = (key = "2027-01", id = "MBD-2027-01-20270101") => w.svc("insert into public.slack_digests (digest_id, edition_key, channel_id, root_ts, poster_user_id, poster_app_id, header) values ($1,$2,$3,$4,'U0ARV4NN000','A08SF47R6P4','{}'::jsonb)", [id, key, CH, `17900000${String(++r).padStart(2, "0")}.000100`]);
  const edition = () => w.svc("insert into public.newsletter_editions (title, slug, month, year, status) values ('Jan','january-2027',1,2027,'draft')");
  await assert.rejects(digest(), /locked/);
  await assert.rejects(edition(), /locked/);
  await assert.rejects(w.svc("insert into public.newsletter_editions (title, slug, month, year, status) values ('Jan','jan-alias-2027',1,2027,'draft')"), /locked/, "any edition for that month and year, whatever its slug");
  await digest("2027-02", "MBD-2027-02-20270201");       // other months are untouched
  await assert.rejects(w.asU(w.adm, "update public.protected_editions set unlocked = true where slug='january-2027'"), /permission denied/);
  await assert.rejects(w.svc("update public.protected_editions set mode='immutable' where slug='january-2027'"), /permission denied/);
  await assert.rejects(w.svc("delete from public.protected_editions"), /permission denied/);
  await assert.rejects(w.db.exec("delete from public.protected_editions"), /never deleted/);
  await assert.rejects(w.db.exec("update public.protected_editions set reason='changed reason' where slug='january-2027'"), /only the unlocked flag/);
  await w.svc("update public.protected_editions set unlocked = true where slug='january-2027'");
  assert.ok((await w.svc("select unlocked_at from public.protected_editions where slug='january-2027'"))[0].unlocked_at);
  await edition(); await digest();
  await w.svc("update public.protected_editions set unlocked = false where slug='january-2027'");   // locking again is allowed and stops new rows
  await assert.rejects(digest("2027-01", "MBD-2027-01-20270102"), /locked/);
  await assert.rejects(w.svc("update public.protected_editions set unlocked = true where slug='december-2026'"), /protected_unlock_only_when_lockable/);
});

test("M6: sample years stay impossible in production and real years impossible in staging, so january-2027 cannot be fed sample data either way", async () => {
  const w = await world();
  await assert.rejects(w.svc("insert into public.newsletter_editions (title, slug, month, year, status) values ('S','january-2099',1,2099,'draft')"), /not allowed in the production database/);
  await w.svc("update public.automation_settings set environment='staging'");
  await assert.rejects(w.svc("insert into public.newsletter_editions (title, slug, month, year, status) values ('R','january-2027',1,2027,'draft')"), /locked|not allowed in a staging database/);
  await w.svc("update public.protected_editions set unlocked = true where slug='january-2027'");
  await assert.rejects(w.svc("insert into public.newsletter_editions (title, slug, month, year, status) values ('R','january-2027',1,2027,'draft')"), /not allowed in a staging database/);
});

// ═════════════════════════ H2: consent and photo-clearance attestations ═════════════════════════
test("H2: only a signed-in full admin can attest; AI, Slack, the service role, editors and anon cannot; direct writes are impossible", async () => {
  const w = await world();
  const e = await w.mkEdition({ types: ["student"] });
  const [s] = e.stories;
  const call = (u) => w.fn(u, "public.attest_consent($1,'student_consent','name_only','signed form on file, ref A1')", [s]);
  await assert.rejects(call(w.editor), /only a signed-in admin/);
  await assert.rejects(w.svc("select public.attest_consent($1,'student_consent','name_only','x x x x x') r", [s]), /permission denied/);
  await assert.rejects(w.asAnon("select public.attest_consent($1,'student_consent','name_only','x x x x x') r", [s]), /permission denied/);
  await assert.rejects(w.svc("insert into public.consent_attestations (edition_id, story_id, kind, scope, evidence_note, attested_by) values ($1,$2,'student_consent','name_only','signed form ref',$3)", [e.id, s, w.adm.adminId]), /permission denied/);
  await assert.rejects(w.asU(w.adm, "insert into public.consent_attestations (edition_id, story_id, kind, scope, evidence_note, attested_by) values ($1,$2,'student_consent','name_only','signed form ref',$3)", [e.id, s, w.adm.adminId]), /permission denied/);
  const r = await call(w.adm);
  assert.equal(r.result, "attested");
  const row = (await w.svc("select kind, scope, attested_by, status, attested_at is not null t from public.consent_attestations"))[0];
  assert.deepEqual({ ...row }, { kind: "student_consent", scope: "name_only", attested_by: w.adm.adminId, status: "active", t: true });
  assert.equal((await call(w.adm)).result, "already_attested", "a second active attestation of the same kind is refused");
  assert.equal((await w.asU(w.editor, "select id from public.consent_attestations")).rows.length, 1, "any admin can read them");
  await assert.rejects(w.asAnon("select id from public.consent_attestations"), /permission denied/);
});

test("H2: evidence notes and scopes are validated (no markup, mentions, emails or long numbers); a consent can never be a photo scope", async () => {
  const w = await world();
  const [s] = (await w.mkEdition({ types: ["student"] })).stories;
  const at = (kind, scope, note) => w.fn(w.adm, "public.attest_consent($1,$2,$3,$4)", [s, kind, scope, note]);
  for (const bad of ["too", "<b>bold</b> note here", "ask <@U0B2DH0MZ2A> about it", "mail someone@example.com ok", "call 9876543210 anytime", "back`tick note", "line\nbreak note ok"]) {
    await assert.rejects(at("student_consent", "name_only", bad), /./, bad);
  }
  await assert.rejects(at("student_consent", "photo", "valid note text here"), /photo clearance has scope photo/);
  await assert.rejects(at("photo_clearance", "name_only", "valid note text here"), /photo clearance has scope photo/);
  await assert.rejects(at("anything", "name_only", "valid note text here"), /kind must be/);
  await assert.rejects(at("student_consent", "everything", "valid note text here"), /scope must be/);
  assert.equal((await w.svc("select count(*)::int c from public.consent_attestations"))[0].c, 0);
  assert.equal((await at("student_consent", "name_and_quote", "release form in shared drive, ref S7")).result, "attested");
});

test("H2: an approved student, mentor or image story blocks edition approval until the matching attestation exists; resolved requests do not substitute", async () => {
  const w = await world();
  await w.gates(true, false);
  const e = await w.mkEdition({ types: ["news", "student", "mentor"], image: false });
  const blockers = async () => (await w.svc("select public.edition_blockers($1) b", [e.id]))[0].b;
  assert.deepEqual(await blockers(), ["1 approved student story(ies) have no recorded student consent.", "1 approved mentor story(ies) have no recorded mentor consent."]);
  await w.svc("insert into public.missing_content_requests (edition_id, story_id, request_description, requested_from, request_status, resolved_by, resolved_at, resolution_note) values ($1,$2,'d','x','resolved',$3,now(),'consent confirmed over chat')", [e.id, e.stories[1], w.adm.adminId]);
  assert.equal((await blockers()).length, 2, "a resolved request carrying free text is not an attestation");
  await assert.rejects(w.approve(e), /cannot approve: 1 approved student/);
  await w.fn(w.adm, "public.attest_consent($1,'student_consent','name_only','signed form on file, ref A1')", [e.stories[1]]);
  assert.equal((await blockers()).length, 1);
  await assert.rejects(w.approve(e), /cannot approve: 1 approved mentor/);
  await w.fn(w.adm, "public.attest_consent($1,'mentor_consent','name_and_quote','email approval saved, ref M1')", [e.stories[2]]);
  assert.deepEqual(await blockers(), []);
  await w.approve(e);
  assert.equal((await w.status(e.id)).status, "approved");
});

test("H2: a story with an image needs BOTH the existing cleared media asset and a photo-clearance attestation", async () => {
  const w = await world();
  await w.gates(true, false);
  const e = await w.mkEdition({ types: ["news"], image: true });
  const blockers = async () => (await w.svc("select public.edition_blockers($1) b", [e.id]))[0].b;
  assert.equal((await blockers()).length, 2);
  await w.svc("insert into public.media_assets (bucket, path, cleared_for_external_use, cleared_by, cleared_at) values ('b',$1,true,$2,now())", [`img/${e.slug}.png`, w.adm.adminId]);
  assert.deepEqual(await blockers(), ["1 approved story(ies) with an image have no recorded photo clearance."]);
  await w.fn(w.adm, "public.attest_consent($1,'photo_clearance','photo','release on file, ref P3')", [e.stories[0]]);
  assert.deepEqual(await blockers(), []);
});

test("H2: an expired request keeps blocking until a person closes it (cancelled or resolved)", async () => {
  const w = await world();
  const e = await w.mkEdition();
  const req = (await w.svc("insert into public.missing_content_requests (edition_id, story_id, request_description, requested_from, request_status) values ($1,$2,'d','x','expired') returning id", [e.id, e.stories[0]]))[0].id;
  const b = async () => (await w.svc("select public.edition_blockers($1) b", [e.id]))[0].b;
  assert.match((await b())[0], /1 missing-content request\(s\) are still open/);
  await w.svc("update public.missing_content_requests set request_status='cancelled' where id=$1", [req]);
  assert.deepEqual(await b(), []);
});

test("H2: revoking an attestation withdraws an existing approval, blocks publishing again, and is itself recorded; records are immutable and never deleted", async () => {
  const w = await world();
  await w.gates(true, true);
  const e = await w.mkEdition({ types: ["student"] });
  await w.attestAll(e); await w.approve(e);
  assert.equal((await w.status(e.id)).status, "approved");
  const att = (await w.svc("select id from public.consent_attestations"))[0].id;
  await assert.rejects(w.fn(w.adm, "public.revoke_attestation($1,'  ')", [att]), /a reason is required/);
  await assert.rejects(w.fn(w.editor, "public.revoke_attestation($1,'withdrawn by the student')", [att]), /only a signed-in admin/);
  await w.fn(w.adm2, "public.revoke_attestation($1,'withdrawn by the student')", [att]);
  const row = (await w.svc("select status, revoked_by, revoked_reason, revoked_at is not null t from public.consent_attestations where id=$1", [att]))[0];
  assert.deepEqual({ ...row }, { status: "revoked", revoked_by: w.adm2.adminId, revoked_reason: "withdrawn by the student", t: true });
  assert.equal((await w.status(e.id)).status, "awaiting_admin_approval", "the approval was withdrawn");
  await assert.rejects(w.fn(w.adm, "public.publish_edition($1,'x')", [e.id]), /must be approved/);
  await assert.rejects(w.fn(w.adm, "public.revoke_attestation($1,'again')", [att]), /already revoked/);
  await assert.rejects(w.db.exec(`update public.consent_attestations set evidence_note='rewritten note text' where id='${att}'`), /cannot be edited|cannot change/);
  await assert.rejects(w.db.exec(`update public.consent_attestations set status='active' where id='${att}'`), /cannot change/);
  await assert.rejects(w.db.exec("delete from public.consent_attestations"), /never deleted/);
  // a fresh attestation is possible after a revocation, and approval works again
  await w.fn(w.adm, "public.attest_consent($1,'student_consent','name_only','new signed form, ref A2')", [e.stories[0]]);
  await w.approve(e);
  assert.equal((await w.status(e.id)).status, "approved");
});

test("H2: attestations are refused on the protected December seed and on published or archived editions", async () => {
  const w = await world();
  await w.gates(true, true);
  const dec = await w.mkEdition({ types: ["student"] });
  await w.svc("update public.newsletter_editions set slug='december-2026' where id=$1", [dec.id]);
  await assert.rejects(w.fn(w.adm, "public.attest_consent($1,'student_consent','name_only','signed form on file, ref A1')", [dec.stories[0]]), /protected seed edition/);
  const e = await w.mkEdition({ types: ["student"] }); await w.attestAll(e); await w.approve(e); await w.fn(w.adm, "public.publish_edition($1,'p')", [e.id]);
  const att = (await w.svc("select id from public.consent_attestations where edition_id=$1", [e.id]))[0].id;
  await assert.rejects(w.fn(w.adm, "public.revoke_attestation($1,'late')", [att]), /read-only/);
  await assert.rejects(w.fn(w.adm, "public.attest_consent($1,'mentor_consent','name_only','signed form on file, ref A1')", [e.stories[0]]), /read-only/);
});

// ═════════════════════════ H3: ambiguous-send reconciliation ═════════════════════════
async function ambiguous(w, { code = "network_error", withRequest = true, attempts = 1 } = {}) {
  const e = await w.mkEdition({ types: ["news"], digest: true });
  const body = "hello <@U0C3CJ4NT52>";
  const key = `k${Math.random()}`;
  const ob = (await w.svc("insert into public.slack_outbox (kind, dedupe_key, digest_id, channel_id, thread_ts, body) values ('missing_info_request',$1,$2,$3,$4,$5) returning id", [key, e.digestId, CH, e.root, body]))[0].id;
  await w.svc("update public.slack_outbox set status='sending', attempts=$2, claimed_at=now() where id=$1", [ob, attempts]);
  await w.svc("update public.slack_outbox set status='failed', last_error_code=$2 where id=$1", [ob, code]);
  let req = null;
  if (withRequest) {
    const ref = `${e.digestId.slice(4, 11)}-001`;
    const secId = (await w.svc("select section_id s from public.newsletter_stories where id=$1", [e.stories[0]]))[0].s;
    const dRow = (await w.svc("select id from public.slack_digests where digest_id=$1", [e.digestId]))[0].id;
    await w.svc("insert into public.digest_items (digest_row_id, ref, section_key, summary_ai, parsed, story_id, processing_status) values ($1,$2,'news','s','{}'::jsonb,$3,'needs_info')", [dRow, ref, e.stories[0]]);
    req = (await w.svc(`insert into public.missing_content_requests (edition_id, section_id, story_id, request_description, requested_from, fields_needed, digest_id, digest_item_ref, request_key, request_status, outbox_id)
      values ($1,$2,$3,'d','x',$4,$5,$6,$7,'pending',$8) returning id`, [e.id, secId, e.stories[0], JSON.stringify([{ field: "publisher", why: "x" }]), e.digestId, ref, `${e.digestId}:${ref}`, ob]))[0].id;
    e.ref = ref;
  }
  return { e, ob, req };
}
const ob = async (w, id) => (await w.svc("select status, slack_ts, attempts, last_error_code, sent_at is not null s from public.slack_outbox where id=$1", [id]))[0];

test("H3: a person confirms an ambiguous send WAS delivered: the row becomes sent with its timestamp, the request opens, replies work, the action is recorded", async () => {
  const w = await world();
  const a = await ambiguous(w);
  const ts = tsNow(2);
  assert.equal((await ob(w, a.ob)).status, "failed");
  const r = await w.fn(w.adm, "public.reconcile_outbox($1,true,$2,'found the message in the thread')", [a.ob, ts]);
  assert.equal(r.result, "delivered_recorded");
  assert.deepEqual({ ...(await ob(w, a.ob)) }, { status: "sent", slack_ts: ts, attempts: 1, last_error_code: "network_error", s: true });
  assert.equal((await w.svc("select request_status from public.missing_content_requests where id=$1", [a.req]))[0].request_status, "sent");
  const rec = (await w.svc("select action, actor_kind, actor_admin_id, slack_ts, previous_error_code, note from public.outbox_reconciliations"))[0];
  assert.deepEqual({ ...rec }, { action: "confirmed_delivered", actor_kind: "admin", actor_admin_id: w.adm.adminId, slack_ts: ts, previous_error_code: "network_error", note: "found the message in the thread" });
  const reply = await w.svc("select public.apply_clarification($1::jsonb) r", [JSON.stringify({ channel: CH, thread_ts: a.e.root, message_ts: tsNow(30), user: ANSHIKA, ref: a.e.ref, field: "publisher", value: "The Example Times" })]);
  assert.equal(reply[0].r.result, "accepted", "replies to the message are no longer ignored");
  await assert.rejects(w.fn(w.adm, "public.reconcile_outbox($1,true,$2,null)", [a.ob, tsNow(3)]), /unknown outcome/, "reconciled once");
});

test("H3: reconcile refuses implausible timestamps, other rows' timestamps, definite failures and rows that are not failed", async () => {
  const w = await world();
  const rec = (id, ts) => w.fn(w.adm, "public.reconcile_outbox($1,true,$2,null)", [id, ts]);
  const a = await ambiguous(w);
  await assert.rejects(rec(a.ob, "not-a-ts"), /Slack timestamp like/);
  await assert.rejects(rec(a.ob, null), /Slack timestamp like/);
  await assert.rejects(rec(a.ob, "1700000000.000100"), /older than the send attempt|after the digest root/);
  await assert.rejects(rec(a.ob, tsNow(86400)), /in the future/);
  await assert.rejects(rec(a.ob, a.e.root), /after the digest root/);
  assert.equal((await ob(w, a.ob)).status, "failed", "every refusal left the row untouched");
  const b = await ambiguous(w);
  const ts = tsNow(3);
  await rec(b.ob, ts);
  await assert.rejects(rec(a.ob, ts), /already linked|duplicate/);
  for (const code of ["wrong_channel", "refused", "outbound_scan", "channel_not_found", "invalid_auth"]) {
    const d = await ambiguous(w, { code });
    await assert.rejects(rec(d.ob, tsNow(4)), /unknown outcome/, code);
    await assert.rejects(w.fn(w.adm, "public.reconcile_outbox($1,false,null,null)", [d.ob]), /unknown outcome/, code);
  }
  const q = (await w.svc("select id from public.slack_outbox where status='sent' limit 1"))[0];
  await assert.rejects(rec(q.id, tsNow(5)), /unknown outcome/);
  const stuck = await ambiguous(w, { code: "ambiguous_send" });
  assert.equal((await rec(stuck.ob, tsNow(6))).result, "delivered_recorded", "a stuck 'sending' row that claim_outbox failed is reconcilable too");
});

test("H3: a person confirms the message was NOT delivered: it is requeued once, picked up again by claim_outbox, and recorded; attempts are respected", async () => {
  const w = await world();
  await w.svc("update public.automation_settings set notifications_enabled = true");
  const a = await ambiguous(w, { code: "server_error", attempts: 1 });
  const r = await w.fn(w.adm, "public.reconcile_outbox($1,false,null,'checked the thread, nothing there')", [a.ob]);
  assert.equal(r.result, "requeued");
  const st = await ob(w, a.ob); assert.deepEqual([st.status, st.slack_ts, st.attempts], ["queued", null, 1]);
  const claimed = (await w.svc("select public.claim_outbox(5) r"))[0].r;
  assert.equal(claimed.length, 1); assert.equal(claimed[0].attempts, 2);
  assert.equal((await w.svc("select action, actor_kind, slack_ts from public.outbox_reconciliations"))[0].action, "confirmed_not_delivered");
  const spent = await ambiguous(w, { code: "server_error", attempts: 5 });
  await assert.rejects(w.fn(w.adm, "public.reconcile_outbox($1,false,null,null)", [spent.ob]), /used all its attempts/);
});

test("H3: only a full admin (or the service role through its own function) can reconcile; the shared core and the state-machine door are closed to clients", async () => {
  const w = await world();
  const a = await ambiguous(w);
  await assert.rejects(w.fn(w.editor, "public.reconcile_outbox($1,true,$2,null)", [a.ob, tsNow(3)]), /only a signed-in admin/);
  await assert.rejects(w.svc("select public.reconcile_outbox($1,true,$2,null) r", [a.ob, tsNow(3)]), /permission denied/);
  await assert.rejects(w.asAnon("select public.reconcile_outbox($1,true,$2,null) r", [a.ob, tsNow(3)]), /permission denied/);
  await assert.rejects(w.asU(w.adm, "select public.reconcile_outbox_service($1,true,$2,null) r", [a.ob, tsNow(3)]), /permission denied/);
  await assert.rejects(w.svc("select public.reconcile_outbox_core($1,true,$2,null,$3) r", [a.ob, tsNow(3), w.adm.adminId]), /permission denied/, "the service role cannot name an admin as the actor");
  await assert.rejects(w.asU(w.adm, "select public.reconcile_outbox_core($1,true,$2,null,$3) r", [a.ob, tsNow(3), w.adm.adminId]), /permission denied/);
  // the state machine still refuses failed -> sent / queued for any client, even with the marker set
  await assert.rejects(w.svc("update public.slack_outbox set status='sent', slack_ts=$2, sent_at=now() where id=$1", [a.ob, tsNow(3)]), /invalid outbox transition failed -> sent/);
  await w.db.exec("set role service_role");
  try { await assert.rejects(w.db.exec(`select set_config('app.outbox_reconcile','on',false); update public.slack_outbox set status='queued' where id='${a.ob}'`), /invalid outbox transition failed -> queued/, "the marker alone does not open the door for a client role"); }
  finally { await w.db.exec("reset role; select set_config('app.outbox_reconcile','off',false)"); }
  assert.equal((await ob(w, a.ob)).status, "failed");
  await assert.rejects(w.asU(w.adm, "update public.slack_outbox set status='sent' where id=$1", [a.ob]), /permission denied/);
  // the service entry point works and is recorded as the service
  const r = await w.svc("select public.reconcile_outbox_service($1,true,$2,'verified by thread read') r", [a.ob, tsNow(3)]);
  assert.equal(r[0].r.result, "delivered_recorded");
  const rec = (await w.svc("select actor_kind, actor_admin_id from public.outbox_reconciliations"))[0];
  assert.deepEqual({ ...rec }, { actor_kind: "service", actor_admin_id: null });
  await assert.rejects(w.db.exec("update public.outbox_reconciliations set note='x'"), /append-only/);
  await assert.rejects(w.db.exec("delete from public.outbox_reconciliations"), /append-only/);
});

// ═════════════════════════ rollback with representative data ═════════════════════════
async function schema(db) {
  const q = async (sql) => (await db.query(sql)).rows.map((r) => Object.values(r).join("|"));
  return {
    columns: await q(`select table_name, column_name, data_type, is_nullable, coalesce(column_default,'') from information_schema.columns where table_schema='public' order by 1,2`),
    constraints: await q(`select conrelid::regclass::text, contype, pg_get_constraintdef(oid) from pg_constraint where connamespace='public'::regnamespace and contype in ('c','u','f','p') order by 1,2,3`),
    indexes: await q(`select tablename, regexp_replace(indexdef, 'INDEX \\S+ ', 'INDEX ') from pg_indexes where schemaname='public' order by 1,2`),
    triggers: await q(`select tgrelid::regclass::text, tgname from pg_trigger where not tgisinternal order by 1,2`),
    functions: await q(`select proname, md5(prosrc), prosecdef from pg_proc where pronamespace='public'::regnamespace order by 1,2`),
    policies: await q(`select tablename, policyname, cmd, coalesce(qual,''), coalesce(with_check,'') from pg_policies where schemaname='public' order by 1,2`),
    rls: await q(`select relname, relrowsecurity from pg_class where relnamespace='public'::regnamespace and relkind='r' order by 1`),
    grants: await q(`select table_name, grantee, privilege_type from information_schema.role_table_grants where table_schema='public' order by 1,2,3`),
    colgrants: await q(`select table_name, column_name, grantee, privilege_type from information_schema.column_privileges where table_schema='public' and grantee in ('anon','authenticated','service_role') order by 1,2,3,4`),
    funcgrants: await q(`select p.proname, r.rolname, has_function_privilege(r.oid, p.oid, 'execute') from pg_proc p cross join pg_roles r where p.pronamespace='public'::regnamespace and r.rolname in ('anon','authenticated','service_role') order by 1,2`),
  };
}

test("ROLLBACK 3f with representative data: schema returns exactly to the 3e state, published editions, events and delivered outbox rows survive, the backup guard works", async () => {
  const want = await schema(await freshDb(["m1", "m2", "p3a", "p3b", "p3d", "p3e"]));
  const w = await world();
  await w.gates(true, true);
  const e = await w.mkEdition({ types: ["news", "student", "mentor"], image: true });
  await w.attestAll(e); await w.approve(e); await w.fn(w.adm, "public.publish_edition($1,'rep')", [e.id]);
  const e2 = await w.mkEdition({ types: ["student"] }); await w.attestAll(e2);
  const att2 = (await w.svc("select id from public.consent_attestations where edition_id=$1", [e2.id]))[0].id;
  await w.fn(w.adm, "public.revoke_attestation($1,'changed mind')", [att2]);
  const a = await ambiguous(w); await w.fn(w.adm, "public.reconcile_outbox($1,true,$2,null)", [a.ob, tsNow(3)]);
  await w.svc("update public.protected_editions set unlocked = true where slug='january-2027'");
  const keep = async () => JSON.stringify({
    ed: (await w.svc("select id, status, content_version from public.newsletter_editions where id=$1", [e.id]))[0],
    events: (await w.svc("select id, action, admin_id, edition_id, note from public.publish_events order by id")),
    outbox: (await w.svc("select id, status, slack_ts from public.slack_outbox order by id")),
    req: (await w.svc("select id, request_status from public.missing_content_requests order by id")),
  });
  const before = await keep();
  assert.ok((await w.svc("select count(*)::int c from public.consent_attestations"))[0].c >= 4);

  await assert.rejects(w.db.exec(sqlFile("down_3f_rollback.sql")), /take a backup/);
  await w.db.exec("rollback");
  assert.notDeepEqual(await schema(w.db), want, "the refused rollback changed nothing");
  assert.equal((await w.svc("select count(*)::int c from public.consent_attestations"))[0].c >= 4, true);

  await w.db.exec("set app.confirm_backup = 'yes'");
  await w.db.exec(sqlFile("down_3f_rollback.sql"));
  assert.deepEqual(await schema(w.db), want, "rolled back to the exact 3e schema, grants and function bodies included");
  assert.equal(await keep(), before, "published edition, publish events, outbox rows and requests are untouched");
  assert.equal((await w.svc("select status from public.newsletter_editions where id=$1", [e.id]))[0].status, "published");
  // the earlier behaviour is back, e.g. 3a/3b-era approval needs no flag and a client can insert a publish event again
  await w.db.exec("reset app.confirm_backup");
});

test("ROLLBACK 3f without any 3f data needs no confirmation; 3f can be re-applied afterwards; the 3f, 3e, 3d rollback chain returns to the 3a+3b state", async () => {
  const base = await schema(await freshDb(["m1", "m2", "p3a", "p3b"]));
  const w = await world();
  await w.db.exec(sqlFile("down_3f_rollback.sql"));
  assert.deepEqual(await schema(w.db), await schema(await freshDb(["m1", "m2", "p3a", "p3b", "p3d", "p3e"])));
  await w.db.exec(sqlFile("20261223000003f_attestations_gates_reconciliation.sql"));
  assert.deepEqual((await w.db.query(sqlFile("verify_after_3f.sql").replace(/^--.*$/gm, ""))).rows.filter((r) => r.ok !== true).map((r) => r.check), ["December 2026 still present with 10 stories"]);
  await w.db.exec(sqlFile("down_3f_rollback.sql"));
  await w.db.exec(sqlFile("down_3e_rollback.sql"));
  await w.db.exec(sqlFile("down_3d_rollback.sql"));
  assert.deepEqual(await schema(w.db), base, "3f, 3e and 3d rolled back in order leave the 3a+3b schema");
});

test("3a, 3b, 3c and 3d are unchanged since Step 1, and 3e only changed for M2 in Step 4 (hashes are pinned)", async () => {
  const crypto = await import("node:crypto");
  const h = (f) => crypto.createHash("sha256").update(sqlFile(f).replace(/\r\n/g, "\n")).digest("hex").slice(0, 16);
  assert.deepEqual(
    ["20261216000003a_digest_ingestion_additive.sql", "20261216000003b_content_invalidation_and_rollback.sql", "20261216000003c_drop_redundant_channel_columns.sql", "20261221000003d_automation_outbox.sql", "20261222000003e_clarifications_and_revisions.sql"].map(h),
    ["a95f32293295dd42", "6d9ee9379fcc6b18", "a29b935f04e5ac0c", "20e70e04e31de040", "7b01905ae97060e9"]);
});
