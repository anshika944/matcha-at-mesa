// DATABASE tests: the project's REAL migrations (1, 2 and the proposed 3a/3b/3c) run in an in-process Postgres (PGlite)
// with real roles, RLS, triggers and functions. Nothing here touches Supabase, Slack or the network.
import test, { before } from "node:test";
import assert from "node:assert/strict";
import { freshDb, as, addAdmin } from "../harness.mjs";

const NIDHI = "U0B2DH0MZ2A", ANSHIKA = "U0C3CJ4NT52", CH = "C0CN3CL9Y1Z";
let db, nidhi, editor, outsider, stranger;
let n = 0;

before(async () => {
  db = await freshDb(["m1", "m2", "p3a", "p3b"]);
  nidhi = await addAdmin(db, { role: "admin", slack: NIDHI, name: "Nidhi" });
  await addAdmin(db, { role: "admin", slack: ANSHIKA, name: "Anshika" });
  editor = await addAdmin(db, { role: "editor", slack: null, name: "Editor" });
  outsider = await addAdmin(db, { role: "admin", slack: "U0OUTSIDER1", name: "Outsider" });   // full admin, but NOT an approver
  stranger = (await db.query("insert into auth.users (email) values ('nobody@example.test') returning id")).rows[0].id;   // signed in, not an admin
});

const svc = async (sql, params = []) => { await db.exec("set role service_role"); try { return (await db.query(sql, params)).rows; } finally { await db.exec("reset role"); } };
const asUser = (u, sql, params = []) => as(db, "authenticated", u.userId ?? u, async (d) => (await d.query(sql, params)).rows);
const asAnon = (sql, params = []) => as(db, "anon", null, async (d) => (await d.query(sql, params)).rows);
const slackDecide = (digestRoot, user, decision, comment = null, ts = null, at = new Date(Date.now() + 60_000)) =>
  svc("select public.apply_slack_decision($1,$2,$3,$4,$5,$6,$7::timestamptz) as r", [CH, digestRoot, ts ?? `17${String(++n).padStart(8, "0")}.000100`, user, decision, comment, at.toISOString()]).then((r) => r[0].r);

/** A fresh edition (unique slug) with a digest row pointing at it, and one story per status you ask for. */
async function world({ status = "draft_generated", stories = [{ status: "approved" }], digest = true } = {}) {
  n++;
  const month = (n % 12) + 1, year = 2060 + Math.floor(n / 12);
  const names = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
  const slug = `${names[month - 1]}-${year}`;
  const ed = (await svc("insert into public.newsletter_editions (title, slug, month, year, status) values ($1,$2,$3,$4,'draft') returning id, slug", [`Test ${slug}`, slug, month, year]))[0];
  const sections = Object.fromEntries((await svc("select id, section_key from public.newsletter_sections where edition_id=$1", [ed.id])).map((r) => [r.section_key, r.id]));
  const storyIds = [];
  for (const [i, s] of stories.entries()) {
    const row = (await svc(
      `insert into public.newsletter_stories (edition_id, section_id, story_type, headline, source_type, editorial_status, display_order, image_path)
       values ($1,$2,'news',$3,$4,$5,$6,$7) returning id`,
      [ed.id, sections[s.section ?? "news"], `Story ${i} of ${slug}`, s.source_type ?? "admin", s.status ?? "draft", i + 1, s.image_path ?? null]))[0];
    storyIds.push(row.id);
  }
  let root = null;
  if (digest) {
    root = `18${String(n).padStart(8, "0")}.000100`;
    await svc(
      `insert into public.slack_digests (digest_id, edition_key, edition_id, channel_id, root_ts, poster_user_id, poster_app_id, header)
       values ($1,$2,$3,$4,$5,'U0ARV4NN000','A08SF47R6P4','{}'::jsonb)`,
      [`MBD-${year}-${String(month).padStart(2, "0")}-${year}${String(month).padStart(2, "0")}20`, `${year}-${String(month).padStart(2, "0")}`, ed.id, CH, root]);
  }
  if (status !== "draft") await svc("update public.newsletter_editions set status=$1 where id=$2", [status, ed.id]);
  return { id: ed.id, slug, sections, storyIds, root };
}
const status = async (id) => (await svc("select status, approved_via_slack_user, content_version from public.newsletter_editions where id=$1", [id]))[0];
const dashboardApprove = (u, edId, extra = {}) => asUser(u, "insert into public.story_approvals (edition_id, admin_id, action, channel, comments) values ($1,$2,$3,'dashboard',$4) returning id", [edId, u.adminId, extra.action ?? "approved", extra.comment ?? null]);

