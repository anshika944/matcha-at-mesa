// Direct collection -> drafts -> review cards -> button clicks -> approved edition, on a real Postgres engine (PGlite) with the real migrations.
// Slack and Claude are in-memory fakes: nothing here contacts any network service.
import test from "node:test";
import assert from "node:assert/strict";
import { freshDb, addAdmin } from "../../db-testing/harness.mjs";
import { pgliteStore, pgliteSupabase } from "../../db-testing/pglite-supabase.mjs";
import { fakeSlackPost } from "../../notify/__tests__/fake-slack.mjs";
import { createMockProvider } from "../../ai/newsletter-ai.ts";
import { handleInteraction } from "../../review/review.ts";
import { handleSetup, showHome } from "../../review/setup-home.ts";
import { createReviewSlack } from "../../slack/review-client.ts";
import * as svc from "../../workflow/service.ts";
import * as att from "../../workflow/attestations.ts";
import { runAutomationWith } from "../automation.ts";

process.env.FEATURE_APPROVALS = "1";
const NIDHI = "U0B2DH0MZ2A", ANSHIKA = "U0C3CJ4NT52", CH = "C0CN3CL9Y1Z", SOURCE = "C04RK5MMX18";
const NOW = new Date("2026-12-28T06:00:00Z");
const ts = (n) => `${Math.floor(NOW.getTime() / 1000) - 86400 * n}.000100`;
const NEWS = ts(9), STUDENT = ts(6), PRIVATE = ts(5), BOT = ts(4);
const MESSAGES = [
  { ts: NEWS, user: "U0STAFF0001", text: "Harbour Weekly covered the Mesa lantern programme in its Friday edition.", reply_count: 1 },
  { ts: STUDENT, user: "U0STAFF0002", text: "Orchard glacier: one of our students won the regional compass prize." },
  { ts: PRIVATE, user: "U0STAFF0003", text: "Reminder that Asha is on medical leave after surgery, salary will be adjusted." },
  { ts: BOT, bot_id: "B0SOMEBOT", text: "Automated standup reminder for everybody in the channel." },
];
const NAMES = { U0STAFF0001: "Meera Iyer", U0STAFF0002: "Kabir \"KB\" <Sen>" };
const sourceReader = (messages = MESSAGES, channelId = SOURCE) => ({
  channelId, reads: 0, asked: [],
  async userName(id) { this.asked.push(id); return NAMES[id] ?? null; },
  async history() { this.reads++; return { items: messages, complete: true }; },
  async replies(root) { return { items: [{ ts: root, user: "U0STAFF0001", text: "root" }, { ts: `${Number(root.split(".")[0]) + 60}.000200`, thread_ts: root, user: "U0STAFF0002", text: "The violin meadow team ran it." }], complete: true }; },
});
/** Picks the news and student messages; `failFor` makes drafting throw while that text is in the prompt. */
function fakeClaude() {
  const mock = createMockProvider();
  const p = { name: "fake", prompts: [], selections: 0, failFor: null,
    async complete(r) {
      p.prompts.push(r.user);
      if (r.input?.rewrite && p.rewrite) return p.rewrite(r.input);
      if (r.input) { if (p.failFor && r.user.includes(p.failFor)) throw new Error("overloaded"); return mock.complete(r); }
      p.selections++;
      return JSON.stringify({ items: [{ section: "news", message_ids: [`${SOURCE}:${NEWS}`, "9999999999.000000"], summary: "Press" }, { section: "students", message_ids: [`${SOURCE}:${STUDENT}`], summary: "Prize" }, { section: "inside", message_ids: [`${SOURCE}:${NEWS}`], summary: "repeat" }] });
    } };
  return p;
}
async function setup({ switches = true, unlocked = true } = {}) {
  const db = await freshDb(["m1", "m2", "p3a", "p3b", "p3d", "p3e", "p3f", "p3g", "p3j", "p3k", "p3l"]);
  const people = { nidhi: await addAdmin(db, { role: "admin", slack: NIDHI, name: "Nidhi" }), anshika: await addAdmin(db, { role: "admin", slack: ANSHIKA, name: "Anshika" }) };
  await db.query("update public.automation_settings set enabled = $1, notifications_enabled = $1, approvals_enabled = $1, collect_day = 20 where id = 1", [switches]);
  if (unlocked) await db.query("update public.protected_editions set unlocked = true where slug = 'january-2027'");
  const store = pgliteStore(db, { pending: true });
  const post = fakeSlackPost();
  const slack = createReviewSlack({ token: "xoxb-test-token", fetchImpl: post.fetchImpl });
  const ai = fakeClaude(), source = sourceReader();
  const o = { dryRun: false, store, provider: () => ai, sources: [source], slack, baseUrl: "https://news.example.test", now: NOW, sleep: async () => {} };
  const run = (over = {}) => runAutomationWith({ ...o, ...over });
  const nidhi = { sb: pgliteSupabase(db, { role: "authenticated", userId: people.nidhi.userId }), admin: { id: people.nidhi.adminId, name: "Nidhi", email: "n@example.test", role: "admin", slack_user_id: NIDHI } };
  const one = async (sql, p = []) => (await db.query(sql, p)).rows[0];
  // the newest version of every card, as a person would see it in the thread
  const cards = () => { const m = new Map(); let n = 0; for (const c of post.calls) { if (c.url.endsWith("chat.postMessage")) m.set(`${1800000000 + ++n}.000100`, c.body); else { n++; if (c.url.endsWith("chat.update")) m.set(c.body.ts, c.body); } } return [...m.values()]; };
  const buttons = () => cards().flatMap((c) => (c.blocks ?? []).filter((b) => b.type === "actions").flatMap((b) => b.elements)).map((b) => ({ ...b, parsed: JSON.parse(b.value) }));
  let clicks = 0;
  const click = async (button, user = NIDHI, reason, provider) => {
    let r = await handleInteraction({ type: "block_actions", trigger_id: "T1", user: { id: user }, channel: { id: CH }, message: { thread_ts: "1800000001.000100" }, actions: [{ action_id: button.action_id, value: button.value, action_ts: `17000000${10 + ++clicks}.000001` }] }, { store, slack, provider, baseUrl: o.baseUrl, sleep: o.sleep });
    if (reason !== undefined) {
      const view = post.calls.at(-1).body.view;
      r = await handleInteraction({ type: "view_submission", user: { id: user }, view: { id: `V${++clicks}`, callback_id: view.callback_id, private_metadata: view.private_metadata, state: { values: { reason: { text: { value: reason } } } } } }, { store, slack, provider, baseUrl: o.baseUrl, sleep: o.sleep });
    }
    await r.work?.();
    return r;
  };
  const setupDeps = { store, baseUrl: o.baseUrl, sleep: o.sleep, slackFor: (channel) => createReviewSlack({ token: "xoxb-test-token", channel, fetchImpl: post.fetchImpl }), access: async (c) => (c === "C0NOTJOINED" ? "not_in_channel" : null) };
  const home = () => post.calls.filter((c) => c.url.endsWith("views.publish")).at(-1).body;
  const save = async (values, user = NIDHI, action_id = "setup_save") => { await handleSetup({ type: "block_actions", user: { id: user }, view: { type: "home", state: { values } }, actions: [{ action_id }] }, setupDeps).work(); return JSON.stringify(home()); };
  /** What a full admin does on the dashboard's Consent page. */
  const consent = async (storyId) => { const r = await att.attestConsent(nidhi.sb, nidhi.admin, { storyId, kind: "student_consent", scope: "name_only", use: "newsletter", person: "Orchard glacier", attribution: "one of our students", evidence: "signed form on file, ref A1" }); assert.equal(r.ok, true, r.error); };
  return { db, store, post, setupDeps, consent, home, save, ai, source, run, nidhi, one, cards, buttons, click };
}
const approveOf = (w, kind, i = 0) => w.buttons().filter((b) => b.action_id === "review_approved" && b.parsed.kind === kind)[i];

