// DASHBOARD service-layer tests (Phase 3) against PGlite: real migrations incl. 3d/3e, the signed-in admin session, the real revisions.ts code. No Supabase, Slack or network.
import test, { before } from "node:test";
import assert from "node:assert/strict";
import { freshDb, addAdmin, sampleSlot } from "../harness.mjs";

const NIDHI = "U0B2DH0MZ2A", ANSHIKA = "U0C3CJ4NT52", CH = "C0CN3CL9Y1Z";
let db, adminA, editor, n = 0;
const svc = async (q, p = []) => { await db.exec("set role service_role"); try { return (await db.query(q, p)).rows; } finally { await db.exec("reset role"); } };

before(async () => {
  db = await freshDb(["m1", "m2", "p3a", "p3b", "p3d", "p3e"], { sample: true });
  adminA = await addAdmin(db, { role: "admin", slack: ANSHIKA, name: "Anshika" });
  await addAdmin(db, { role: "admin", slack: NIDHI, name: "Nidhi" });
  editor = await addAdmin(db, { role: "editor", slack: null, name: "Editor" });
});

/** An edition with a drafted digest, ONE story that needs the given fields, a request and a SENT outbox message (slack ts 1800000001.000100). */
async function world({ fields = ["publisher", "link"], edStatus = "draft_generated", storyStatus = "draft", december = false } = {}) {
  n++;
  const { year, mo, mm, slug: s } = sampleSlot(n);
  const ed = (await svc("insert into public.newsletter_editions (title, slug, month, year, status) values ($1,$2,$3,$4,'draft') returning id", [`T ${s}`, s, mo, year]))[0];
  const sec = (await svc("select id from public.newsletter_sections where edition_id=$1 and section_key='news'", [ed.id]))[0].id;
  const st = (await svc(`insert into public.newsletter_stories (edition_id, section_id, story_type, headline, short_description, full_content, source_type, editorial_status, content_origin, display_order, missing_info)
    values ($1,$2,'news','Original headline','Original summary text here.','Original body','slack',$3,'ai_generated',1,$4) returning id`,
    [ed.id, sec, storyStatus, JSON.stringify(fields.map((f) => ({ field: f, why: "x", origin: "rule" })))]))[0].id;
  const digestId = `MBD-${year}-${mm}-${year}${mm}01`, root = `18${String(n).padStart(8, "0")}.000100`;
  await svc("insert into public.slack_digests (digest_id, edition_key, edition_id, channel_id, root_ts, poster_user_id, poster_app_id, header, ingest_status) values ($1,$2,$3,$4,$5,'U0ARV4NN000','A08SF47R6P4','{}'::jsonb,'drafted')",
    [digestId, `${year}-${mm}`, ed.id, CH, root]);
  const digestRow = (await svc("select id from public.slack_digests where digest_id=$1", [digestId]))[0].id;
  const ref = `${year}-${mm}-001`, obTs = `1800000001.${String(n).padStart(6, "0")}`;
  await svc("insert into public.digest_items (digest_row_id, ref, section_key, summary_ai, parsed, story_id, processing_status) values ($1,$2,'news','s','{}'::jsonb,$3,'needs_info')", [digestRow, ref, st]);
  const ob = (await svc("insert into public.slack_outbox (kind, dedupe_key, digest_id, channel_id, thread_ts, body) values ('missing_info_request',$1,$2,$3,$4,'x') returning id", [`k${n}`, digestId, CH, root]))[0].id;
  await svc("update public.slack_outbox set status='sending', attempts=1, claimed_at=now() where id=$1", [ob]);
  await svc("update public.slack_outbox set status='sent', slack_ts=$2, sent_at=now() where id=$1", [ob, obTs]);
  const rq = (await svc(`insert into public.missing_content_requests (edition_id, section_id, story_id, request_description, requested_from, fields_needed, digest_id, digest_item_ref, request_key, request_status, outbox_id)
    values ($1,$2,$3,'d','x',$4,$5,$6,$7,'sent',$8) returning id`,
    [ed.id, sec, st, JSON.stringify(fields.map((f) => ({ field: f, why: "x" }))), digestId, ref, `${digestId}:${ref}`, ob]))[0].id;
  if (edStatus !== "draft") await svc("update public.newsletter_editions set status=$1 where id=$2", [edStatus, ed.id]);
  if (december) {   // the outbox guard refuses to queue for december-2026, so the edition is renamed only AFTER the world exists
    await svc("update public.newsletter_editions set slug = 'old-' || $1 where slug='december-2026'", [String(3000 + n)]);
    await svc("update public.newsletter_editions set slug='december-2026' where id=$1", [ed.id]);
  }
  return { edId: ed.id, slug: s, storyId: st, digestId, root, ref, reqId: rq, obId: ob, obTs };
}
let msg = 0;
const mts = () => `1800000${String(100 + ++msg).padStart(3, "0")}.000100`;
const clar = (w, o = {}) => svc("select public.apply_clarification($1::jsonb) as r", [JSON.stringify({
  channel: CH, thread_ts: w.root, message_ts: mts(), user: ANSHIKA, ref: w.ref, field: "publisher", value: "The Example Times", message_at: "2027-01-15T09:00:00Z", ...o })]).then((r) => r[0].r);