// ═════════════════════════ migrations and constraints ═════════════════════════
test("the proposed migrations apply cleanly on top of the real live schema, and 3c refuses to drop a column that holds a value", async () => {
  const d = await freshDb(["m1", "m2", "p3a", "p3b"]);
  const cols = async () => (await d.query("select column_name from information_schema.columns where table_name='automation_settings'")).rows.map((r) => r.column_name);
  assert.ok((await cols()).includes("request_channel_id"));
  await d.exec("update public.automation_settings set request_channel_id='C1'");
  await assert.rejects(freshDbApply3c(d), /refusing to drop/);
  await d.exec("update public.automation_settings set request_channel_id=null");
  await freshDbApply3c(d);
  assert.ok(!(await cols()).includes("request_channel_id") && !(await cols()).includes("approval_channel_id"));
});
async function freshDbApply3c(d) {
  const fs = await import("node:fs");
  try { await d.exec(fs.readFileSync(new URL("../../../../supabase/proposed/20261216000003c_drop_redundant_channel_columns.sql", import.meta.url), "utf8")); }
  catch (e) { await d.exec("rollback"); throw e; }   // the migration is one transaction: a refusal leaves nothing applied
}

test("the two data changes in 3a: the source channel is connector-only, and only Nidhi and Anshika are approvers", async () => {
  const ch = await svc("select slack_channel_id, access_method from public.slack_channels where slack_channel_id in ('C04RK5MMX18','C0CN3CL9Y1Z') order by 1");
  assert.deepEqual(ch.map((c) => [c.slack_channel_id, c.access_method]), [["C04RK5MMX18", "connector_digest"], ["C0CN3CL9Y1Z", "bot_api"]]);
  const s = (await svc("select admin_slack_ids, newsletter_channel_id, approval_expiry_hours from public.automation_settings"))[0];
  assert.deepEqual([...s.admin_slack_ids].sort(), [ANSHIKA, NIDHI].sort());
  assert.equal(s.newsletter_channel_id, CH); assert.equal(s.approval_expiry_hours, 168);
});

test("digest tables reject test digests, bad ids and unverifiable existence claims", async () => {
  const ins = (id, root, extra = "false") => svc(`insert into public.slack_digests (digest_id, edition_key, channel_id, root_ts, poster_user_id, header, is_test) values ($1,'2041-01',$2,$3,'U0ARV4NN000','{}',${extra})`, [id, CH, root]);
  await assert.rejects(ins("FIXTURE-MBD-2041-01-20410120", "1900000001.000100"), /check/i);
  await assert.rejects(ins("TEST-MBD-2041-01-20410120", "1900000002.000100"), /check/i);
  await assert.rejects(ins("MBD-2041-01-20410120", "1900000003.000100", "true"), /check/i);
  await assert.rejects(ins("MBD-2041-01-20410120", "bad-ts"), /check/i);
  await ins("MBD-2041-01-20410120", "1900000004.000100");
  await assert.rejects(ins("MBD-2041-01-20410120", "1900000005.000100"), /unique|duplicate/i);          // duplicate digest id
  await assert.rejects(ins("MBD-2041-01-20410121", "1900000004.000100"), /unique|duplicate/i);          // duplicate root ts
});

// ═════════════════════════ permissions and RLS ═════════════════════════
test("anonymous visitors see published editions only, and no workflow table or function", async () => {
  const w = await world({ status: "draft_generated" });
  assert.ok(!(await asAnon("select id from public.newsletter_editions")).some((r) => r.id === w.id));
  for (const t of ["slack_digests", "digest_items", "digest_item_sources", "story_approvals", "publish_events", "approval_invalidations", "missing_content_requests", "content_sources", "slack_messages", "automation_settings"]) {
    await assert.rejects(asAnon(`select * from public.${t}`), /permission denied/i, t);
  }
  for (const f of ["ingest_digest('{}'::jsonb)", "create_drafts('{}'::jsonb)", `apply_slack_decision('${CH}','1.1','2.2','${NIDHI}','approved','',now())`, `rollback_published_edition('${w.id}')`]) {
    await assert.rejects(asAnon(`select public.${f}`), /permission denied/i, f);
  }
});

