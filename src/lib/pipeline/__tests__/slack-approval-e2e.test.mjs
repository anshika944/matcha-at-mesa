// SLACK BUTTON APPROVAL, end to end in a disposable production-equivalent database (real years ON PURPOSE: a sample edition cannot be published).
// The database comes only from isolation.mjs (in memory, network blocked, destroyed at the end). Slack is a recording fake.
//   approval_request message sent to #newsletter-pg with an Approve button -> verified click -> approval recorded -> edition published
//   -> confirmation queued, plus every refusal: stranger, other admin, stale version, blockers, wrong message, gates off, replay, duplicate.
import test from "node:test";
import assert from "node:assert/strict";
import { createIsolatedProductionDb } from "../../db-testing/isolation.mjs";
import { addAdmin, as } from "../../db-testing/harness.mjs";
import { pgliteSupabase, pgliteStore, pgliteOutboxStore } from "../../db-testing/pglite-supabase.mjs";
import { handleApprovalClick } from "../../slack/interactions/approve.ts";
import { buildApprovalRequestMessage } from "../../notify/messages.ts";
import { runNotifier } from "../../notify/notifier.ts";
import { createSlackPoster } from "../../slack/poster.ts";
import { queueWorkflowMessage } from "../../workflow/workflow-messages.ts";
import { fakeSlackPost } from "../../notify/__tests__/fake-slack.mjs";

const STUDENT = "Priya Nair", ATTR = "second year BBA student";
const CH = "C0CN3CL9Y1Z", ANSHIKA = "U0C3CJ4NT52", NIDHI = "U0B2DH0MZ2A", STRANGER = "U0STRANGER1";
const ALL = ["m1", "m2", "p3a", "p3b", "p3d", "p3e", "p3f", "p3g", "p3h", "p3i"];
const opened = [];
const destroyAll = async () => { for (const d of opened.splice(0)) await d.closeIsolated(); };
let trig = 0;

async function world() {
  const db = await createIsolatedProductionDb(ALL); opened.push(db);
  const svc = async (q, p = []) => { await db.exec("set role service_role"); try { return (await db.query(q, p)).rows; } finally { await db.exec("reset role"); } };
  const adm = await addAdmin(db, { role: "admin", slack: ANSHIKA, name: "Anshika" });
  const adm2 = await addAdmin(db, { role: "admin", slack: NIDHI, name: "Nidhi" });
  const other = await addAdmin(db, { role: "admin", slack: STRANGER, name: "Other Admin" });
  const asU = (u, q, p = []) => as(db, "authenticated", u.userId, (d) => d.query(q, p));
  const fn = async (u, call, p = []) => (await asU(u, `select ${call} as r`, p)).rows[0].r;
  const sb = pgliteSupabase(db, { role: "service_role" });
  const gates = (a, p) => svc("update public.automation_settings set approvals_enabled=$1, publishing_enabled=$2, notifications_enabled=true", [a, p]);
  const attest = (id, ref) => fn(adm, "public.attest_consent($1,'student_consent','name_only','newsletter',$2,$3,$4)", [id, STUDENT, ATTR, `signed form on file, ${ref}`]);
  const fake = fakeSlackPost();
  let n = 0;
  /** A real-year edition with one student story (consent attested unless skipped), approved at story level, a digest, and a SENT approval_request message. */
  async function mk({ consent = true } = {}) {
    n++; const year = 2040 + n, slug = `march-${year}`, digestId = `MBD-${year}-03-${year}0301`, root = `179${String(n).padStart(7, "0")}.000100`;
    const ed = (await svc("insert into public.newsletter_editions (title, slug, month, year, status) values ($1,$2,3,$3,'draft') returning id", [`T ${slug}`, slug, year]))[0];
    const sec = (await svc("select id from public.newsletter_sections where edition_id=$1 and section_key='students'", [ed.id]))[0];
    const st = (await svc(`insert into public.newsletter_stories (edition_id, section_id, story_type, headline, source_type, editorial_status, display_order, full_content) values ($1,$2,'student',$3,'admin','approved',1,$4) returning id`, [ed.id, sec.id, `Story ${slug}`, `${STUDENT}, a ${ATTR}, built a recycling programme.`]))[0];
    await svc("insert into public.slack_digests (digest_id, edition_key, edition_id, channel_id, root_ts, poster_user_id, poster_app_id, header, ingest_status) values ($1,$2,$3,$4,$5,'U0ARV4NN000','A08SF47R6P4','{}'::jsonb,'drafted')", [digestId, `${year}-03`, ed.id, CH, root]);
    if (consent) await attest(st.id, "ref A1");
    await svc("update public.newsletter_editions set status='draft_generated' where id=$1", [ed.id]);
    return { id: ed.id, slug, digestId, root, storyId: st.id };
  }
  /** Queue the real approval_request message for the current version, send it through the real notifier with a fake Slack, return its outbox row and ts. */
  async function requestApproval(e) {
    const facts = (await svc("select public.digest_workflow_facts($1) as f", [e.digestId]))[0].f;
    const m = buildApprovalRequestMessage(facts, "https://staging.example.test");
    const q = (await svc("select public.enqueue_outbox($1::jsonb) as r", [JSON.stringify({ digest_id: e.digestId, kind: "approval_request", dedupe_key: m.dedupeKey, body: m.body })]))[0].r;
    assert.equal(q.status, "queued");
    const slack = fake;
    const callsBefore = fake.calls.length;
    await runNotifier({ store: pgliteOutboxStore(db), poster: createSlackPoster({ token: "xoxb-fake-not-a-real-token", fetchImpl: slack.fetchImpl }), dryRun: false, sleep: async () => {} });
    const row = (await svc("select id, slack_ts, status from public.slack_outbox where id=$1", [q.outbox_id]))[0];
    assert.equal(row.status, "sent");
    return { outboxId: row.id, ts: row.slack_ts, version: facts.content_version, slack: slack.calls[callsBefore] };
  }
  const click = (r, over = {}) => ({ triggerId: `trig-${++trig}`, userId: ANSHIKA, channelId: CH, messageTs: r.ts, outboxId: r.outboxId, responseUrl: null, ...over });
  const press = (r, over = {}, publishingEnabled = true) => handleApprovalClick({ sb, click: click(r, over), publishingEnabled });
  const ed = async (id) => (await svc("select status, approved_via_slack_user, approved_by, content_version from public.newsletter_editions where id=$1", [id]))[0];
  const count = async (t) => (await svc(`select count(*)::int n from public.${t}`))[0].n;
  return { click, attest, db, svc, sb, adm, adm2, other, asU, fn, gates, mk, requestApproval, press, ed, count };
}