test("collects once, withholds private messages, keeps the original words and posts only in #newsletter-pg", async () => {
  const w = await setup();
  const r = await w.run();
  assert.deepEqual([r.ok, r.failures, r.collect.status, r.collect.edition, r.collect.items, r.collect.withheldPrivate, r.drafted], [true, [], "collected", "2027-01", 2, 1, 2]);
  const sent = w.ai.prompts.join("\n");
  assert.doesNotMatch(sent, /medical leave|standup/, "private and bot messages never reach the model");
  assert.equal((await w.one("select text_verbatim t from public.digest_item_sources where message_ts=$1", [STUDENT])).t, MESSAGES[1].text);
  assert.equal(w.cards().length, 4, "thread root, two stories, edition");
  assert.ok(w.post.calls.every((c) => c.body.channel === CH) && !JSON.stringify(w.post.calls.map((c) => c.body.channel)).includes(SOURCE));
  const root = await w.one("select root_ts from public.slack_digests");
  assert.equal(root.root_ts, "1800000001.000100", "decisions are tied to the real thread");

  const calls = w.post.calls.length;
  const again = await w.run();
  assert.deepEqual([again.ok, again.collect.status, w.ai.selections, w.source.reads, w.post.calls.length], [true, "already_collected", 1, 1, calls], "a second run costs and posts nothing");
});