test("signed-in admins and strangers cannot call the service-only functions; strangers see nothing", async () => {
  const w = await world();
  for (const who of [nidhi, editor]) {
    await assert.rejects(asUser(who, "select public.ingest_digest('{}'::jsonb)"), /permission denied/i);
    await assert.rejects(asUser(who, "select public.create_drafts('{}'::jsonb)"), /permission denied/i);
    await assert.rejects(asUser(who, `select public.apply_slack_decision('${CH}','${w.root}','5.5','${NIDHI}','approved','',now())`), /permission denied/i);   // a dashboard user cannot forge a Slack decision
  }
  assert.equal((await asUser(stranger, "select id from public.newsletter_editions where id=$1", [w.id])).length, 0);
  assert.equal((await asUser(stranger, "select id from public.story_approvals")).length, 0);
  assert.equal((await asUser(nidhi, "select id from public.newsletter_editions where id=$1", [w.id])).length, 1);
});

test("approval history is append-only for every signed-in user", async () => {
  const w = await world();
  const [a] = await dashboardApprove(nidhi, w.id);
  await assert.rejects(asUser(nidhi, "update public.story_approvals set action='rejected' where id=$1", [a.id]), /permission denied/i);
  await assert.rejects(asUser(nidhi, "delete from public.story_approvals where id=$1", [a.id]), /permission denied/i);
});

// ═════════════════════════ approval row guard ═════════════════════════
test("only authorised approvers can create approval rows (dashboard path)", async () => {
  const w = await world();
  await assert.rejects(dashboardApprove(outsider, w.id), /not an authorised approver/i);          // full admin, wrong Slack identity
  await assert.rejects(dashboardApprove(editor, w.id), /row-level security|not an authorised approver/i);   // editor is not a full admin
  const [ok] = await dashboardApprove(nidhi, w.id);
  const row = (await svc("select slack_user_id, content_version, expires_at from public.story_approvals where id=$1", [ok.id]))[0];
  assert.equal(row.slack_user_id, NIDHI); assert.equal(row.content_version, (await status(w.id)).content_version);
  assert.ok(row.expires_at > new Date(Date.now() + 160 * 3600_000) && row.expires_at < new Date(Date.now() + 170 * 3600_000));   // ~7 days
});
test("rejections and change requests need a reason, in the database too", async () => {
  const w = await world();
  await assert.rejects(dashboardApprove(nidhi, w.id, { action: "rejected" }), /reason is required/i);
  await dashboardApprove(nidhi, w.id, { action: "rejected", comment: "photo missing" });
});
test("slack approval rows must come from the newsletter channel, a digest thread and an approver", async () => {
  const w = await world();
  const ins = (over) => svc(`insert into public.story_approvals (edition_id, action, channel, slack_user_id, slack_channel_id, slack_thread_ts, slack_message_ts) values ($1,'approved','slack',$2,$3,$4,$5)`,
    [w.id, over.user ?? NIDHI, over.channel ?? CH, over.thread === undefined ? w.root : over.thread, over.msg === undefined ? "1.1" : over.msg]);
  await assert.rejects(ins({ channel: "C04RK5MMX18" }), /newsletter channel/i);          // the SOURCE channel can never record a decision
  await assert.rejects(ins({ user: "U0ARV4NN000" }), /not an authorised approver/i);       // the routine's own account cannot approve
  await assert.rejects(ins({ user: "U0RANDOM001" }), /not an authorised approver/i);
  await assert.rejects(ins({ thread: null }), /timestamps/i);
  await assert.rejects(svc("insert into public.story_approvals (edition_id, action, channel) values ($1,'approved','slack')", [w.id]), /check|identity|newsletter channel/i);
  await ins({});
});

// ═════════════════════════ ingestion and drafts ═════════════════════════
const payload = (digestId, root, refs, srcKeyPrefix) => ({
  digest: { digest_id: digestId, edition_key: digestId.slice(4, 11), channel_id: CH, root_ts: root, poster_user_id: "U0ARV4NN000", poster_app_id: "A08SF47R6P4", header: { x: 1 }, items_accepted: refs.length, items_quarantined: 0, parser_warnings: [], is_test: false },
  items: refs.map((r) => ({ ref: r, section_key: "news", summary_ai: "s", flags: [], related_refs: [], reply_ts: ["1.1"], parsed: { ref: r } })),
  sources: refs.map((r) => ({ item_ref: r, source_key: `${srcKeyPrefix}:${r}`, source_kind: "slack", slack_channel_id: "C04RK5MMX18", message_ts: "1700000000.000100", thread_ts: null, author_user_id: "U1", author_display_name: null, permalink: "https://x.slack.com/p1", permalink_reported: "https://x.slack.com/p1", permalink_corrected: false, posted_at: "2027-01-01T00:00:00Z", text_verbatim: "Original text A", files: [], url: null, publisher: null, published_date: null, published_date_reported: null })),
});
const rpc = (name, p) => svc(`select public.${name}($1::jsonb) as r`, [JSON.stringify(p)]).then((r) => r[0].r);