const count = async (t, where = "true") => (await svc(`select count(*)::int c from public.${t} where ${where}`))[0].c;

// ═════════════════════════ clarification answers ═════════════════════════
async function answered(opts) { const w = await world(opts); await clar(w); const r = (await svc("select id from public.request_responses where request_id=$1", [w.reqId])).map((x) => x.id); return { ...w, rids: r }; }
const hash = async (id) => (await svc("select public.story_content_hash($1) h", [id]))[0].h;
const propose = async (w, o = {}) => (await svc("select public.create_revision_proposal($1::jsonb) r", [JSON.stringify({
  story_id: w.storyId, base_hash: o.base_hash ?? await hash(w.storyId), response_ids: o.rids ?? w.rids, provider: "mock", headline: "Proposed headline", short_description: "Proposed summary.", full_content: "Proposed body",
  external_url: "https://example.com/story", missing: [], warnings: [], ...o.over })]))[0].r;

import { pgliteSupabase } from "../pglite-supabase.mjs";
import { acceptRevision, discardRevision, loadRevisionDetail, loadRevisionList, loadClarifications, loadEditionAudit, loadOverview, normaliseFields } from "../../workflow/revisions.ts";

const profile = (a, role) => ({ id: a.adminId, name: role, email: role + "@mesaschool.co", role, slack_user_id: null });
const sbAs = (u) => pgliteSupabase(db, { role: "authenticated", userId: u.userId });
const story = async (id) => (await svc("select headline, short_description, full_content, external_url, editorial_status from public.newsletter_stories where id=$1", [id]))[0];
const withProposal = async (o = {}) => { const w = await answered(o); const p = await propose(w); assert.equal(p.result, "proposed"); const id = (await svc("select id from public.story_revisions where story_id=$1 and status='proposed'", [w.storyId]))[0].id; return { ...w, revId: id }; };