test("does nothing before the configured day, while switched off, or in a dry run; a mock AI can never use up an edition", async () => {
  const w = await setup();
  assert.equal((await w.run({ now: new Date("2026-12-10T06:00:00Z") })).collect.status, "not_due");
  const dry = await w.run({ dryRun: true, store: null });
  assert.deepEqual([dry.collect.status, dry.collect.messages, dry.collect.withheldPrivate], ["dry_run", 3, 1]);
  assert.deepEqual((await w.run({ provider: createMockProvider })).failures, ["collect"]);
  assert.equal(w.ai.prompts.length + w.post.calls.length, 0);
  assert.equal((await w.one("select count(*)::int c from public.slack_digests")).c, 0);
  const off = await setup({ switches: false });
  const r = await off.run();
  assert.deepEqual([r.collect.status, r.review.switchedOff, off.post.calls.length, off.ai.prompts.length], ["switched_off", true, 0, 0]);
});

test("LOOPHOLE 1+2: a failed item is reported, retried alone, blocks approval, and gives up visibly after three tries", async () => {
  const w = await setup();
  w.ai.failFor = "Orchard glacier";
  const r1 = await w.run();
  assert.deepEqual([r1.ok, r1.failures, r1.drafted, r1.retrying], [false, ["items_waiting_for_retry"], 1, 1]);
  const ed = (await w.one("select id from public.newsletter_editions where slug='january-2027'")).id;
  assert.match((await w.one("select public.edition_blockers($1)::text b", [ed])).b, /still being drafted/);
  w.ai.failFor = null; w.ai.prompts.length = 0;
  const r2 = await w.run();
  assert.deepEqual([r2.ok, r2.drafted], [true, 1]);
  assert.ok(w.ai.prompts.every((p) => !p.includes("Harbour Weekly")), "the finished item is not paid for twice");

  const x = await setup();
  x.ai.failFor = "Orchard glacier";
  for (let i = 0; i < 3; i++) await x.run();
  x.ai.prompts.length = 0;
  await x.run();
  assert.equal(x.ai.prompts.length, 0, "no more calls after three tries");
  const b = await svc.loadBundle(x.nidhi.sb, "january-2027");
  assert.deepEqual(b.failedItems.map((f) => f.attempts), [3], "the dashboard shows it");
});

test("a run that is cut off keeps every finished draft, and the next run pays only for the rest", async () => {
  const w = await setup();
  let saves = 0;
  const cut = { ...w.store, createDrafts: async (p) => { if (++saves > 1) throw new Error("host stopped the run"); return w.store.createDrafts(p); } };
  const r1 = await w.run({ store: cut });
  assert.deepEqual([r1.ok, r1.failures], [false, ["draft"]]);
  assert.equal((await w.one("select count(*)::int c from public.newsletter_stories")).c, 1);
  w.ai.prompts.length = 0;
  const r2 = await w.run();
  assert.deepEqual([r2.ok, r2.drafted, w.ai.prompts.some((p) => p.includes("Harbour Weekly"))], [true, 1, false]);
  assert.match(w.cards()[0].text, /2 possible stories/, "the first message is corrected too");

  const x = await setup();
  const none = await x.run({ draftingMs: 0 });                     // out of time before the first item: normal, not a failure
  assert.deepEqual([none.ok, none.drafted], [true, 0]);
  assert.equal((await x.run()).drafted, 2);
});