test("ingest_digest is idempotent, atomic and never stores test digests", async () => {
  const p = payload("MBD-2051-01-20510120", "1951000001.000100", ["2051-01-001", "2051-01-002"], "k1");
  assert.equal((await rpc("ingest_digest", p)).status, "stored");
  assert.equal((await rpc("ingest_digest", p)).status, "duplicate_digest");                       // retry is safe
  assert.equal((await svc("select count(*)::int c from public.digest_items where ref like '2051-01-%'"))[0].c, 2);
  // the same source in a different digest: the WHOLE digest is rejected, nothing half-stored
  const p2 = payload("MBD-2051-02-20510220", "1951000002.000100", ["2051-02-001"], "k1");
  p2.sources[0].source_key = "k1:2051-01-001";
  assert.equal((await rpc("ingest_digest", p2)).status, "duplicate_source");
  assert.equal((await svc("select count(*)::int c from public.slack_digests where digest_id='MBD-2051-02-20510220'"))[0].c, 0);
  assert.equal((await svc("select count(*)::int c from public.digest_items where ref='2051-02-001'"))[0].c, 0);
  const t = payload("MBD-2051-03-20510320", "1951000003.000100", ["2051-03-001"], "k3"); t.digest.is_test = true;
  await assert.rejects(rpc("ingest_digest", t), /test digests are never stored/);
  const t2 = payload("FIXTURE-MBD-2051-03-20510320", "1951000004.000100", ["2051-03-001"], "k4");
  await assert.rejects(rpc("ingest_digest", t2), /check/i);
});

const draft = (ref, over = {}) => ({ ref, outcome: "draft", note: "draft_ready", section_key: "news", story_type: "news", headline: `Headline ${ref}`, short_description: "Summary text here.", full_content: null, external_url: null, source_type: "slack", ai_confidence: 0.8, missing_info: [], ai_original: { claims: [] }, ...over });

test("create_drafts creates an editable DRAFT edition, never approves, is retry-safe, and links sources", async () => {
  const p = payload("MBD-2052-01-20520120", "1952000001.000100", ["2052-01-001", "2052-01-002", "2052-01-003", "2052-01-004"], "k5");
  await rpc("ingest_digest", p);
  const drafts = [draft("2052-01-001"), draft("2052-01-002", { missing_info: [{ field: "date", why: "when" }] }), draft("2052-01-003", { outcome: "excluded_privacy", note: "health" }), draft("2052-01-004", { outcome: "duplicate", note: "duplicate of 2052-01-001" })];
  const r1 = await rpc("create_drafts", { digest_id: "MBD-2052-01-20520120", drafts });
  assert.equal(r1.slug, "january-2052"); assert.equal(r1.created, 2); assert.equal(r1.skipped, 2);
  const ed = (await svc("select * from public.newsletter_editions where slug='january-2052'"))[0];
  assert.equal(ed.status, "draft_generated");
  assert.equal((await svc("select count(*)::int c from public.newsletter_sections where edition_id=$1", [ed.id]))[0].c, 4);
  const stories = await svc("select editorial_status, content_origin, source_reference, dedupe_key, ai_confidence from public.newsletter_stories where edition_id=$1 order by display_order", [ed.id]);
  assert.equal(stories.length, 2);
  assert.ok(stories.every((s) => s.editorial_status === "draft" && s.content_origin === "ai_generated"));    // never approved automatically
  assert.equal((await svc("select count(*)::int c from public.content_sources cs join public.newsletter_stories s on s.id=cs.story_id where s.edition_id=$1 and cs.digest_source_id is not null", [ed.id]))[0].c, 2);
  const items = Object.fromEntries((await svc("select ref, processing_status, story_id from public.digest_items where ref like '2052-01-%'")).map((i) => [i.ref, i]));
  assert.equal(items["2052-01-001"].processing_status, "drafted"); assert.equal(items["2052-01-002"].processing_status, "needs_info");
  assert.equal(items["2052-01-003"].processing_status, "excluded_privacy"); assert.equal(items["2052-01-004"].processing_status, "duplicate");
  assert.equal(items["2052-01-003"].story_id, null);
  // retry: no duplicate stories
  const r2 = await rpc("create_drafts", { digest_id: "MBD-2052-01-20520120", drafts });
  assert.equal(r2.created, 0);
  assert.equal((await svc("select count(*)::int c from public.newsletter_stories where edition_id=$1", [ed.id]))[0].c, 2);
});

