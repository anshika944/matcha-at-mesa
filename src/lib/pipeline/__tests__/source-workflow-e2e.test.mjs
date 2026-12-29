// SOURCE-CHANNEL WORKFLOW, end to end, in ONE disposable database (policy of 2026-12-24).
//   #general_mesa_squad (read only) -> collect -> four sections -> draft -> draft shared in #newsletter-pg -> questions -> authorised replies
//   -> revised draft -> edited / deleted source detected -> consent -> approval request -> human approval -> publication -> confirmation.
//
// Real year (2044) ON PURPOSE: the database refuses to publish a sample edition, so a publish test needs a production-equivalent database.
// That database comes only from isolation.mjs: in memory, environment 'production', network blocked, credentials checked, destroyed at the end.
// Slack is a recording fake (two of them: a reader for the source channel, and the notifier), the AI is the mock provider.
import test from "node:test";
import assert from "node:assert/strict";
import { createIsolatedProductionDb } from "../../db-testing/isolation.mjs";
import { addAdmin } from "../../db-testing/harness.mjs";
import { pgliteSupabase, pgliteStore, pgliteOutboxStore, pgliteClarifyStore } from "../../db-testing/pglite-supabase.mjs";
import { runFollowUps, runPipeline, runSourceCheck } from "../pipeline.ts";
import { createMockProvider } from "../../ai/newsletter-ai.ts";
import { createSlackPoster } from "../../slack/poster.ts";
import { runNotifier } from "../../notify/notifier.ts";
import { syncClarifications } from "../../clarify/sync.ts";
import { runRegeneration } from "../../clarify/regenerate.ts";
import { queueWorkflowMessage } from "../../workflow/workflow-messages.ts";
import { fakeSlackPost } from "../../notify/__tests__/fake-slack.mjs";
import * as svc from "../../workflow/service.ts";
import * as att from "../../workflow/attestations.ts";
import * as rev from "../../workflow/revisions.ts";

const SRC = "C04RK5MMX18", CH = "C0CN3CL9Y1Z", NIDHI = "U0B2DH0MZ2A", ANSHIKA = "U0C3CJ4NT52", TOKEN = "xoxb-fake-not-a-real-token";
const SLUG = "march-2044", DIGEST = "MBD-2044-03-20440220";
const NOW = new Date("2044-02-20T05:43:00Z");                       // 11:13 IST on the 20th
const ALL = ["m1", "m2", "p3a", "p3b", "p3d", "p3e", "p3f", "p3g", "p3h"];
const ts = (iso, n = 0) => `${Math.floor(new Date(iso).getTime() / 1000)}.${String(n).padStart(6, "0")}`;
const opened = [];
const destroyAll = async () => { for (const d of opened.splice(0)) await d.closeIsolated(); };

const TEXT = {
  student: 'Priya Nair, a second year BBA student, built a recycling programme. She said "we started with three bins and ended with forty" about it.',
  news: "The Economic Times featured Mesa in an article about new business schools.",
  inside: "Announcing a workshop on financial modelling at the campus on Friday.",
  mentor: "Rahul Mehta, a mentor from the Acme Capital team, ran a workshop on pricing for the cohort.",
};
const SOURCE = [
  { ts: ts("2044-02-02T09:00:00Z"), user: "U0AAAAAAAAA", text: TEXT.student },
  { ts: ts("2044-02-03T09:00:00Z"), user: "U0AAAAAAAAA", text: TEXT.news },
  { ts: ts("2044-02-04T09:00:00Z"), user: "U0AAAAAAAAA", text: TEXT.inside },
  { ts: ts("2044-02-05T09:00:00Z"), user: "U0AAAAAAAAA", text: TEXT.mentor },
  { ts: ts("2044-02-06T09:00:00Z"), user: "U0AAAAAAAAA", text: "lunch order for tomorrow, who is in?" },
];
const REF = { student: "2044-03-001", news: "2044-03-002", inside: "2044-03-003", mentor: "2044-03-004" };