test("clicks: only approvers, only the version on screen, reasons required, and the edition is approved but not published", async () => {
  const w = await setup();
  await w.run();
  const story = async (id) => (await w.one("select editorial_status s from public.newsletter_stories where id=$1", [id])).s;
  const first = approveOf(w, "story", 0);

  await w.click(first, "U0OUTSIDER1");
  assert.equal(await story(first.parsed.target), "draft");
  assert.ok(w.post.calls.at(-1).url.endsWith("chat.postEphemeral"));
  assert.equal(approveOf(w, "edition"), undefined, "no final button while stories are undecided");

  // the text changes after the button was drawn
  await w.db.query("update public.newsletter_stories set headline = headline || ' (edited)' where id=$1", [first.parsed.target]);
  await w.click(first);
  assert.equal(await story(first.parsed.target), "draft", "an old button does nothing");
  assert.match(w.post.calls.filter((c) => c.url.endsWith("chat.postEphemeral")).at(-1).body.text, /changed after the button/);
  const fresh = approveOf(w, "story", 0);
  assert.notEqual(fresh.parsed.version, first.parsed.version, "the card was redrawn");

  await w.click(fresh);
  assert.equal(await story(fresh.parsed.target), "approved");
  assert.ok((await w.one("select bool_and(verified_at is not null) v from public.content_sources where story_id=$1", [fresh.parsed.target])).v);

  const student = w.buttons().find((b) => b.action_id === "review_changes_requested" && b.parsed.target !== fresh.parsed.target);
  await w.click(student, ANSHIKA, "Add the name of the prize");
  assert.equal(await story(student.parsed.target), "changes_requested");
  assert.equal((await w.one("select comments c from public.story_approvals where story_id=$1", [student.parsed.target])).c, "Add the name of the prize");
  const yes = w.buttons().find((b) => b.action_id === "review_approved" && b.parsed.target === student.parsed.target);
  assert.match(yes.confirm.text.text, /does not record consent/);
  await w.click(yes, ANSHIKA);
  assert.equal((await w.one("select count(*)::int c from public.consent_attestations")).c, 0, "a Slack click never records consent");
  assert.equal(approveOf(w, "edition"), undefined, "no final button before the consent is recorded");
  assert.match(JSON.stringify(w.cards()), /no recorded student consent.*\/admin\/editions\/january-2027\/consent\|/s);
  await w.consent(student.parsed.target);
  await w.run();

  const final = approveOf(w, "edition");
  assert.ok(final, "the final button appears once nothing is left");
  await w.click(final);
  const e = await w.one("select status, published_at, approved_via_slack_user u from public.newsletter_editions where slug='january-2027'");
  assert.deepEqual([e.status, e.published_at, e.u], ["approved", null, NIDHI]);
  assert.equal(w.buttons().length, 0, "an approved edition shows no buttons");
  await w.click(yes, ANSHIKA);
  assert.equal((await w.one("select status s from public.newsletter_editions where slug='january-2027'")).s, "approved");
});

test("LOOPHOLE 3: a typed approval refused once can never apply later", async () => {
  const w = await setup();
  await w.run();
  const { root_ts } = await w.one("select root_ts from public.slack_digests");
  const typed = () => w.one("select public.apply_slack_decision($1,$2,'1700000099.000001',$3,'approved','', clock_timestamp()) r", [CH, root_ts, NIDHI]).then((x) => x.r);
  assert.equal((await typed()).reason, "blocked");
  for (const i of [0, 0]) await w.click(approveOf(w, "story", i));
  await w.consent(await studentId(w));
  await w.run();
  assert.ok(approveOf(w, "edition"), "nothing blocks it any more");
  assert.equal((await typed()).reason, "refused_earlier");
});

