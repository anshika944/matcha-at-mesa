// The dashboard's consent and reconciliation services (src/lib/workflow/attestations.ts) against the combined 3a..3g database (PGlite, local only):
// the same code the server actions call, with a real signed-in session, RLS and the database functions. Fake Slack data only; nothing leaves this process.
import test from "node:test";
import assert from "node:assert/strict";
import { freshDb, addAdmin } from "../../db-testing/harness.mjs";
import { pgliteSupabase } from "../../db-testing/pglite-supabase.mjs";
import * as att from "../../workflow/attestations.ts";
import * as svc from "../../workflow/service.ts";

process.env.FEATURE_APPROVALS = "1"; process.env.FEATURE_PUBLISHING = "1";
const CH = "C0CN3CL9Y1Z", ANSHIKA = "U0C3CJ4NT52";
const BODY = 'Priya Nair, a second year BBA student, built a recycling programme. She said "we started with three bins and ended with forty" about it.';

async function setup() {
  const db = await freshDb(["m1", "m2", "p3a", "p3b", "p3d", "p3e", "p3f", "p3g"], { sample: true });
  const a = await addAdmin(db, { role: "admin", slack: ANSHIKA, name: "Anshika" });
  const e = await addAdmin(db, { role: "editor", slack: null, name: "Editor" });
  const sbA = pgliteSupabase(db, { role: "authenticated", userId: a.userId });
  const sbE = pgliteSupabase(db, { role: "authenticated", userId: e.userId });
  const admin = { id: a.adminId, name: "Anshika", email: "a@example.test", role: "admin", slack_user_id: ANSHIKA };
  const editor = { id: e.adminId, name: "Editor", email: "e@example.test", role: "editor", slack_user_id: null };
  await db.exec(`insert into public.newsletter_editions (title, slug, month, year, status) values ('T','march-2091',3,2091,'awaiting_admin_approval')`);
  await db.exec(`insert into public.newsletter_stories (edition_id, section_id, story_type, headline, full_content, source_type, editorial_status, display_order)
                 select e.id, s.id, 'student', 'Recycling story', '${BODY.replace(/'/g, "''")}', 'admin', 'approved', 1 from public.newsletter_editions e join public.newsletter_sections s on s.edition_id=e.id and s.section_key='students' where e.slug='march-2091'`);
  const q = async (sql, p = []) => (await db.query(sql, p)).rows;
  const ed = (await q("select id from public.newsletter_editions where slug='march-2091'"))[0].id;
  const story = (await q("select id from public.newsletter_stories where edition_id=$1", [ed]))[0].id;
  return { db, q, sbA, sbE, admin, editor, ed, story };
}
const input = (story, over = {}) => ({ storyId: story, kind: "student_consent", scope: "name_and_quote", use: "newsletter", person: "Priya Nair", attribution: "second year BBA student", evidence: "signed form on file, ref A1", ...over });

test("services: editors are refused in the application layer and by the database; a full admin records consent; the report and blockers follow", async () => {
  const w = await setup();
  assert.equal((await att.attestConsent(w.sbE, w.editor, input(w.story))).ok, false);
  const direct = await w.sbE.rpc("attest_consent", { p_story: w.story, p_kind: "student_consent", p_scope: "name_and_quote", p_use: "newsletter", p_person: "Priya Nair", p_attribution: "second year BBA student", p_evidence: "signed form on file, ref A1" });
  assert.match(direct.error.message, /only a signed-in admin/, "the database refuses an editor even if the application check were bypassed");
  let panel = await att.loadEditionPanel(w.sbA, { editionId: w.ed, status: "awaiting_admin_approval", year: 2091, fallbackBlockers: [], requests: [] });
  assert.equal(panel.panel.consent.missing, 1);
  assert.match(panel.panel.reasons.join(" "), /no recorded student consent/);
  const r = await att.attestConsent(w.sbA, w.admin, input(w.story));
  assert.equal(r.ok, true, r.error);
  panel = await att.loadEditionPanel(w.sbA, { editionId: w.ed, status: "awaiting_admin_approval", year: 2091, fallbackBlockers: [], requests: [] });
  assert.equal(panel.panel.consent.missing, 0);
  assert.equal(panel.consent.rows[0].state, "valid");
  assert.equal(panel.consent.rows[0].attested_by, "Anshika");
  assert.equal(panel.consent.events.length, 1);
  assert.equal(panel.counts.consentIssues, 0);
  // bad input is refused before the database, with a plain message
  assert.match((await att.attestConsent(w.sbA, w.admin, input(w.story, { person: "x" }))).error, /name/);
  assert.match((await att.attestConsent(w.sbA, w.admin, input(w.story, { evidence: "ok" }))).error, /evidence/i);
});