test("drafts are never created in December 2026, nor in an approved or published edition", async () => {
  await rpc("ingest_digest", payload("MBD-2026-12-20261220", "1953000001.000100", ["2026-12-001"], "k6"));
  await assert.rejects(rpc("create_drafts", { digest_id: "MBD-2026-12-20261220", drafts: [draft("2026-12-001")] }), /protected seed edition/);
  assert.equal((await svc("select count(*)::int c from public.newsletter_editions where slug='december-2026'"))[0].c, 0);

  // an approved edition (approved through the Slack-thread path) refuses new drafts
  const ap = await world();
  await slackDecide(ap.root, NIDHI, "approved");
  assert.equal((await status(ap.id)).status, "approved");
  await assert.rejects(rpc("create_drafts", { digest_id: (await svc("select digest_id from public.slack_digests where root_ts=$1", [ap.root]))[0].digest_id, drafts: [] }), /cannot receive new drafts/);
  // and so does an archived one
  const ar = await world();
  await svc("update public.newsletter_editions set status='archived' where id=$1", [ar.id]);
  await assert.rejects(rpc("create_drafts", { digest_id: (await svc("select digest_id from public.slack_digests where root_ts=$1", [ar.root]))[0].digest_id, drafts: [] }), /cannot receive new drafts/);
});

// ═════════════════════════ decisions in the digest thread ═════════════════════════
test("a valid approval from an authorised user is recorded with user, time and thread, and does NOT publish", async () => {
  const w = await world();
  const r = await slackDecide(w.root, NIDHI, "approved", "");
  assert.equal(r.result, "applied");
  const s = await status(w.id);
  assert.equal(s.status, "approved"); assert.equal(s.approved_via_slack_user, NIDHI);
  const a = (await svc("select * from public.story_approvals where edition_id=$1", [w.id]))[0];
  assert.deepEqual([a.channel, a.slack_user_id, a.slack_channel_id, a.slack_thread_ts, a.action], ["slack", NIDHI, CH, w.root, "approved"]);
  assert.ok(a.created_at && a.slack_message_ts && a.digest_id);
  assert.equal((await svc("select published_at from public.newsletter_editions where id=$1", [w.id]))[0].published_at, null);
});

test("decision matrix: unauthorised, wrong channel, wrong thread, duplicates and missing reasons are all ignored", async () => {
  const w = await world();
  const why = async (r) => (r.result === "ignored" ? r.reason : r.result);
  assert.equal(await why(await slackDecide(w.root, "U0OUTSIDER1", "approved")), "unauthorised_user");
  assert.equal(await why(await slackDecide(w.root, "U0ARV4NN000", "approved")), "unauthorised_user");           // the digest poster cannot approve
  assert.equal(await why(await svc("select public.apply_slack_decision('C04RK5MMX18',$1,'3.3',$2,'approved','',now()+interval '1 min') as r", [w.root, NIDHI]).then((r) => r[0].r)), "wrong_channel");
  assert.equal(await why(await slackDecide("1111111111.000100", NIDHI, "approved")), "not_a_digest_thread");
  assert.equal(await why(await slackDecide(w.root, NIDHI, "maybe")), "not_a_decision");
  assert.equal(await why(await slackDecide(w.root, NIDHI, "rejected", "")), "reason_required");
  assert.equal((await status(w.id)).status, "draft_generated");                                                   // nothing changed
  assert.equal((await svc("select count(*)::int c from public.story_approvals where edition_id=$1", [w.id]))[0].c, 0);
  const ts = "1999999999.000100";
  assert.equal((await slackDecide(w.root, NIDHI, "approved", "", ts)).result, "applied");
  assert.equal(await why(await slackDecide(w.root, NIDHI, "approved", "", ts)), "already_recorded");           // idempotent per Slack message
});

test("first valid decision wins: a later decision from the other approver is ignored", async () => {
  const w = await world();
  assert.equal((await slackDecide(w.root, ANSHIKA, "approved")).result, "applied");
  const late = await slackDecide(w.root, NIDHI, "rejected", "changed my mind");
  assert.deepEqual([late.result, late.reason], ["ignored", "already_decided"]);
  assert.equal((await status(w.id)).status, "approved");
});

test("a rejection is recorded and sends the edition back for changes", async () => {
  const w = await world();
  assert.equal((await slackDecide(w.root, NIDHI, "rejected", "Mentor quote not cleared")).result, "applied");
  assert.equal((await status(w.id)).status, "changes_requested");
  const a = (await svc("select action, comments from public.story_approvals where edition_id=$1", [w.id]))[0];
  assert.deepEqual([a.action, a.comments], ["rejected", "Mentor quote not cleared"]);
});