test("CONSENT: an edition approved in the dashboard needs the recorded consent, and withdrawing it reopens the edition", async () => {
  const w = await setup();
  await w.run();
  const status = async () => (await w.one("select status s from public.newsletter_editions where slug='january-2027'")).s;
  const b = await svc.loadBundle(w.nidhi.sb, "january-2027");
  for (const s of b.stories) {
    for (const src of b.sourcesByStory[s.id] ?? []) await svc.verifySource(w.nidhi.sb, w.nidhi.admin, src.id, "ok");
    assert.equal((await svc.decideStory(w.nidhi.sb, w.nidhi.admin, s.id, "approved", "")).ok, true);
  }
  const approve = () => svc.decideEdition(w.nidhi.sb, w.nidhi.admin, "january-2027", "approved", "");
  assert.match((await approve()).error, /no recorded student consent/, "the database refuses it");
  await w.consent(await studentId(w));
  assert.equal((await approve()).ok, true);
  assert.equal(await status(), "approved");
  const { id } = await w.one("select id from public.consent_attestations");
  assert.equal((await att.revokeConsent(w.nidhi.sb, w.nidhi.admin, id, "asked to be left out")).ok, true);
  assert.notEqual(await status(), "approved");
});

test("CONSENT: a rewrite that changes who the story describes asks for the consent again", async () => {
  const w = await setup();
  await w.run();
  const id = await studentId(w);
  await w.consent(id);
  const state = async () => (await w.one("select public.attestation_review(id)->>'state' s from public.consent_attestations")).s;
  assert.equal(await state(), "valid");
  w.ai.rewrite = () => answer();
  await w.click(buttonFor(w, id, "changes_requested"), ANSHIKA, "Name the student: Asha Rao", () => w.ai);
  assert.equal(await state(), "requires_review");
});

test("GATES: a locked edition stops the run before the paid selection; approvals switched off refuse a click in plain words", async () => {
  const w = await setup({ unlocked: false });
  const r = await w.run();
  assert.deepEqual([r.ok, r.failures, r.collect.status, w.source.reads, w.ai.prompts.length], [false, ["edition_locked"], "edition_locked", 0, 0]);
  await w.db.exec("update public.protected_editions set unlocked = true where slug = 'january-2027'");
  assert.equal((await w.run()).ok, true, "the next run collects once it is unlocked");

  await w.db.exec("update public.automation_settings set approvals_enabled = false");
  const b = approveOf(w, "story", 0);
  await w.click(b);
  assert.equal((await w.one("select editorial_status s from public.newsletter_stories where id=$1", [b.parsed.target])).s, "draft");
  assert.match(w.post.calls.filter((c) => c.url.endsWith("chat.postEphemeral")).at(-1).body.text, /switched off/);
  await w.click(w.buttons().find((x) => x.action_id === "review_rejected" && x.parsed.target === b.parsed.target), NIDHI, "Not for this month");
  assert.equal((await w.one("select editorial_status s from public.newsletter_stories where id=$1", [b.parsed.target])).s, "rejected", "leaving a story out is always possible");
});

const answer = (over = {}) => JSON.stringify({ relevant: true, relevance_reason: "ok", section: "students", headline: "Asha Rao wins the regional compass prize", summary: "Asha Rao, a Mesa student, won the regional compass prize.", body: null,
  claims: [{ text: "won", source_id: "s1", quote: "won the regional compass prize" }, { text: "name", source_id: "request", quote: "Asha Rao" }], attribution: [{ source_id: "s1", label: "Slack" }], missing_info: [], confidence: 0.9, ...over });
const studentId = async (w) => (await w.one("select s.id from public.newsletter_stories s join public.newsletter_sections k on k.id=s.section_id where k.section_key='students'")).id;
const buttonFor = (w, id, decision) => w.buttons().find((b) => b.action_id === `review_${decision}` && b.parsed.target === id);
const cardFor = (w, id) => JSON.stringify(w.cards().find((c) => JSON.stringify(c.blocks ?? []).includes(`/stories/${id}|`)));