test("services: a material edit flags the record, blocks approval with the exact reason, replace clears it, revoke blocks again", async () => {
  const w = await setup();
  await att.attestConsent(w.sbA, w.admin, input(w.story));
  await w.db.exec("update public.automation_settings set approvals_enabled = true, publishing_enabled = true");
  await w.db.query("update public.newsletter_stories set full_content = $2 where id = $1", [w.story, BODY.replace("forty", "forty-five")]);
  await w.db.exec("update public.newsletter_stories set editorial_status='approved'");
  let p = await att.loadEditionPanel(w.sbA, { editionId: w.ed, status: "awaiting_admin_approval", year: 2091, fallbackBlockers: [], requests: [] });
  assert.equal(p.panel.consent.requiresReview, 1);
  assert.match(p.panel.reasons.join(" "), /requires review/);
  assert.deepEqual(p.consent.rows[0].reasons, ["quote_changed"]);
  const refused = await svc.decideEdition(w.sbA, w.admin, "march-2091", "approved", "");
  assert.equal(refused.ok, false, "approval is refused while the record requires review");
  const id = p.consent.rows[0].attestation_id;
  const re = await att.reattestConsent(w.sbA, w.admin, id, { scope: "name_and_quote", use: "newsletter", person: "Priya Nair", attribution: "second year BBA student", evidence: "student re-confirmed the new quote by email, ref A2" });
  assert.equal(re.ok, true, re.error);
  assert.equal((await svc.decideEdition(w.sbA, w.admin, "march-2091", "approved", "")).ok, true);
  p = await att.loadEditionPanel(w.sbA, { editionId: w.ed, status: "approved", year: 2091, fallbackBlockers: [], requests: [] });
  const cur = p.consent.rows[0].attestation_id;
  const rv = await att.revokeConsent(w.sbA, w.admin, cur, "student withdrew consent");
  assert.equal(rv.ok, true, rv.error);
  assert.equal((await w.q("select status from public.newsletter_editions where id=$1", [w.ed]))[0].status, "awaiting_admin_approval", "revoking withdrew the approval");
  assert.equal((await att.revokeConsent(w.sbA, w.admin, cur, "again")).ok, false);
  p = await att.loadEditionPanel(w.sbA, { editionId: w.ed, status: "awaiting_admin_approval", year: 2091, fallbackBlockers: [], requests: [] });
  assert.equal(p.panel.consent.revoked, 1);
  assert.deepEqual(p.consent.events.map((e) => e.event).sort(), ["attested", "flagged_review", "reattested", "revoked"]);
});

test("services: ambiguous sends are listed with their digest, can be confirmed delivered once, or requeued once; history shows both", async () => {
  const w = await setup();
  await w.q("insert into public.slack_digests (digest_id, edition_key, edition_id, channel_id, root_ts, poster_user_id, poster_app_id, header, ingest_status) values ('MBD-2091-03-20910301','2091-03',$1,$2,'1790000001.000100','U0ARV4NN000','A08SF47R6P4','{}'::jsonb,'drafted')", [w.ed, CH]);
  const mk = async (key) => {
    const id = (await w.q("insert into public.slack_outbox (kind, dedupe_key, digest_id, channel_id, thread_ts, body) values ('missing_info_request',$1,'MBD-2091-03-20910301',$2,'1790000001.000100','hello <@U0C3CJ4NT52>') returning id", [key, CH]))[0].id;
    await w.q("update public.slack_outbox set status='sending', attempts=1, claimed_at=now() where id=$1", [id]);
    await w.q("update public.slack_outbox set status='failed', last_error_code='ambiguous_send' where id=$1", [id]);
    return id;
  };
  const a = await mk("k1"), b = await mk("k2");
  let n = await att.loadNotifications(w.sbA, w.ed);
  assert.equal(n.unknown.length, 2);
  assert.equal((await att.loadEditionPanel(w.sbA, { editionId: w.ed, status: "draft", year: 2091, fallbackBlockers: [], requests: [] })).panel.ambiguous, 2);
  assert.equal((await att.reconcileNotification(w.sbE, w.editor, a, true, "1800000001.000100", "")).ok, false);
  assert.match((await att.reconcileNotification(w.sbA, w.admin, a, true, "not-a-timestamp", "")).error, /timestamp/);
  assert.match((await att.reconcileNotification(w.sbA, w.admin, b, false, "", "x")).error, /what you checked/);
  const ts = `${Math.floor(Date.now() / 1000) + 2}.000100`;
  assert.equal((await att.reconcileNotification(w.sbA, w.admin, a, true, ts, "found in thread")).ok, true);
  const dup = await att.reconcileNotification(w.sbA, w.admin, a, true, ts, "");
  assert.equal(dup.ok, false); assert.match(dup.error, /already reconciled|not waiting/);
  assert.equal((await att.reconcileNotification(w.sbA, w.admin, b, false, "", "looked in the thread, nothing there")).ok, true);
  n = await att.loadNotifications(w.sbA, w.ed);
  assert.equal(n.unknown.length, 0, "both are out of the unknown list (one sent, one queued)");
  assert.deepEqual(n.history.map((h) => h.action).sort(), ["confirmed_delivered", "confirmed_not_delivered"]);
  assert.ok(n.history.every((h) => h.actor === "Anshika"));
  await w.q("update public.slack_outbox set status='sending', attempts=2, claimed_at=now() where id=$1", [b]);
  await w.q("update public.slack_outbox set status='failed', last_error_code='network_error' where id=$1", [b]);
  n = await att.loadNotifications(w.sbA, w.ed);
  assert.equal(n.unknown.length, 1); assert.equal(n.unknown[0].requeued, true, "the second failure cannot be requeued again");
  assert.match((await att.reconcileNotification(w.sbA, w.admin, b, false, "", "looked again, still nothing")).error, /already requeued once/);
});

test("services: without migrations 3f and 3g every loader reports unavailable and nothing throws", async () => {
  const db = await freshDb(["m1", "m2", "p3a", "p3b", "p3d", "p3e"]);
  const a = await addAdmin(db, { role: "admin", slack: ANSHIKA, name: "Anshika" });
  const sb = pgliteSupabase(db, { role: "authenticated", userId: a.userId });
  const c = await att.loadConsent(sb, "00000000-0000-0000-0000-000000000000");
  assert.equal(c.available, false);
  const r = await att.attestConsent(sb, { id: a.adminId, name: "A", email: "a@example.test", role: "admin", slack_user_id: null }, input("00000000-0000-0000-0000-000000000000"));
  assert.equal(r.ok, false); assert.match(r.error, /3g|3f/);
});