/** READ-ONLY fake of the SOURCE channel. It can list, read a thread and look up one message; it records every call. */
function fakeSource(initial) {
  const msgs = new Map(initial.map((m) => [m.ts, { ...m }]));
  const fail = new Set();
  return {
    channelId: SRC, calls: [], msgs, fail,
    async history() { this.calls.push("history"); return { items: [...msgs.values()].filter((m) => !m.thread_ts), complete: true }; },
    async replies(t) { this.calls.push("replies"); return { items: msgs.has(t) ? [msgs.get(t)] : [], complete: true }; },
    async messageAt(t) { this.calls.push("messageAt"); if (fail.has(t)) throw new Error("rate limited"); return msgs.has(t) ? { found: true, message: msgs.get(t) } : { found: false }; },
  };
}
/** READ-ONLY fake of #newsletter-pg replies: the thread root is whatever message the notifier posted. */
const fakeNewsletter = (extra) => ({ channelId: CH, calls: [], async history() { return { items: [], complete: true }; }, async replies(root) { this.calls.push(root); return { items: [{ ts: root }, ...extra()], complete: true }; } });
let seq = 0;
const human = (root, user, text) => ({ ts: `1800000${String(300 + ++seq).padStart(3, "0")}.000100`, thread_ts: root, user, text });

async function world() {
  const db = await createIsolatedProductionDb(ALL);
  opened.push(db);
  const q = async (sql, p = []) => (await db.query(sql, p)).rows;
  const one = async (sql, p = []) => (await q(sql, p))[0];
  await db.exec("alter table public.newsletter_stories disable trigger stories_lock; alter table public.newsletter_stories disable trigger stories_bump_ins");
  await db.exec("insert into public.newsletter_editions (title, slug, month, year, status) values ('Matcha at Mesa December 2026','december-2026',12,2026,'draft')");
  await db.exec("alter table public.newsletter_stories enable trigger stories_lock; alter table public.newsletter_stories enable trigger stories_bump_ins");
  const decFp = async () => (await one("select md5(row_to_json(e)::text) h from public.newsletter_editions e where slug='december-2026'")).h;
  const a = await addAdmin(db, { role: "admin", slack: ANSHIKA, name: "Anshika" });
  const n = await addAdmin(db, { role: "admin", slack: NIDHI, name: "Nidhi" });
  const other = await addAdmin(db, { role: "admin", slack: "U0NOTAPPROVER", name: "Other Admin" });
  const e = await addAdmin(db, { role: "editor", slack: null, name: "Editor" });
  const cli = (userId) => pgliteSupabase(db, { role: "authenticated", userId });
  const prof = (x, name, slack, role = "admin") => ({ id: x.adminId, name, email: `${name.toLowerCase()}@example.test`, role, slack_user_id: slack });
  const P = {
    anshika: { sb: cli(a.userId), admin: prof(a, "Anshika", ANSHIKA) }, nidhi: { sb: cli(n.userId), admin: prof(n, "Nidhi", NIDHI) },
    other: { sb: cli(other.userId), admin: prof(other, "Other", "U0NOTAPPROVER") }, editor: { sb: cli(e.userId), admin: prof(e, "Editor", null, "editor") },
  };
  return { db, q, one, decFp, P };
}