test("NAMES: posters, repliers and mentions are stored by name, reach the model and show on the card; other people are never looked up", async () => {
  const w = await setup();
  const messages = MESSAGES.map((m) => (m.ts === STUDENT ? { ...m, text: `${m.text} Congratulations <@U0STAFF0001>, <@U0STAFF0001|meera> and <@U0GONE00001>!` } : m));
  const source = sourceReader(messages);
  assert.equal((await w.run({ sources: [source] })).ok, true);
  const rows = (await w.db.query("select message_ts, author_user_id, author_display_name n, text_verbatim t from public.digest_item_sources")).rows;
  const by = Object.fromEntries(rows.map((r) => [r.message_ts, r]));
  assert.deepEqual([by[NEWS].n, by[STUDENT].n, by[STUDENT].author_user_id], ["Meera Iyer", "Kabir KB Sen", "U0STAFF0002"]);
  assert.match(by[STUDENT].t, /Congratulations @Meera Iyer, @Meera Iyer and @unknown!/);
  assert.equal((await w.one("select source_author a from public.content_sources where source_message_id=$1", [STUDENT])).a, "Kabir KB Sen", "the dashboard shows the name");
  assert.ok(w.ai.prompts.some((p) => p.includes('posted_by="Meera Iyer"')) && w.ai.prompts.some((p) => /id="r1"[^>]*posted_by="Kabir KB Sen"/.test(p)));
  assert.doesNotMatch(w.ai.prompts[0], /Meera|Kabir/, "names are not part of the selection step");
  assert.match(cardFor(w, await studentId(w)), /Posted by Kabir KB Sen/);
  assert.deepEqual([...source.asked].sort(), ["U0GONE00001", "U0STAFF0001", "U0STAFF0002"], "once each, and not the withheld private message's author");
});

test("NAMES: without the users:read permission the run stops before the paid selection and stores nothing", async () => {
  const w = await setup();
  const r = await w.run({ sources: [{ ...sourceReader(), userName: async () => { throw new Error("missing_scope"); } }] });
  assert.deepEqual([r.failures.includes("collect"), w.ai.selections, (await w.one("select count(*)::int c from public.slack_digests")).c], [true, 0, 0]);
});

test("REWRITE: Needs changes rewrites the story at once, keeps the old text, and the new text needs its own approval", async () => {
  const w = await setup();
  await w.run();
  const id = await studentId(w), old = await w.one("select headline h from public.newsletter_stories where id=$1", [id]);
  const oldApprove = buttonFor(w, id, "approved");
  w.ai.rewrite = () => answer();
  await w.click(buttonFor(w, id, "changes_requested"), ANSHIKA, "Name the student: Asha Rao", () => w.ai);
  assert.match(w.ai.prompts.at(-1), /<reviewer_request id="request"[^>]*>\nName the student: Asha Rao\n<\/reviewer_request>/);
  const now = await w.one("select headline h, editorial_status s from public.newsletter_stories where id=$1", [id]);
  assert.deepEqual([now.h, now.s], ["Asha Rao wins the regional compass prize", "awaiting_review"]);
  const v = await w.one("select status, applied_before->>'headline' b, decided_by from public.story_revisions where story_id=$1", [id]);
  assert.deepEqual([v.status, v.b], ["accepted", old.h]);
  assert.match(cardFor(w, id), /Asha Rao wins.*Rewritten after this request: Name the student/s);
  assert.match(w.post.calls.at(-1).body.text, /rewritten as you asked/);

  await w.click(oldApprove);
  assert.equal((await w.one("select editorial_status s from public.newsletter_stories where id=$1", [id])).s, "awaiting_review", "the button of the old text does nothing");
  await w.click(buttonFor(w, id, "approved"));
  assert.equal((await w.one("select editorial_status s from public.newsletter_stories where id=$1", [id])).s, "approved");
  assert.doesNotMatch(cardFor(w, id), /Rewritten after/);
  w.ai.prompts.length = 0;
  await w.run();
  assert.equal(w.ai.prompts.length, 0, "a finished request is never paid for again");
});

test("REWRITE: invented facts are refused, the scheduled run retries, and it gives up visibly after three tries", async () => {
  const w = await setup();
  await w.run();
  const id = await studentId(w), text = () => w.one("select headline h, editorial_status s from public.newsletter_stories where id=$1", [id]);
  const before = (await text()).h;
  w.ai.rewrite = () => answer({ summary: "Asha Rao won 5000 dollars in the regional compass prize." });
  await w.click(buttonFor(w, id, "changes_requested"), ANSHIKA, "Name the student: Asha Rao", () => w.ai);
  assert.deepEqual(await text(), { h: before, s: "changes_requested" });
  assert.match(w.post.calls.at(-1).body.text, /could not be rewritten this time/);
  assert.deepEqual([(await w.run()).failures, (await w.run()).failures], [["rewrites_waiting_for_retry"], ["rewrites_waiting_for_retry"]]);
  w.ai.prompts.length = 0;
  assert.equal((await w.run()).ok, true);
  assert.equal(w.ai.prompts.length, 0);
  assert.match(cardFor(w, id), /could not be rewritten automatically/);
});