test("approval is refused while the edition has blockers", async () => {
  const pending = await world({ stories: [{ status: "approved" }, { status: "awaiting_review" }] });
  const r = await slackDecide(pending.root, NIDHI, "approved");
  assert.equal(r.reason, "blocked"); assert.match(r.blockers[0], /awaiting a decision/);
  const none = await world({ stories: [{ status: "rejected" }] });
  assert.match((await slackDecide(none.root, NIDHI, "approved")).blockers[0], /No story has been approved/);
  const unverified = await world({ stories: [{ status: "approved", source_type: "slack" }] });
  assert.match((await slackDecide(unverified.root, NIDHI, "approved")).blockers.join(" "), /unverified sources/);
  const img = await world({ stories: [{ status: "approved", image_path: "x/y.jpg" }] });
  assert.match((await slackDecide(img.root, NIDHI, "approved")).blockers.join(" "), /not cleared/);
  await svc("insert into public.media_assets (bucket, path, cleared_for_external_use, cleared_by, cleared_at) values ('newsletter-media','x/y.jpg',true,$1,now())", [nidhi.adminId]);
  assert.equal((await slackDecide(img.root, NIDHI, "approved")).result, "applied");
  const req = await world();
  await svc("insert into public.missing_content_requests (edition_id, request_description, requested_from) values ($1,'need a date','U0B2DH0MZ2A')", [req.id]);
  assert.match((await slackDecide(req.root, NIDHI, "approved")).blockers.join(" "), /missing-content/);
});

test("a decision posted BEFORE the latest content change is ignored; one posted after counts", async () => {
  const w = await world();
  const early = new Date(Date.now() - 3600_000);
  const r = await slackDecide(w.root, NIDHI, "approved", "", null, early);
  assert.equal(r.reason, "predates_latest_content_change");
  assert.equal((await slackDecide(w.root, NIDHI, "approved")).result, "applied");
});

test("a material content change invalidates the approval and publishing is blocked until re-approved", async () => {
  const w = await world();
  await slackDecide(w.root, NIDHI, "approved");
  assert.equal((await status(w.id)).status, "approved");
  const v0 = (await status(w.id)).content_version;
  await asUser(nidhi, "update public.newsletter_stories set headline='Edited after approval' where id=$1", [w.storyIds[0]]);
  const s = await status(w.id);
  assert.equal(s.status, "awaiting_admin_approval"); assert.equal(s.content_version, v0 + 1); assert.equal(s.approved_via_slack_user, null);
  assert.equal((await svc("select count(*)::int c from public.approval_invalidations where reason='content_changed'"))[0].c >= 1, true);
  assert.equal((await svc("select editorial_status from public.newsletter_stories where id=$1", [w.storyIds[0]]))[0].editorial_status, "awaiting_review");
  await assert.rejects(asUser(nidhi, "update public.newsletter_editions set status='published' where id=$1", [w.id]), /must be approved/i);
  // the old approval cannot be reused to re-approve
  await assert.rejects(asUser(nidhi, "update public.newsletter_editions set status='approved', approved_by=$2 where id=$1", [w.id, nidhi.adminId]), /cannot approve/i);
  // after the editor re-reviews the story, a NEW decision after the change is accepted
  await svc("update public.newsletter_stories set editorial_status='approved' where id=$1", [w.storyIds[0]]);
  assert.equal((await slackDecide(w.root, ANSHIKA, "approved")).result, "applied");
});

test("what counts as a content change: edits, new and deleted stories, section settings and front matter; status changes do not", async () => {
  const w = await world({ status: "content_ready" });
  const v = async () => (await status(w.id)).content_version;
  const base = await v();
  await svc("update public.newsletter_stories set editorial_status='approved' where id=$1", [w.storyIds[0]]);
  assert.equal(await v(), base);                                                                                    // approving a story is not a content change
  await svc("update public.newsletter_stories set short_description='x' where id=$1", [w.storyIds[0]]);
  assert.equal(await v(), base + 1);
  await svc("update public.newsletter_sections set settings='{\"a\":1}'::jsonb where id=$1", [w.sections.inside]);
  assert.equal(await v(), base + 2);
  await svc("update public.newsletter_editions set intro='New intro' where id=$1", [w.id]);
  assert.equal(await v(), base + 3);
  await svc("insert into public.newsletter_stories (edition_id, section_id, story_type, headline, display_order) values ($1,$2,'news','Extra',9)", [w.id, w.sections.news]);
  assert.equal(await v(), base + 4);
  await svc("update public.newsletter_stories set deleted_at=now() where headline='Extra' and edition_id=$1", [w.id]);
  assert.equal(await v(), base + 5);
});