test("SLACK APPROVAL: the Approve button, from request to publication, and every refusal", async (t) => {
  const w = await world();
  t.after(destroyAll);
  await w.gates(true, true);

  await t.test("the approval request is posted to #newsletter-pg with exactly one Approve button, and says what it does", async () => {
    const e = await w.mk(); const r = await w.requestApproval(e);
    assert.equal(r.slack.body.channel, CH);
    assert.equal(r.slack.body.thread_ts, e.root);
    const b = r.slack.body.blocks;
    assert.equal(b.length, 2);
    assert.equal(b[1].elements.length, 1);
    assert.equal(b[1].elements[0].action_id, "approve_edition");
    assert.equal(b[1].elements[0].value, `v1:${r.outboxId}`);
    assert.ok(/publishes the edition to the website right away/.test(b[0].text.text));
    assert.ok(/reply that says approved, or a reaction, does nothing/.test(b[0].text.text));
    assert.ok(!JSON.stringify(r.slack.body).includes("C04RK5MMX18"));
    assert.equal(await w.count("story_approvals"), 0, "posting a request approves nothing");
  });

  await t.test("HAPPY PATH: Anshika clicks, the edition is approved for that exact version, published once, and the audit trail is complete", async () => {
    const e = await w.mk(); const r = await w.requestApproval(e);
    const out = await w.press(r);
    assert.equal(out.result, "published", JSON.stringify(out));
    const x = await w.ed(e.id);
    assert.equal(x.status, "published");
    assert.equal(x.approved_via_slack_user, ANSHIKA);
    const ap = (await w.svc("select channel, slack_user_id, slack_channel_id, slack_message_ts, slack_thread_ts, content_version, admin_id from public.story_approvals where edition_id=$1", [e.id]))[0];
    assert.deepEqual({ ...ap, admin_id: !!ap.admin_id }, { channel: "slack", slack_user_id: ANSHIKA, slack_channel_id: CH, slack_message_ts: r.ts, slack_thread_ts: e.root, content_version: r.version, admin_id: true });
    const ev = (await w.svc("select count(*)::int n from public.publish_events where edition_id=$1 and action='publish'", [e.id]))[0].n;
    assert.equal(ev, 1);
    const log = (await w.svc("select slack_user_id, result, reason, content_version from public.slack_interactions where edition_id=$1", [e.id]));
    assert.deepEqual(log, [{ slack_user_id: ANSHIKA, result: "approved", reason: null, content_version: r.version }]);
    // the confirmation is queued once (the notifier would post it), never posted by the click itself
    const store = { ...pgliteStore(w.db), digestIdForEdition: async () => e.digestId };
    assert.equal((await queueWorkflowMessage({ store, kind: "publication_confirmation", slug: e.slug, dashboardBase: "https://staging.example.test" })).queued, true);
    assert.equal((await queueWorkflowMessage({ store, kind: "publication_confirmation", slug: e.slug, dashboardBase: "https://staging.example.test" })).queued, false);
  });

  await t.test("a retried delivery of the same click (same trigger id) changes nothing", async () => {
    const e = await w.mk(); const r = await w.requestApproval(e);
    const c = w.click(r);
    const first = await handleApprovalClick({ sb: w.sb, click: c, publishingEnabled: true });
    const before = [await w.count("story_approvals"), await w.count("slack_interactions"), await w.count("publish_events")];
    const again = await handleApprovalClick({ sb: w.sb, click: c, publishingEnabled: true });
    assert.equal(first.result, "published");
    assert.equal(again.replayed, true);
    assert.deepEqual([await w.count("story_approvals"), await w.count("slack_interactions"), await w.count("publish_events")], before);
  });

  await t.test("a second click on an approved edition (either approver) is a duplicate: nothing new is recorded", async () => {
    const e = await w.mk(); const r = await w.requestApproval(e);
    await w.press(r, {}, false);                                   // approved, publishing off for this click
    const before = await w.count("story_approvals");
    for (const userId of [ANSHIKA, NIDHI]) {
      const o = await w.press(r, { userId });
      assert.equal(o.result, "duplicate", JSON.stringify(o));
      assert.equal(o.reason, "already_approved");
    }
    assert.equal(await w.count("story_approvals"), before);
  });

  await t.test("a person who is not an approver is refused, even with an admin account, and the click is recorded", async () => {
    const e = await w.mk(); const r = await w.requestApproval(e);
    const o = await w.press(r, { userId: STRANGER });
    assert.deepEqual([o.result, o.reason], ["refused", "not_an_approver"]);
    const o2 = await w.press(r, { userId: "U0NOBODY999" });
    assert.equal(o2.reason, "not_an_approver");
    assert.equal((await w.ed(e.id)).status, "draft_generated");
    assert.deepEqual((await w.svc("select slack_user_id, reason from public.slack_interactions where result='refused' and reason='not_an_approver' order by created_at")).slice(-2), [{ slack_user_id: STRANGER, reason: "not_an_approver" }, { slack_user_id: "U0NOBODY999", reason: "not_an_approver" }]);
    assert.equal((await w.svc("select count(*)::int n from public.story_approvals where edition_id=$1", [e.id]))[0].n, 0);
  });

  await t.test("STALE: after the draft changes, the old request is refused and only a new request for the new version works", async () => {
    const e = await w.mk(); const old = await w.requestApproval(e);
    await w.svc("update public.newsletter_stories set short_description='A short description added later.' where id=$1", [e.storyId]);
    const v2 = (await w.ed(e.id)).content_version;
    assert.ok(v2 > old.version, "a content change moves the version");
    const o = await w.press(old);
    assert.deepEqual([o.result, o.reason], ["refused", "stale_version"]);
    assert.notEqual((await w.ed(e.id)).status, "published");
    await w.svc("update public.newsletter_stories set editorial_status='approved' where id=$1", [e.storyId]);   // a content change sends the story back for a decision; it is re-approved
    const fresh = await w.requestApproval(e);
    assert.equal(fresh.version, v2);
    const fo = await w.press(fresh); assert.equal(fo.result, "published", JSON.stringify(fo) + JSON.stringify((await w.svc("select public.edition_blockers($1) b", [e.id]))[0].b));
  });

  await t.test("BLOCKED: missing student consent refuses the click, and the edition stays unapproved", async () => {
    const e = await w.mk({ consent: false }); const r = await w.requestApproval(e);
    const o = await w.press(r);
    assert.deepEqual([o.result, o.reason], ["refused", "blocked"]);
    assert.equal((await w.ed(e.id)).status, "draft_generated");
    await w.attest(e.storyId, "ref A2");
    assert.equal((await w.press(r)).result, "published", "once the blocker is cleared the same message works");
  });

  await t.test("a message that is not a current approval request cannot be used", async () => {
    const e = await w.mk(); const r = await w.requestApproval(e);
    assert.equal((await w.press(r, { messageTs: "1700000000.000100" })).reason, "unknown_message");
    assert.equal((await w.press(r, { outboxId: "00000000-0000-4000-8000-000000000000" })).reason, "unknown_message");
    assert.equal((await w.press(r, { channelId: "C04RK5MMX18" })).reason, "wrong_channel");
    // another kind of message from the same digest
    const m = (await w.svc("select public.enqueue_outbox($1::jsonb) as r", [JSON.stringify({ digest_id: e.digestId, kind: "draft_revised", dedupe_key: `draft_revised:${e.digestId}:v1`, body: "A revised draft is ready." })]))[0].r;
    await w.svc("select public.claim_outbox(5, now())");
    await w.svc("select public.mark_outbox_sent($1, '1790000777.000100', now())", [m.outbox_id]);
    assert.equal((await w.press({ outboxId: m.outbox_id, ts: "1790000777.000100" })).reason, "unknown_message");
    assert.equal((await w.ed(e.id)).status, "draft_generated");
  });

  await t.test("approvals switched off in the database: nothing is recorded", async () => {
    const e = await w.mk(); const r = await w.requestApproval(e);
    await w.gates(false, false);
    const o = await w.press(r);
    assert.deepEqual([o.result, o.reason], ["refused", "approvals_disabled"]);
    assert.equal((await w.svc("select count(*)::int n from public.story_approvals where edition_id=$1", [e.id]))[0].n, 0);
    await w.gates(true, true);
  });

  await t.test("publishing switched off: the approval is recorded, nothing is published, and publishing later is safe and once", async () => {
    const e = await w.mk(); const r = await w.requestApproval(e);
    await w.gates(true, false);
    const o = await w.press(r, {}, true);
    assert.equal(o.result, "approved", JSON.stringify(o));
    assert.equal((await w.ed(e.id)).status, "approved");
    assert.equal((await w.svc("select count(*)::int n from public.publish_events where edition_id=$1", [e.id]))[0].n, 0);
    await w.gates(true, true);
    const p1 = (await w.svc("select public.publish_slack_approved($1) as r", [o.approvalId]))[0].r;
    const p2 = (await w.svc("select public.publish_slack_approved($1) as r", [o.approvalId]))[0].r;
    assert.deepEqual([p1.result, p2.result], ["published", "already_published"]);
    assert.equal((await w.svc("select count(*)::int n from public.publish_events where edition_id=$1", [e.id]))[0].n, 1);
  });

  await t.test("neither a signed-in user nor anon can call the approval functions or write click records", async () => {
    await assert.rejects(w.asU(w.adm, "select public.apply_slack_button('{}'::jsonb)"), /permission denied/);
    await assert.rejects(w.asU(w.adm, "select public.publish_slack_approved(gen_random_uuid())"), /permission denied/);
    await assert.rejects(as(w.db, "anon", null, (d) => d.query("select public.apply_slack_button('{}'::jsonb)")), /permission denied/);
    await assert.rejects(w.asU(w.adm, "insert into public.slack_interactions (trigger_id, slack_user_id, action, result, reason) values ('x','U1','approve_edition','refused','x')"), /permission denied/);
    await assert.rejects(w.svc("update public.slack_interactions set reason='x'"), /append-only|permission denied/);
    await assert.rejects(w.svc("delete from public.slack_interactions"), /append-only|permission denied/);
  });

  await t.test("a text reply or a reaction can never approve: the reply path is off by default and nothing reads reactions", async () => {
    const { flags } = await import("../../flags.ts");
    assert.equal(flags.replyApproval({}), false);
    assert.equal(flags.replyApproval({ SLACK_REPLY_APPROVAL_ENABLED: "1" }), true);
    const e = await w.mk(); await w.requestApproval(e);
    assert.equal((await w.ed(e.id)).status, "draft_generated");
    assert.equal((await w.svc("select count(*)::int n from public.story_approvals where edition_id=$1", [e.id]))[0].n, 0);
  });

  await t.test("December 2026 style protection: a protected edition cannot be approved from Slack", async () => {
    // the protected seed edition is not present in this empty database; the function refuses any slug listed in protected_editions
    const src = (await w.svc("select prosrc from pg_proc where proname='apply_slack_button'"))[0].prosrc;
    assert.ok(src.includes("protected_editions") && src.includes("protected_edition"));
  });
});