test("REWRITE: a hand edit made after the request, or while the model is working, is never overwritten; private requests never reach the model", async () => {
  const w = await setup();
  await w.run();
  const id = await studentId(w), edit = (h) => w.db.query("update public.newsletter_stories set headline=$2 where id=$1", [id, h]);
  const headline = async () => (await w.one("select headline h from public.newsletter_stories where id=$1", [id])).h;
  await w.click(buttonFor(w, id, "changes_requested"), ANSHIKA, "Name the student: Asha Rao");
  w.ai.rewrite = async () => { await edit("Edited during the call"); return answer(); };
  await w.run();
  assert.equal(await headline(), "Edited during the call");
  w.ai.prompts.length = 0;
  await w.run();
  assert.deepEqual([await headline(), w.ai.prompts.length], ["Edited during the call", 0]);

  const x = await setup();
  await x.run();
  x.ai.prompts.length = 0;
  await x.click(buttonFor(x, await studentId(x), "changes_requested"), ANSHIKA, "Mention that she was in hospital for surgery", () => x.ai);
  assert.equal(x.ai.prompts.length, 0);
  assert.equal((await x.one("select failure_code c from public.story_revisions")).c, "excluded_privacy:health");
});

test("REWRITE: a request made in the dashboard is carried out by the next scheduled run", async () => {
  const w = await setup();
  await w.run();
  const id = await studentId(w);
  assert.equal((await svc.decideStory(w.nidhi.sb, w.nidhi.admin, id, "changes_requested", "Name the student: Asha Rao")).ok, true);
  w.ai.rewrite = () => answer();
  assert.equal((await w.run()).rewrites.rewritten, 1);
  assert.match(cardFor(w, id), /Asha Rao wins/);
});

const pick = (sources, review) => ({ ...(sources ? { sources: { pick: { selected_conversations: sources } } } : {}), ...(review ? { review: { pick: { selected_conversation: review } } } : {}) });
const FORGE = "C0FORGE0001", REVIEW2 = "C0REVIEW002";

test("CHANNELS: stories come from every chosen channel, equal timestamps never mix, and one unreadable channel stops the run", async () => {
  const w = await setup();
  const forge = sourceReader([{ ts: NEWS, user: "U0STAFF0001", text: "Violet comet: the forge founders opened their own bakery downtown.", reply_count: 1 }], FORGE);
  const asked = [], replies = forge.replies;
  forge.replies = async (t) => { asked.push(t); return replies.call(forge, t); };
  const complete = w.ai.complete;
  w.ai.complete = async (r) => (r.input ? complete(r) : JSON.stringify({ items: [{ section: "inside", message_ids: [`${FORGE}:${NEWS}`], summary: "Bakery" }, { section: "news", message_ids: [`${SOURCE}:${NEWS}`], summary: "Press" }] }));
  const broken = { ...forge, history: async () => { throw new Error("not_in_channel"); } };
  assert.deepEqual([(await w.run({ sources: [w.source, broken] })).failures, (await w.one("select count(*)::int c from public.slack_digests")).c], [["collect"], 0]);
  assert.equal((await w.run({ sources: [w.source, forge] })).collect.items, 2);
  const rows = (await w.db.query("select slack_channel_id c, text_verbatim t, permalink p from public.digest_item_sources order by 1")).rows;
  assert.deepEqual(rows.map((r) => [r.c, /bakery/.test(r.t), r.p.includes(`/${r.c}/`)]), [[SOURCE, false, true], [FORGE, true, true]].sort());
  assert.deepEqual(asked, [NEWS], "each thread is read in its own channel");
});