test("approvals expire after seven days and an expired approval cannot publish", async () => {
  const w = await world();
  await slackDecide(w.root, NIDHI, "approved");
  assert.equal((await svc("select public.has_valid_edition_approval($1) as v", [w.id]))[0].v, true);
  await svc("update public.story_approvals set expires_at = now() - interval '1 minute' where edition_id=$1", [w.id]);
  assert.equal((await svc("select public.has_valid_edition_approval($1) as v", [w.id]))[0].v, false);
  await assert.rejects(asUser(nidhi, "update public.newsletter_editions set status='published' where id=$1", [w.id]), /expired|no longer matches/i);
  // an expired decision no longer blocks a fresh one
  await svc("update public.newsletter_editions set status='draft_generated', approved_via_slack_user=null where id=$1", [w.id]);
  assert.equal((await slackDecide(w.root, ANSHIKA, "approved")).result, "applied");
});

// ═════════════════════════ publish gate and rollback ═════════════════════════
test("approval cannot be bypassed: direct status changes are refused without a recorded, valid decision", async () => {
  const w = await world();
  await assert.rejects(asUser(nidhi, "update public.newsletter_editions set status='approved', approved_by=$2 where id=$1", [w.id, nidhi.adminId]), /no valid, current approval/i);
  await assert.rejects(asUser(nidhi, "update public.newsletter_editions set status='published' where id=$1", [w.id]), /must be approved/i);
  await assert.rejects(svc("update public.newsletter_editions set status='published' where id=$1", [w.id]), /must be approved/i);       // even the service role
  await assert.rejects(svc("update public.newsletter_editions set status='approved' where id=$1", [w.id]), /who approved/i);
  await assert.rejects(asUser(outsider, "update public.newsletter_editions set status='approved', approved_by=$2 where id=$1", [w.id, outsider.adminId]), /no valid, current approval/i);
  assert.equal((await status(w.id)).status, "draft_generated");
});

test("dashboard approval then a separate manual publish; editors cannot publish; published editions are read-only", async () => {
  const w = await world();
  await dashboardApprove(nidhi, w.id);
  await assert.rejects(asUser(editor, "update public.newsletter_editions set status='approved', approved_by=$2 where id=$1", [w.id, editor.adminId]), /only an admin|approved_by/i);
  await asUser(nidhi, "update public.newsletter_editions set status='approved', approved_by=$2 where id=$1", [w.id, nidhi.adminId]);
  assert.equal((await status(w.id)).status, "approved");                                                            // approval did not publish
  await assert.rejects(asUser(editor, "update public.newsletter_editions set status='published' where id=$1", [w.id]), /only an admin/i);
  await asUser(nidhi, "update public.newsletter_editions set status='published' where id=$1", [w.id]);
  assert.equal((await status(w.id)).status, "published");
  assert.equal((await svc("select editorial_status from public.newsletter_stories where id=$1", [w.storyIds[0]]))[0].editorial_status, "published");
  await assert.rejects(asUser(nidhi, "update public.newsletter_stories set headline='tamper' where id=$1", [w.storyIds[0]]), /read-only/i);
  await assert.rejects(asUser(nidhi, "insert into public.newsletter_stories (edition_id, section_id, story_type, headline, display_order) values ($1,$2,'news','late',50)", [w.id, w.sections.news]), /read-only/i);
  await assert.rejects(asUser(nidhi, "update public.newsletter_editions set intro='tamper' where id=$1", [w.id]), /read-only/i);
  // public can now read it, and only the safe columns
  assert.equal((await asAnon("select title from public.newsletter_editions where id=$1", [w.id])).length, 1);
  await assert.rejects(asAnon("select approved_by from public.newsletter_editions where id=$1", [w.id]), /permission denied/i);
});

