// Direct collection -> drafts -> review cards -> button clicks -> approved edition, on a real Postgres engine (PGlite) with the real migrations.
// Slack and Claude are in-memory fakes: nothing here contacts any network service.
import test from "node:test";
import assert from "node:assert/strict";
import { freshDb, addAdmin } from "../../db-testing/harness.mjs";
import { pgliteStore, pgliteSupabase } from "../../db-testing/pglite-supabase.mjs";
import { fakeSlackPost } from "../../notify/__tests__/fake-slack.mjs";
import { createMockProvider } from "../../ai/newsletter-ai.ts";
import { handleInteraction } from "../../review/review.ts";
import { createReviewSlack } from "../../slack/review-client.ts";
import * as svc from "../../workflow/service.ts";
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
const sourceReader = (messages = MESSAGES) => ({
  reads: 0,
  async history() { this.reads++; return { items: messages, complete: true }; },
  async replies(root) { return { items: [{ ts: root, user: "U0STAFF0001", text: "root" }, { ts: `${Number(root.split(".")[0]) + 60}.000200`, thread_ts: root, user: "U0STAFF0002", text: "The violin meadow team ran it." }], complete: true }; },
});
/** Picks the news and student messages; `failFor` makes drafting throw while that text is in the prompt. */
function fakeClaude() {
  const mock = createMockProvider();
  const p = { name: "fake", prompts: [], selections: 0, failFor: null,
    async complete(r) {
      p.prompts.push(r.user);
      if (r.input) { if (p.failFor && r.user.includes(p.failFor)) throw new Error("overloaded"); return mock.complete(r); }
      p.selections++;
      return JSON.stringify({ items: [{ section: "news", message_ids: [NEWS, "9999999999.000000"], summary: "Press" }, { section: "students", message_ids: [STUDENT], summary: "Prize" }, { section: "inside", message_ids: [NEWS], summary: "repeat" }] });
    } };
  return p;
}
async function setup({ switches = true } = {}) {
  const db = await freshDb(["m1", "m2", "p3a", "p3b", "p3d", "p3e", "p3f"]);
  const people = { nidhi: await addAdmin(db, { role: "admin", slack: NIDHI, name: "Nidhi" }), anshika: await addAdmin(db, { role: "admin", slack: ANSHIKA, name: "Anshika" }) };
  await db.query("update public.automation_settings set enabled = $1, notifications_enabled = $1, collect_day = 20 where id = 1", [switches]);
  const store = pgliteStore(db, { pending: true });
  const post = fakeSlackPost();
  const slack = createReviewSlack({ token: "xoxb-test-token", fetchImpl: post.fetchImpl });
  const ai = fakeClaude(), source = sourceReader();
  const o = { dryRun: false, store, provider: () => ai, source, slack, baseUrl: "https://news.example.test", now: NOW, sleep: async () => {} };
  const run = (over = {}) => runAutomationWith({ ...o, ...over });
  const nidhi = { sb: pgliteSupabase(db, { role: "authenticated", userId: people.nidhi.userId }), admin: { id: people.nidhi.adminId, name: "Nidhi", email: "n@example.test", role: "admin", slack_user_id: NIDHI } };
  const one = async (sql, p = []) => (await db.query(sql, p)).rows[0];
  // the newest version of every card, as a person would see it in the thread
  const cards = () => { const m = new Map(); let n = 0; for (const c of post.calls) { if (c.url.endsWith("chat.postMessage")) m.set(`${1800000000 + ++n}.000100`, c.body); else { n++; if (c.url.endsWith("chat.update")) m.set(c.body.ts, c.body); } } return [...m.values()]; };
  const buttons = () => cards().flatMap((c) => (c.blocks ?? []).filter((b) => b.type === "actions").flatMap((b) => b.elements)).map((b) => ({ ...b, parsed: JSON.parse(b.value) }));
  let clicks = 0;
  const click = async (button, user = NIDHI, reason) => {
    let r = await handleInteraction({ type: "block_actions", trigger_id: "T1", user: { id: user }, channel: { id: CH }, message: { thread_ts: "1800000001.000100" }, actions: [{ action_id: button.action_id, value: button.value, action_ts: `17000000${10 + ++clicks}.000001` }] }, { store, slack, baseUrl: o.baseUrl, sleep: o.sleep });
    if (reason !== undefined) {
      const view = post.calls.at(-1).body.view;
      r = await handleInteraction({ type: "view_submission", user: { id: user }, view: { id: `V${++clicks}`, callback_id: view.callback_id, private_metadata: view.private_metadata, state: { values: { reason: { text: { value: reason } } } } } }, { store, slack, baseUrl: o.baseUrl, sleep: o.sleep });
    }
    await r.work?.();
    return r;
  };
  return { db, store, post, ai, source, run, nidhi, one, cards, buttons, click };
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
  assert.match(yes.confirm.text.text, /has agreed to appear/);
  await w.click(yes, ANSHIKA);
  assert.equal((await w.one("select confirmed_by_slack u from public.story_consents where story_id=$1", [student.parsed.target])).u, ANSHIKA);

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
  assert.ok(approveOf(w, "edition"), "nothing blocks it any more");
  assert.equal((await typed()).reason, "refused_earlier");
});

test("LOOPHOLE 4: a student story needs recorded consent in the dashboard too, and withdrawing it reopens the edition", async () => {
  const w = await setup();
  await w.run();
  let b = await svc.loadBundle(w.nidhi.sb, "january-2027");
  for (const s of b.stories) {
    for (const src of b.sourcesByStory[s.id] ?? []) await svc.verifySource(w.nidhi.sb, w.nidhi.admin, src.id, "ok");
    assert.equal((await svc.decideStory(w.nidhi.sb, w.nidhi.admin, s.id, "approved", "")).ok, true);
  }
  b = await svc.loadBundle(w.nidhi.sb, "january-2027");
  assert.deepEqual(b.blockers.filter((x) => !/no recorded consent/.test(x)), []);
  assert.equal(b.blockers.length, 1);
  assert.match((await svc.decideEdition(w.nidhi.sb, w.nidhi.admin, "january-2027", "approved", "")).error, /Cannot approve yet/);
  await assert.rejects(w.db.query("update public.newsletter_editions set status = 'approved', approved_by = $1 where slug='january-2027'", [w.nidhi.admin.id]), /cannot approve: .*consent/, "the database refuses it as well");
  const student = b.stories.find((s) => b.blockers[0].includes(s.headline.slice(0, 50)));
  assert.equal((await svc.setConsent(w.nidhi.sb, w.nidhi.admin, student.id, true, "")).ok, false);
  assert.equal((await svc.setConsent(w.nidhi.sb, w.nidhi.admin, student.id, true, "Agreed by email")).ok, true);
  assert.equal((await svc.decideEdition(w.nidhi.sb, w.nidhi.admin, "january-2027", "approved", "")).ok, true);
  assert.equal((await svc.setConsent(w.nidhi.sb, w.nidhi.admin, student.id, false, "")).ok, true);
  assert.notEqual((await w.one("select status s from public.newsletter_editions where slug='january-2027'")).s, "approved");
});