test("CHANNELS: the Home tab shows the settings and what is missing; only approvers can change them; bad choices are refused in plain words", async () => {
  const w = await setup();
  await showHome(w.setupDeps, "U0OUTSIDER1");
  assert.doesNotMatch(JSON.stringify(w.home()), /C04RK5MMX18|setup_save/);
  await showHome(w.setupDeps, NIDHI);
  assert.match(JSON.stringify(w.home()), /"initial_conversations":\["C04RK5MMX18"\].*"initial_conversation":"C0CN3CL9Y1Z"/);

  const settings = () => w.one("select source_channel_ids s, newsletter_channel_id r from public.automation_settings");
  const before = await settings();
  await w.save(pick([FORGE], REVIEW2), "U0OUTSIDER1");
  assert.equal((await w.store.saveChannels({ user: "U0OUTSIDER1", sources: [FORGE], review: REVIEW2 })).reason, "unauthorised_user", "the database refuses it as well");
  for (const [values, re] of [[pick([], null), /at least one channel/], [pick([FORGE, CH], CH), /cannot also be/], [pick(["D0DIRECT01"]), /not a channel/], [pick(Array.from({ length: 11 }, (_, i) => `C0MANY000${10 + i}`)), /at most 10/]]) assert.match(await w.save(values), re);
  assert.deepEqual(await settings(), before);

  assert.match(await w.save(pick([SOURCE, "C0NOTJOINED", SOURCE])), /Saved.*C0NOTJOINED>: the bot is not in this channel yet/s);
  assert.deepEqual(await settings(), { s: [SOURCE, "C0NOTJOINED"].sort(), r: CH }, "an untouched field keeps its value, repeats count once");
  assert.equal((await w.one("select metadata->>'by' u from public.automation_logs where workflow_type='channel_settings'")).u, NIDHI);
  await assert.rejects(w.db.query("update public.automation_settings set newsletter_channel_id = $1", [SOURCE]), /settings_never_post_in_a_source/);
  assert.match((await w.nidhi.sb.from("automation_settings").update({ source_channel_ids: [FORGE] }).eq("id", 1)).error.message, /only be changed by/, "not from a dashboard session");
  assert.equal(w.post.calls.filter((c) => c.url.includes("chat.")).length, 0, "saving channels posts nothing by itself");
});

for (const when of ["before the collection", "during a review"]) test(`CHANNELS: approval channel changed ${when}: the whole review works there, earlier decisions are kept`, async () => {
  const w = await setup();
  if (when === "during a review") { await w.run(); await w.click(approveOf(w, "story", 0)); }
  const start = w.post.calls.length;
  await w.save(pick(null, REVIEW2));
  const slack = w.setupDeps.slackFor(REVIEW2);
  if (when === "before the collection") await w.run({ slack });
  const posts = w.post.calls.slice(start).filter((c) => c.url.includes("chat."));
  assert.ok(posts.length >= 4 && posts.every((c) => c.body.channel === REVIEW2));
  const fresh = () => { const m = new Map(); w.post.calls.forEach((c, i) => { if (i < start) return; if (c.url.endsWith("chat.postMessage")) m.set(`${1800000000 + i + 1}.000100`, c.body); else if (c.url.endsWith("chat.update")) m.set(c.body.ts, c.body); });
    return [...m.values()].flatMap((c) => c.blocks.filter((b) => b.type === "actions").flatMap((b) => b.elements)).filter((b) => b.action_id === "review_approved").map((b) => ({ ...b, parsed: JSON.parse(b.value) })); };
  let n = 0;
  const press = async (b, channel = REVIEW2) => { const r = await handleInteraction({ type: "block_actions", trigger_id: "T", user: { id: NIDHI }, channel: { id: channel }, actions: [{ action_id: b.action_id, value: b.value, action_ts: `17000009${10 + ++n}.000001` }] }, { store: w.store, slack, baseUrl: null, sleep: async () => {} }); await r.work?.(); };
  const open = fresh().filter((b) => b.parsed.kind === "story");
  assert.equal(open.length, when === "during a review" ? 1 : 2);
  await press(open[0], CH);
  assert.equal(fresh().filter((b) => b.parsed.kind === "story").length, open.length, "buttons left in the old channel do nothing");
  for (const b of open) await press(b);
  await w.consent(await studentId(w));
  await w.run({ slack });
  await press(fresh().find((b) => b.parsed.kind === "edition"));
  assert.equal((await w.one("select status s from public.newsletter_editions where slug='january-2027'")).s, "approved");
  await assert.rejects(w.store.recordCard({ kind: "root", target: "7f3b1c52-6f0e-4b43-9d0f-0a4f8f6f2c11", channel: CH, ts: "1800000001.000100", signature: "x" }), /not the approval channel/);
});