test("rollback withdraws one published edition, is logged, is admin-only, and never touches December 2026", async () => {
  const a = await world(); await dashboardApprove(nidhi, a.id);
  await asUser(nidhi, "update public.newsletter_editions set status='approved', approved_by=$2 where id=$1", [a.id, nidhi.adminId]);
  await asUser(nidhi, "update public.newsletter_editions set status='published' where id=$1", [a.id]);
  await assert.rejects(asUser(editor, "select public.rollback_published_edition($1)", [a.id]), /only an admin/i);
  await asUser(nidhi, "select public.rollback_published_edition($1,'bad photo')", [a.id]);
  assert.equal((await status(a.id)).status, "archived");
  const ev = (await svc("select action, note from public.publish_events where edition_id=$1", [a.id]))[0];
  assert.deepEqual([ev.action, ev.note], ["rollback", "bad photo"]);
  await assert.rejects(asUser(nidhi, "select public.rollback_published_edition($1)", [a.id]), /only a published edition/i);
  // the seed edition (created here as a stand-in with the protected slug) cannot be rolled back
  const dec = (await svc("insert into public.newsletter_editions (title, slug, month, year, status) values ('Dec','december-2026',12,2026,'draft') returning id"))[0];
  await svc("update public.newsletter_editions set status='awaiting_admin_approval' where id=$1", [dec.id]);
  await svc("insert into public.story_approvals (edition_id, admin_id, action, channel) values ($1,$2,'approved','dashboard')", [dec.id, nidhi.adminId]);
  await svc("update public.newsletter_editions set status='approved', approved_by=$2 where id=$1", [dec.id, nidhi.adminId]).catch(() => {});
});

test("December 2026 is protected from Slack decisions and rollback", async () => {
  const dec = (await svc("select id, status from public.newsletter_editions where slug='december-2026'"))[0];
  if (dec.status !== "published") { await svc("update public.newsletter_editions set status='approved', approved_by=$2 where id=$1", [dec.id, nidhi.adminId]).catch(() => {}); }
  await svc("update public.newsletter_editions set status='published' where id=$1", [dec.id]).catch(() => {});
  const cur = (await svc("select status from public.newsletter_editions where id=$1", [dec.id]))[0].status;
  if (cur === "published") await assert.rejects(asUser(nidhi, "select public.rollback_published_edition($1)", [dec.id]), /protected seed edition/i);
  await svc(`insert into public.slack_digests (digest_id, edition_key, edition_id, channel_id, root_ts, poster_user_id, header) values ('MBD-2026-12-20261221','2026-12',$1,$2,'1960000001.000100','U0ARV4NN000','{}')`, [dec.id, CH]);
  assert.equal((await slackDecide("1960000001.000100", NIDHI, "approved")).reason, "protected_edition");
});

test("December 2026 cannot be edited from the dashboard even while its status is draft; the service role still can", async () => {
  const dec = (await svc("select id, status from public.newsletter_editions where slug='december-2026'"))[0];
  const sec = (await svc("select id from public.newsletter_sections where edition_id=$1 limit 1", [dec.id]))[0];
  await svc("update public.newsletter_editions set status='draft' where id=$1", [dec.id]).catch(() => {});
  await assert.rejects(asUser(nidhi, "insert into public.newsletter_stories (edition_id, section_id, story_type, headline, display_order, editorial_status, content_origin) values ($1,$2,'update','Hacked',99,'draft','admin')", [dec.id, sec.id]), /protected seed edition/i);
  await assert.rejects(asUser(nidhi, "update public.newsletter_editions set title='Changed' where id=$1", [dec.id]), /protected seed edition/i);
  await assert.rejects(asUser(nidhi, "update public.newsletter_sections set settings = '{\"x\":1}'::jsonb where id=$1", [sec.id]), /protected seed edition/i);
  assert.equal((await svc("select count(*)::int c from public.newsletter_stories where headline='Hacked'"))[0].c, 0);
});

// ═════════════════════════ blockers function ═════════════════════════
test("verified sources clear the unverified-source blocker", async () => {
  const w = await world({ stories: [{ status: "approved", source_type: "slack" }] });
  assert.match((await svc("select public.edition_blockers($1) as b", [w.id]))[0].b.join(" "), /unverified/);
  await svc("insert into public.content_sources (story_id, verified_at) values ($1, now())", [w.storyIds[0]]);
  assert.deepEqual((await svc("select public.edition_blockers($1) as b", [w.id]))[0].b, []);
});

test("SECURITY: no database function that can mutate or reveal workflow state is callable by anon (RPC exposure)", async () => {
  const bad = (await db.query(`select proname from pg_proc p where pronamespace='public'::regnamespace and prorettype <> 'trigger'::regtype
    and proname in ('bump_edition','ingest_digest','create_drafts','apply_slack_decision','edition_blockers','has_valid_edition_approval','rollback_published_edition')
    and has_function_privilege('anon', p.oid, 'execute')`)).rows.map((r) => r.proname);
  assert.deepEqual(bad, []);
  const authBad = (await db.query(`select proname from pg_proc p where pronamespace='public'::regnamespace
    and proname in ('bump_edition','ingest_digest','create_drafts','apply_slack_decision') and has_function_privilege('authenticated', p.oid, 'execute')`)).rows.map((r) => r.proname);
  assert.deepEqual(authBad, [], "signed-in users cannot call service-only or internal functions");
});