test("the review screen data: original, current, proposed, answers used, revision number and status", async () => {
  const w = await withProposal();
  const d = await loadRevisionDetail(sbAs(adminA), w.slug, w.revId);
  assert.ok(d); assert.equal(d.revision.status, "proposed"); assert.equal(d.revision.revision_no, 1); assert.equal(d.current, true);
  const h = d.fields.find((f) => f.field === "headline");
  assert.equal(h.current, "Original headline"); assert.equal(h.proposed, "Proposed headline"); assert.ok(h.changed);
  assert.deepEqual(d.explanation.answersUsed, [{ field: "publisher", value: "The Example Times" }]);
  assert.equal(d.protectedEdition, false); assert.equal(d.closed, false);
});
test("an unknown or foreign revision id yields nothing, not an error page with data", async () => {
  const a = await withProposal(), b = await withProposal();
  assert.equal(await loadRevisionDetail(sbAs(adminA), a.slug, b.revId), null);
  assert.equal(await loadRevisionDetail(sbAs(adminA), a.slug, "not-a-uuid"), null);
});
test("an editor can read but cannot accept or discard; nothing changes (server side)", async () => {
  const w = await withProposal();
  assert.ok(await loadRevisionDetail(sbAs(editor), w.slug, w.revId));
  const before_ = await story(w.storyId);
  const a = await acceptRevision(sbAs(editor), profile(editor, "editor"), w.revId, ["headline"]); assert.equal(a.ok, false);
  const d = await discardRevision(sbAs(editor), profile(editor, "editor"), w.revId, "no"); assert.equal(d.ok, false);
  // even if the application check were bypassed, the database refuses an editor
  const raw = await sbAs(editor).rpc("accept_revision", { p_revision: w.revId, p_fields: ["headline"] }); assert.ok(raw.error, "database must refuse the editor");
  const raw2 = await sbAs(editor).rpc("discard_revision", { p_revision: w.revId, p_reason: null }); assert.ok(raw2.error);
  assert.deepEqual(await story(w.storyId), before_);
  assert.equal(await count("story_revisions", `id='${w.revId}' and status='proposed'`), 1);
  assert.equal(await count("admin_audit_log", `revision_id='${w.revId}'`), 0);
});
test("a signed-out (anon) caller cannot read or decide", async () => {
  const w = await withProposal();
  const anon = pgliteSupabase(db, { role: "anon" });
  assert.equal(await loadRevisionDetail(anon, w.slug, w.revId), null);
  assert.ok((await anon.rpc("accept_revision", { p_revision: w.revId, p_fields: ["headline"] })).error);
});
test("accept applies ONLY the chosen fields, keeps the AI original, withdraws approval and audits it", async () => {
  const w = await withProposal({ storyStatus: "approved" });
  const r = await acceptRevision(sbAs(adminA), profile(adminA, "admin"), w.revId, ["headline"]);
  assert.equal(r.ok, true, JSON.stringify(r));
  const s = await story(w.storyId);
  assert.equal(s.headline, "Proposed headline"); assert.equal(s.full_content, "Original body", "unselected field untouched"); assert.equal(s.short_description, "Original summary text here.");
  assert.notEqual(s.editorial_status, "approved", "a content change withdraws approval");
  assert.equal((await svc("select status from public.story_revisions where id=$1", [w.revId]))[0].status, "accepted");
  const audit = await loadEditionAudit(sbAs(adminA), w.edId);
  assert.equal(audit.rows.filter((x) => x.action === "revision_accepted").length, 1);
  assert.ok(!JSON.stringify(audit.rows).includes("Proposed headline"), "audit stores field names, never the text");
  assert.equal((await svc("select status from public.newsletter_editions where id=$1", [w.edId]))[0].status !== "published", true, "accepting never publishes");
  assert.equal(await count("slack_outbox", `kind <> 'missing_info_request' and digest_id='${w.digestId}'`), 0, "accepting queues nothing for Slack");
});
test("stale: an admin edit made after the proposal is never overwritten, and the proposal is superseded", async () => {
  const w = await withProposal();
  await svc("update public.newsletter_stories set headline='Admin hand-edited headline' where id=$1", [w.storyId]);
  const detail = await loadRevisionDetail(sbAs(adminA), w.slug, w.revId);
  assert.equal(detail.current, false, "the screen is told the proposal is out of date");
  const r = await acceptRevision(sbAs(adminA), profile(adminA, "admin"), w.revId, ["headline", "full_content"]);
  assert.equal(r.ok, false); assert.match(r.error, /edited after/i);
  const s = await story(w.storyId);
  assert.equal(s.headline, "Admin hand-edited headline"); assert.equal(s.full_content, "Original body");
  assert.equal((await svc("select status from public.story_revisions where id=$1", [w.revId]))[0].status, "superseded");
  const audit = await loadEditionAudit(sbAs(adminA), w.edId);
  assert.equal(audit.rows.filter((x) => x.action === "revision_stale_refused").length, 1);
});
test("discard keeps the proposal in history, leaves the story alone, and is audited", async () => {
  const w = await withProposal({ storyStatus: "approved" });
  const before_ = await story(w.storyId);
  const r = await discardRevision(sbAs(adminA), profile(adminA, "admin"), w.revId, "not accurate");
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(await story(w.storyId), before_, "story byte-for-byte unchanged, approval kept");
  assert.equal((await svc("select status from public.story_revisions where id=$1", [w.revId]))[0].status, "discarded");
  const list = await loadRevisionList(sbAs(adminA), w.edId);
  assert.ok(list.items.some((i) => i.id === w.revId && i.status === "discarded"), "still listed in history");
  const again = await discardRevision(sbAs(adminA), profile(adminA, "admin"), w.revId, "twice"); assert.equal(again.ok, false, "cannot decide the same proposal twice");
});
test("accepting an already-decided revision is refused and changes nothing", async () => {
  const w = await withProposal();
  assert.equal((await acceptRevision(sbAs(adminA), profile(adminA, "admin"), w.revId, ["headline"])).ok, true);
  const again = await acceptRevision(sbAs(adminA), profile(adminA, "admin"), w.revId, ["full_content"]); assert.equal(again.ok, false);
  assert.equal((await story(w.storyId)).full_content, "Original body");
});
test("clarification view shows awaited fields, validated answers and the audit; consent stays dashboard-only", async () => {
  const w = await answered({ fields: ["publisher", "link", "photo_clearance"] });
  const v = await loadClarifications(sbAs(adminA), w.edId);
  assert.equal(v.available, true);
  const r = v.requests.find((x) => x.id === w.reqId);
  assert.equal(r.answered.publisher.value, "The Example Times"); assert.ok(!r.answered.link);
  assert.ok(r.dashboardOnly.includes("photo_clearance"));
  assert.ok(v.audit.some((a) => a.outcome === "accepted"));
  // a Slack reply can never record consent or clearance
  const bad = await clar(w, { field: "photo_clearance", value: "yes" });
  assert.notEqual(bad.result, "accepted"); assert.equal(await count("request_responses", `request_id='${w.reqId}' and field='photo_clearance'`), 0);
});
test("overview counts match the data", async () => {
  const w = await withProposal();
  const stories = await svc("select id,section_id,editorial_status,deleted_at from public.newsletter_stories where edition_id=$1", [w.edId]);
  const sections = await svc("select * from public.newsletter_sections where edition_id=$1", [w.edId]);
  const reqs = await svc("select * from public.missing_content_requests where edition_id=$1", [w.edId]);
  const o = await loadOverview(sbAs(adminA), w.edId, stories, sections, reqs);
  assert.equal(o.pendingProposals, 1); assert.equal(o.totalStories ?? stories.length, 1);
});
test("protected settings cannot be changed from the dashboard session; sample isolation holds", async () => {
  const s = sbAs(adminA);
  const get = async () => (await svc("select environment, admin_slack_ids, request_channel_id, approval_channel_id, notifications_enabled from public.automation_settings where id=1"))[0];
  const before_ = await get();
  for (const patch of [{ environment: before_.environment === "staging" ? "production" : "staging" }, { admin_slack_ids: ["UEVIL"] }, { request_channel_id: "C0EVIL" }, { approval_channel_id: "C0EVIL" }, { notifications_enabled: true }]) {
    await s.from("automation_settings").update(patch).eq("id", 1);
    assert.deepEqual(await get(), before_, "protected setting changed through the dashboard: " + JSON.stringify(patch));
  }
  const w = await withProposal();
  const pub = await svc("update public.newsletter_editions set status='published' where id=$1 returning id", [w.edId]).then(() => "ok", (e) => String(e.message));
  assert.notEqual(pub, "ok", "a sample edition can never be published");
});
test("recovery: accepting with no fields or a bad id returns a clear error and changes nothing", async () => {
  const w = await withProposal();
  assert.equal((await acceptRevision(sbAs(adminA), profile(adminA, "admin"), w.revId, [])).ok, false);
  assert.equal((await acceptRevision(sbAs(adminA), profile(adminA, "admin"), "nope", ["headline"])).ok, false);
  assert.deepEqual(normaliseFields(["status", "headline"]), ["headline"]);
  assert.equal((await acceptRevision(sbAs(adminA), profile(adminA, "admin"), w.revId, ["headline"])).ok, true, "the screen is still usable after an error");
});