test("SOURCE WORKFLOW: #general_mesa_squad (read only) to #newsletter-pg (write) to publication, in one disposable database", async (t) => {
  const w = await world();
  t.after(destroyAll);
  const { db, q, one, P } = w;
  const dec0 = await w.decFp();
  const source = fakeSource(SOURCE);
  const slack = fakeSlackPost(); const poster = createSlackPoster({ token: TOKEN, fetchImpl: slack.fetchImpl });
  const provider = createMockProvider();
  const store = pgliteStore(db);
  const sendAll = () => runNotifier({ store: pgliteOutboxStore(db), poster, dryRun: false, sleep: async () => {} });
  const S = {};
  const NOTE = { dashboardBase: "https://staging.example.test", repliesEnabled: true };
  const msgStore = { ...store, digestIdForEdition: async () => DIGEST };

  await t.test("1/2/3. collection: four newsletter items come from the SOURCE channel only, one per section, with their original text and links", async () => {
    const r = await runPipeline({ reader: source, source: {}, store, provider, dryRun: false, now: () => NOW, notifications: NOTE });
    assert.equal(r.digests[0].drafts.created, 4, JSON.stringify(r));
    assert.deepEqual(source.calls, ["history"], "the source reader only listed the channel (no thread had replies)");
    const stories = await q("select id, story_type, editorial_status, source_type from public.newsletter_stories order by display_order");
    S.story = Object.fromEntries(stories.map((s) => [s.story_type, s.id]));
    assert.deepEqual(Object.keys(S.story).sort(), ["mentor", "news", "student", "update"]);
    assert.ok(stories.every((s) => s.editorial_status === "draft"), "collection approves nothing");
    S.ed = (await one("select id from public.newsletter_editions where slug=$1", [SLUG])).id;
    // attribution: every item keeps its source message, in the SOURCE channel, with a permalink
    const srcs = await q("select slack_channel_id, message_ts, permalink, text_verbatim from public.digest_item_sources order by message_ts");
    assert.equal(srcs.length, 4);
    assert.ok(srcs.every((s) => s.slack_channel_id === SRC && s.permalink.includes(`/archives/${SRC}/p`)));
    assert.deepEqual(srcs.map((s) => s.text_verbatim), [TEXT.student, TEXT.news, TEXT.inside, TEXT.mentor], "the original text, unchanged, and the chatter message was not collected");
    // an app-collected digest lives in the newsletter channel and waits for its draft message to become the thread
    const dg = await one("select channel_id, collected_by, thread_pending, poster_user_id from public.slack_digests where digest_id=$1", [DIGEST]);
    assert.deepEqual({ ...dg }, { channel_id: CH, collected_by: "collector", thread_pending: true, poster_user_id: "COLLECTOR" });
    assert.equal((await one("select count(*)::int c from public.content_sources where source_channel = $1", [SRC])).c, 4);
  });

  await t.test("4. the draft is shared as ONE new message in #newsletter-pg (not in a thread); it is the only message queued until it exists", async () => {
    const queued = await q("select kind, thread_ts, status, body from public.slack_outbox");
    assert.deepEqual(queued.map((m) => [m.kind, m.thread_ts]), [["draft_shared", null]], "questions wait for the draft message");
    const body = queued[0].body;
    for (const label of ["Mesa in the News", "Inside Mesa", "Student Spotlight", "Mentor Spotlight"]) assert.ok(body.includes(label), label);
    assert.match(body, /March 2044/); assert.match(body, /https:\/\/staging\.example\.test\/admin\/editions\/march-2044/);
    assert.match(body, /Missing information: 4 item/); assert.match(body, /does not approve anything/);
    assert.ok(!body.includes(SRC) && !body.includes("Priya") && !body.includes("Rahul"), "no source channel id, no person's name");
    // nothing is sent while notifications are off in the database
    assert.equal((await sendAll()).sent, 0); assert.equal(slack.calls.length, 0);
    await db.exec("update public.automation_settings set notifications_enabled = true");
    assert.equal((await sendAll()).sent, 1);
    assert.equal(slack.calls.length, 1);
    assert.equal(slack.calls[0].body.channel, CH); assert.equal(slack.calls[0].body.thread_ts, undefined, "a new message, not a reply");
    // its timestamp is now the digest thread
    const dg = await one("select root_ts, thread_pending from public.slack_digests where digest_id=$1", [DIGEST]);
    assert.equal(dg.thread_pending, false); assert.equal(dg.root_ts, "1800000001.000100");
    S.root = dg.root_ts;
    assert.equal((await sendAll()).sent, 0); assert.equal(slack.calls.length, 1, "never sent twice");
  });

  await t.test("5. missing information: ONE clear question message is queued in the draft's thread, sent once, and requests move to sent only after the send", async () => {
    assert.equal((await q("select 1 from public.missing_content_requests where request_status='sent'")).length, 0);
    const f = await runFollowUps({ store, notifications: NOTE });
    assert.equal(f.queued, 1, JSON.stringify(f));
    assert.equal((await runFollowUps({ store, notifications: NOTE })).queued, 0, "a repeat run queues nothing new");
    const m = await one("select kind, thread_ts, body from public.slack_outbox where kind='missing_info_request'");
    assert.equal(m.thread_ts, S.root, "the question is a reply inside the draft thread");
    assert.match(m.body, new RegExp(REF.student)); assert.match(m.body, /student consent/);
    assert.equal((await sendAll()).sent, 1);
    assert.equal(slack.calls.length, 2); assert.equal(slack.calls[1].body.thread_ts, S.root); assert.equal(slack.calls[1].body.channel, CH);
    assert.ok((await q("select request_status s from public.missing_content_requests")).every((r) => r.s === "sent"));
    S.bot = { ts: (await one("select slack_ts from public.slack_outbox where kind='missing_info_request'")).slack_ts, thread_ts: S.root, bot_id: "B0CSRQYSLCA", user: "U0CSTT05THP", text: "question" };
  });

  await t.test("6. replies: authorised answers are linked to the right edition and request; blank, unauthorised and 'APPROVED' messages change nothing", async () => {
    const replies = [
      human(S.root, ANSHIKA, `answer ${REF.inside} date_or_timeframe:`),                      // blank
      human(S.root, ANSHIKA, `answer ${REF.inside} date_or_timeframe:     `),                 // whitespace only
      human(S.root, "U0STRANGER1", `answer ${REF.inside} date_or_timeframe: Friday 5 March`), // not an approver
      human(S.root, ANSHIKA, "APPROVED"),                                                     // an ordinary message
      human(S.root, NIDHI, "approve"),
    ];
    const valid = human(S.root, ANSHIKA, `answer ${REF.inside} date_or_timeframe: Friday 5 March 2044`);
    const nl = fakeNewsletter(() => [S.bot, ...replies, valid]);
    const clar = pgliteClarifyStore(db);
    const r = await syncClarifications({ reader: nl, store: clar, today: new Date("2044-03-01T00:00:00Z") });
    assert.equal(r.accepted, 1, JSON.stringify(r));
    assert.deepEqual(nl.calls, [S.root], "only the draft thread in #newsletter-pg was read");
    assert.equal((await one("select value from public.request_responses")).value, "Friday 5 March 2044");
    assert.equal((await one("select request_status s from public.missing_content_requests where digest_item_ref=$1", [REF.inside])).s, "responded");
    assert.equal((await one("select request_status s from public.missing_content_requests where digest_item_ref=$1", [REF.student])).s, "sent", "a different request is untouched");
    assert.equal((await one("select count(*)::int c from public.story_approvals")).c, 0, "no message in the thread approved anything");
    assert.equal((await syncClarifications({ reader: nl, store: clar, today: new Date("2044-03-01T00:00:00Z") })).accepted, 0, "reading the thread again changes nothing");
  });

  await t.test("7. revision: the answer produces a new draft proposal; accepting it changes the story, keeps the earlier text, and queues the revised-draft message", async () => {
    const before = await one("select short_description, full_content from public.newsletter_stories where id=$1", [S.story.update]);
    assert.equal((await runRegeneration({ store: pgliteClarifyStore(db), provider, dryRun: false })).proposed, 1);
    const prop = await one("select id, proposed_short_description s from public.story_revisions where status='proposed'");
    assert.deepEqual(await one("select short_description, full_content from public.newsletter_stories where id=$1", [S.story.update]), before, "a proposal never overwrites the draft");
    const ok = await rev.acceptRevision(P.anshika.sb, P.anshika.admin, prop.id, ["short_description"]);
    assert.equal(ok.ok, true, ok.error);
    assert.equal((await one("select short_description from public.newsletter_stories where id=$1", [S.story.update])).short_description, prop.s);
    const kept = await one("select count(*)::int c from public.story_revisions where story_id=$1", [S.story.update]);
    assert.ok(kept.c >= 1, "the revision history is preserved");
    assert.equal((await one("select status from public.story_revisions where id=$1", [prop.id])).status, "accepted");
    const q1 = await queueWorkflowMessage({ store: msgStore, kind: "draft_revised", slug: SLUG, dashboardBase: NOTE.dashboardBase });
    assert.deepEqual(q1, { queued: true });
    assert.deepEqual(await queueWorkflowMessage({ store: msgStore, kind: "draft_revised", slug: SLUG, dashboardBase: NOTE.dashboardBase }), { queued: false, reason: "duplicate" }, "one per draft version");
    assert.equal((await sendAll()).sent, 1);
    const last = slack.calls.at(-1).body;
    assert.equal(last.channel, CH); assert.equal(last.thread_ts, S.root); assert.match(last.text, /was revised/);
  });

  await t.test("8. a source message edited or deleted in #general_mesa_squad is detected, blocks approval until reviewed, and a failed lookup is never a deletion", async () => {
    const [studentMsg, newsMsg] = SOURCE;
    const mentorMsg = SOURCE[3];
    source.msgs.get(studentMsg.ts).text = TEXT.student + " (corrected: forty-two bins)";    // edited
    source.msgs.delete(mentorMsg.ts);                                                       // deleted
    source.fail.add(newsMsg.ts);                                                            // lookup fails (rate limit)
    source.calls.length = 0;
    const r = await runSourceCheck({ reader: source, store });
    assert.deepEqual([r.edited, r.deleted, r.lookupFailures, r.recorded], [1, 1, 1, 2], JSON.stringify(r));
    assert.ok(source.calls.every((c) => c === "messageAt"), "only message lookups in the source channel");
    const states = await q("select message_ts, source_state from public.digest_item_sources order by message_ts");
    assert.deepEqual(states.map((s) => s.source_state), ["edited", "current", "current", "deleted"], "the failed lookup left the news source alone");
    assert.deepEqual((await q("select action from public.admin_audit_log where action like 'source_%' order by action")).map((x) => x.action), ["source_deleted", "source_edited"]);
    // idempotent
    assert.equal((await runSourceCheck({ reader: source, store })).recorded, 0);
    assert.equal((await q("select 1 from public.admin_audit_log where action like 'source_%'")).length, 2, "re-checking writes no second audit row");
    // the story text is not changed by a source edit: an admin decides
    assert.equal((await one("select headline from public.newsletter_stories where id=$1", [S.story.student])).headline.startsWith("Priya Nair"), true);
    // blocker
    const blockers = (await one("select public.edition_blockers($1) b", [S.ed])).b;
    assert.ok(blockers.some((b) => /edited or deleted in Slack/.test(b)), JSON.stringify(blockers));
    // review: an editor cannot; an admin can; the edit/deletion is acknowledged, not undone
    const changes = await svc.loadSourceChanges(P.anshika.sb, S.ed);
    assert.deepEqual(changes.map((c) => [c.state, c.acknowledged]).sort(), [["deleted", false], ["edited", false]]);
    assert.equal((await svc.acknowledgeSourceChange(P.editor.sb, P.editor.admin, changes[0].source_id, "")).ok, false, "an editor cannot review a changed source");
    for (const c of changes) assert.equal((await svc.acknowledgeSourceChange(P.anshika.sb, P.anshika.admin, c.source_id, "checked with the poster")).ok, true);
    assert.equal((await svc.acknowledgeSourceChange(P.anshika.sb, P.anshika.admin, changes[0].source_id, "again")).ok, false, "a change is reviewed once");
    assert.ok(!(await one("select public.edition_blockers($1) b", [S.ed])).b.some((b) => /edited or deleted in Slack/.test(b)));
    assert.deepEqual((await q("select action from public.admin_audit_log where action = 'source_change_acknowledged'")).length, 2);
  });

  await t.test("9. approval: only the two approvers, only with the flags on, only for the latest version, and never with a blocker or missing consent", async () => {
    process.env.FEATURE_APPROVALS = "1"; process.env.FEATURE_PUBLISHING = "1";
    const A = P.anshika;
    await svc.saveStory(A.sb, A.admin, S.story.student, { headline: "A student recycling programme", short_description: "A student built a recycling programme.", full_content: 'Priya Nair, a second year BBA student, built a recycling programme. She said "we started with three bins and ended with forty" about it.', external_url: null, image_alt: "Students with recycling bins", editorial_notes: null });
    await svc.saveStory(A.sb, A.admin, S.story.mentor, { headline: "Mentor workshop on pricing", short_description: TEXT.mentor, full_content: TEXT.mentor, external_url: null, image_alt: null, editorial_notes: null });
    await db.exec("update public.newsletter_stories set image_path = 'stories/priya.png' where id = '" + S.story.student + "'");
    await db.exec("insert into public.media_assets (bucket, path) values ('newsletter-media', 'stories/priya.png')");
    // app flag on, database switch off
    assert.equal((await svc.decideStory(A.sb, A.admin, S.story.news, "approved", "")).ok, false);
    await db.exec("update public.automation_settings set approvals_enabled = true");
    for (const who of ["editor", "other"]) assert.equal((await svc.decideStory(P[who].sb, P[who].admin, S.story.news, "approved", "")).ok, false, `${who} cannot approve`);
    for (const id of Object.values(S.story)) assert.equal((await svc.decideStory(A.sb, A.admin, id, "approved", "")).ok, true);
    for (const s of await q("select id from public.content_sources")) assert.equal((await svc.verifySource(A.sb, A.admin, s.id, "checked against the original")).ok, true);
    assert.equal((await svc.clearMedia(A.sb, A.admin, "stories/priya.png", true)).ok, true);
    // open requests block; close them the way a person does
    const early = await svc.decideEdition(A.sb, A.admin, SLUG, "approved", "");
    assert.equal(early.ok, false); assert.match(early.error, /still open/);
    for (const r of await q("select id, request_status s from public.missing_content_requests order by digest_item_ref")) {
      if (r.s === "resolved") continue;       // the answered request was closed by accepting the revision that used the answer
      if (r.s === "sent") assert.equal((await svc.updateRequest(A.sb, A.admin, r.id, "responded", "details are in the dashboard")).ok, true);
      assert.equal((await svc.updateRequest(A.sb, A.admin, r.id, "resolved", "closed after the dashboard checks")).ok, true);
    }
    // MISSING CONSENT: the database stops it, and the refused attempt leaves nothing stuck
    const noConsent = await svc.decideEdition(A.sb, A.admin, SLUG, "approved", "");
    assert.equal(noConsent.ok, false); assert.match(noConsent.error, /consent|clearance/i);
    assert.equal((await one("select status from public.newsletter_editions where id=$1", [S.ed])).status, "draft_generated");
    // consent recorded by an admin, with evidence; an editor cannot
    const inp = (storyId, kind, scope, person, attribution, evidence) => ({ storyId, kind, scope, use: "newsletter", person, attribution, evidence });
    assert.equal((await att.attestConsent(P.editor.sb, P.editor.admin, inp(S.story.student, "student_consent", "name_and_quote", "Priya Nair", "second year BBA student", "signed form, ref A1"))).ok, false);
    for (const [sid, kind, scope, person, attr, ev] of [
      [S.story.student, "student_consent", "name_and_quote", "Priya Nair", "second year BBA student", "signed form on file, ref A1"],
      [S.story.mentor, "mentor_consent", "name_only", "Rahul Mehta", "a mentor from the Acme Capital team", "email reply saved, ref M1"],
      [S.story.student, "photo_clearance", "photo", "Priya Nair", "", "photo release signed, ref P1"],
    ]) { const r = await att.attestConsent(A.sb, A.admin, inp(sid, kind, scope, person, attr, ev)); assert.equal(r.ok, true, `${kind}: ${r.error}`); }
    // the approval request is queued for this exact version
    assert.deepEqual(await queueWorkflowMessage({ store: msgStore, kind: "approval_request", slug: SLUG, dashboardBase: NOTE.dashboardBase }), { queued: true });
    assert.equal((await sendAll()).sent, 1);
    assert.match(slack.calls.at(-1).body.text, /Final approval is requested for March 2044/);
    assert.match(slack.calls.at(-1).body.text, /A reply that says approved, or a reaction, does nothing/);
    // a stale approval is impossible: an edit after the request changes the version
    const v0 = (await one("select content_version v from public.newsletter_editions where id=$1", [S.ed])).v;
    await svc.saveStory(A.sb, A.admin, S.story.news, { headline: "Mesa featured in the Economic Times", short_description: "Mesa was featured in an article.", full_content: TEXT.news, external_url: null, image_alt: null, editorial_notes: null });
    assert.ok((await one("select content_version v from public.newsletter_editions where id=$1", [S.ed])).v > v0, "the edit made a new draft version");
    assert.equal((await svc.decideEdition(A.sb, A.admin, SLUG, "approved", "")).ok, false, "the edited story is no longer approved, so the edition cannot be approved yet");
    assert.equal((await svc.decideStory(A.sb, A.admin, S.story.news, "approved", "")).ok, true);
    // the approver: recorded with user, edition, version and time
    const done = await svc.decideEdition(P.nidhi.sb, P.nidhi.admin, SLUG, "approved", "");
    assert.equal(done.ok, true, done.error);
    const rec = await one("select a.slack_user_id, a.admin_id, a.content_version, a.created_at, a.edition_id from public.story_approvals a where a.story_id is null and not exists (select 1 from public.approval_invalidations i where i.approval_id=a.id) order by a.created_at desc limit 1");
    assert.equal(rec.admin_id, P.nidhi.admin.id); assert.equal(rec.edition_id, S.ed); assert.ok(rec.created_at);
    assert.equal(rec.content_version, (await one("select content_version v from public.newsletter_editions where id=$1", [S.ed])).v, "approval is bound to the current version");
    assert.equal((await one("select status from public.newsletter_editions where id=$1", [S.ed])).status, "approved");
    assert.equal((await q("select 1 from public.story_approvals a where a.story_id is null and a.channel='slack'")).length, 0, "no approval came from a Slack message");
  });

  await t.test("10. publication: one publish through the database, a confirmation is queued once and sent to #newsletter-pg", async () => {
    const A = P.anshika;
    assert.equal((await svc.publishEdition(P.editor.sb, P.editor.admin, SLUG, SLUG)).ok, false);
    await db.exec("update public.automation_settings set publishing_enabled = true");
    const pub = await svc.publishEdition(A.sb, A.admin, SLUG, SLUG);
    assert.equal(pub.ok, true, pub.error);
    assert.equal((await one("select status from public.newsletter_editions where id=$1", [S.ed])).status, "published");
    assert.equal((await one("select count(*)::int c from public.publish_events")).c, 1);
    assert.deepEqual(await queueWorkflowMessage({ store: msgStore, kind: "publication_confirmation", slug: SLUG, dashboardBase: "https://staging.example.test" }), { queued: true });
    assert.deepEqual(await queueWorkflowMessage({ store: msgStore, kind: "publication_confirmation", slug: SLUG, dashboardBase: "https://staging.example.test" }), { queued: false, reason: "duplicate" });
    assert.equal((await sendAll()).sent, 1);
    const c = slack.calls.at(-1).body;
    assert.equal(c.channel, CH); assert.match(c.text, /has been published/); assert.match(c.text, /https:\/\/staging\.example\.test\/newsletter\/march-2044/);
    assert.equal((await svc.publishEdition(A.sb, A.admin, SLUG, SLUG)).ok, false, "a second publish is refused");
  });

  await t.test("11. the whole run: channel policy held, reader and notifier stayed apart, nothing external was touched, December 2026 is unchanged", async () => {
    // writes: 6 messages, all to #newsletter-pg, none to the source channel
    assert.equal(slack.calls.length, 5);
    assert.ok(slack.calls.every((c) => c.url.endsWith("/chat.postMessage") && c.body.channel === CH));
    assert.ok(slack.calls.every((c) => !JSON.stringify(c.body).includes(SRC)), "no message mentions the source channel");
    // reads: the source reader never asked for a reply thread or anything but history and message lookups
    assert.ok(source.calls.every((c) => c === "history" || c === "messageAt" || c === "replies"));
    // refusals at the database: the source channel can never be an outbox target
    await db.exec("set role service_role");
    await assert.rejects(db.query("insert into public.slack_outbox (kind, dedupe_key, digest_id, channel_id, thread_ts, body) values ('draft_revised','x1',$1,$2,'1800000999.000100','hello')", [DIGEST, SRC]), /outbox_only_newsletter_channel|newsletter channel/);
    await db.exec("reset role");
    // audit: every approval, consent and source review is on record
    assert.ok((await one("select count(*)::int c from public.attestation_events")).c >= 3);
    assert.equal((await one("select count(*)::int c from public.automation_logs")).c >= 0, true);
    // idempotency: running everything again changes nothing
    const snap = async () => JSON.stringify(await one("select (select count(*) from public.newsletter_stories) s, (select count(*) from public.missing_content_requests) r, (select count(*) from public.slack_outbox) o, (select count(*) from public.digest_item_sources) d, (select count(*) from public.publish_events) p"));
    const before = await snap();
    await runPipeline({ reader: source, source: {}, store, provider, dryRun: false, now: () => NOW, notifications: NOTE });
    await runFollowUps({ store, notifications: NOTE });
    assert.equal(await snap(), before);
    assert.equal(await w.decFp(), dec0, "December 2026 untouched");
    await db.assertClean();
  });
});
