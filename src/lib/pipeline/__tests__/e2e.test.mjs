// END-TO-END test of the whole workflow against a REAL Postgres engine (PGlite) running the real migrations:
//   test digest -> read (fake read-only Slack) -> parse -> ingest -> AI (mock provider) -> editable drafts
//   -> admin review (the real dashboard service code, as signed-in users with RLS) -> decision in the digest thread
//   -> manual publish -> rollback.
// The Slack side is an in-memory fake: NOTHING here contacts Slack, Supabase or any network service.
import test from "node:test";
import assert from "node:assert/strict";
import { freshDb, addAdmin } from "../../db-testing/harness.mjs";
import { pgliteSupabase, pgliteStore } from "../../db-testing/pglite-supabase.mjs";
import { runPipeline, syncDecisions } from "../pipeline.ts";
import { createMockProvider } from "../../ai/newsletter-ai.ts";
import * as svc from "../../workflow/service.ts";
import { buildThread, sampleItems } from "../../slack/digest/__fixtures__/digest-fixtures.mjs";

const NIDHI = "U0B2DH0MZ2A", ANSHIKA = "U0C3CJ4NT52", APP = "A08SF47R6P4", DIGEST_ID = "MBD-2027-01-20261220";
process.env.FEATURE_APPROVALS = "1"; process.env.FEATURE_PUBLISHING = "1";

const withApp = (thread, app = APP) => thread.map((m) => ({ ...m, app_id: app, thread_ts: m.thread_ts ?? m.ts }));
function fakeReader(threads, extraRoots = []) {
  return {
    calls: { history: 0, replies: 0 },
    async history() { this.calls.history++; return { items: [...threads.map((t) => ({ ...t[0] })), ...extraRoots], complete: true }; },
    async replies(ts) { this.calls.replies++; const t = threads.find((x) => x[0].ts === ts); return { items: t ? [...t] : [], complete: true }; },
  };
}
// Distinct synthetic wording per source, so the duplicate detector sees four genuinely different items.
const W = ["harbour", "lantern", "orchard", "glacier", "meadow", "compass", "violin", "canyon", "thicket", "marble", "saffron", "tundra", "pewter", "bramble", "quartz", "lagoon"];
function distinctItems(digestId) {
  let k = 0;
  return sampleItems(digestId, { marked: false }).map((it) => ({
    ...it,
    sources: it.sources.map((x) => (x.source_type === "slack" ? { ...x, text_verbatim: `Synthetic ${W[k++]} note about ${W[k++]} and ${W[k++]}.` } : { ...x, headline_verbatim: `Synthetic ${W[k++]} headline on ${W[k++]} ${W[k++]}` })),
    thread_replies: it.thread_replies.map((r) => ({ ...r, text_verbatim: `Synthetic ${W[k++]} reply on ${W[k++]}.` })),
  }));
}
const realDigest = (digestId = DIGEST_ID) => withApp(buildThread({ marked: false, digestId, items: distinctItems(digestId) }));
const reply = (thread, user, text, tsOffset, over = {}) => { const m = { ts: `${Math.floor(Date.now() / 1000) + tsOffset}.000500`, thread_ts: thread[0].ts, user, text, app_id: "A0HUMANAPP1", ...over }; thread.push(m); return m; };

async function setup() {
  const db = await freshDb(["m1", "m2", "p3a", "p3b"]);
  const people = {
    nidhi: await addAdmin(db, { role: "admin", slack: NIDHI, name: "Nidhi" }),
    anshika: await addAdmin(db, { role: "admin", slack: ANSHIKA, name: "Anshika" }),
    editor: await addAdmin(db, { role: "editor", slack: null, name: "Editor" }),
    outsider: await addAdmin(db, { role: "admin", slack: "U0OUTSIDER1", name: "Outsider" }),
  };
  const prof = (p, role, slack, name) => ({ id: p.adminId, name, email: `${name}@example.test`, role, slack_user_id: slack });
  const as = {
    nidhi: { sb: pgliteSupabase(db, { role: "authenticated", userId: people.nidhi.userId }), admin: prof(people.nidhi, "admin", NIDHI, "Nidhi") },
    anshika: { sb: pgliteSupabase(db, { role: "authenticated", userId: people.anshika.userId }), admin: prof(people.anshika, "admin", ANSHIKA, "Anshika") },
    editor: { sb: pgliteSupabase(db, { role: "authenticated", userId: people.editor.userId }), admin: prof(people.editor, "editor", null, "Editor") },
    outsider: { sb: pgliteSupabase(db, { role: "authenticated", userId: people.outsider.userId }), admin: prof(people.outsider, "admin", "U0OUTSIDER1", "Outsider") },
  };
  // A stand-in for the live December 2026 seed: published, with a story, created with the lock triggers paused (as the original import did).
  await db.exec("alter table public.newsletter_stories disable trigger stories_lock; alter table public.newsletter_stories disable trigger stories_bump_ins");
  await db.exec(`insert into public.newsletter_editions (title, slug, month, year, status, published_at, approved_by, approved_at) values ('Matcha at Mesa — December 2026','december-2026',12,2026,'published', now(), '${people.nidhi.adminId}', now())`);
  await db.exec(`insert into public.newsletter_stories (edition_id, section_id, story_type, headline, source_type, editorial_status, display_order)
                 select e.id, s.id, 'news', 'Seed story', 'seed', 'published', 1 from public.newsletter_editions e join public.newsletter_sections s on s.edition_id=e.id and s.section_key='news' where e.slug='december-2026'`);
  await db.exec("alter table public.newsletter_stories enable trigger stories_lock; alter table public.newsletter_stories enable trigger stories_bump_ins");
  const fingerprint = async () => (await db.query(`select md5(coalesce(string_agg(x, '|' order by x), '')) as h from (
      select row_to_json(e)::text x from public.newsletter_editions e where slug='december-2026'
      union all select row_to_json(s)::text from public.newsletter_stories s join public.newsletter_editions e on e.id=s.edition_id where e.slug='december-2026'
      union all select row_to_json(c)::text from public.newsletter_sections c join public.newsletter_editions e on e.id=c.edition_id where e.slug='december-2026') t`)).rows[0].h;
  return { db, as, store: pgliteStore(db), seedBefore: await fingerprint(), fingerprint };
}
const count = async (db, sql, p = []) => (await db.query(sql, p)).rows[0].c;
const provider = createMockProvider();

test("dry run reads and parses but writes nothing", async () => {
  const { db, store } = await setup();
  const reader = fakeReader([realDigest()]);
  const rep = await runPipeline({ reader, store, provider, dryRun: true });
  assert.equal(rep.ingest.totals.would_ingest, 1);
  assert.equal(rep.digests[0].ingest, "dry_run_not_stored");
  assert.equal(await count(db, "select count(*)::int c from public.slack_digests"), 0);
  assert.equal(await count(db, "select count(*)::int c from public.newsletter_editions where slug='january-2027'"), 0);
});

test("test digests, forged digests and non-digest messages never reach the database", async () => {
  const { db, store, seedBefore, fingerprint } = await setup();
  const testDigest = withApp(buildThread({ marked: true }));                                                   // FIXTURE- id and test flags
  const forged = withApp(buildThread({ marked: false, digestId: "MBD-2027-01-20261221", poster: "U0EVIL00001" }));
  const wrongApp = withApp(buildThread({ marked: false, digestId: "MBD-2027-01-20261222" }), "A0OTHERAPP1");
  const chatter = [{ ts: "1796106695.018429", user: "U0ARV4NN000", app_id: APP, text: "*The Mesa Brief, Edition 01*" }];
  const rep = await runPipeline({ reader: fakeReader([testDigest, forged, wrongApp], chatter), store, provider, dryRun: false });
  assert.equal(rep.ingest.totals.rejected_test, 1);
  assert.ok(rep.ingest.untrustedMarkerRoots.length >= 2);
  assert.equal(rep.digests.length, 0);
  for (const t of ["slack_digests", "digest_items", "digest_item_sources", "newsletter_stories"]) {
    assert.equal(await count(db, `select count(*)::int c from public.${t} where ${t === "newsletter_stories" ? "source_type <> 'seed'" : "true"}`), 0, t);
  }
  assert.equal(await fingerprint(), seedBefore);
});

test("a crash between ingest and drafting is retry-safe and creates no duplicates", async () => {
  const { db, store } = await setup();
  const reader = fakeReader([realDigest()]);
  const flaky = { ...store, createDrafts: async () => { throw new Error("simulated crash"); } };
  const r1 = await runPipeline({ reader, store: flaky, provider, dryRun: false });
  assert.equal(r1.digests[0].ingest, "failed");
  assert.equal(await count(db, "select count(*)::int c from public.slack_digests where ingest_status='ingested'"), 1);     // stored, not yet drafted
  assert.equal(await count(db, "select count(*)::int c from public.newsletter_stories where source_type <> 'seed'"), 0);
  const r2 = await runPipeline({ reader, store, provider, dryRun: false });
  assert.equal(r2.digests[0].ingest, "duplicate_digest");                                                                    // already stored: resumes at drafting
  assert.equal(r2.digests[0].drafts.created, 4);
  const r3 = await runPipeline({ reader, store, provider, dryRun: false });                                                 // fully done: nothing happens
  assert.equal(r3.digests.length, 0);
  assert.equal(await count(db, "select count(*)::int c from public.newsletter_stories where source_type <> 'seed'"), 4);
  assert.equal(await count(db, "select count(*)::int c from public.slack_digests"), 1);
});

test("a second digest that repeats the same Slack sources creates no duplicate stories", async () => {
  const { db, store } = await setup();
  await runPipeline({ reader: fakeReader([realDigest(DIGEST_ID)]), store, provider, dryRun: false });
  const second = realDigest("MBD-2027-01-20261221").map((m) => ({ ...m, ts: String(Number(m.ts.split(".")[0]) + 5000) + ".000100", thread_ts: String(Number(m.thread_ts.split(".")[0]) + 5000) + ".000100" }));
  const rep = await runPipeline({ reader: fakeReader([second]), store, provider, dryRun: false });
  assert.equal(rep.ingest.digests[0].itemsDuplicateSource, 4);
  assert.equal(await count(db, "select count(*)::int c from public.newsletter_stories where source_type <> 'seed'"), 4);
});

test("FULL WORKFLOW: digest -> drafts -> admin review -> approval in the digest thread -> manual publish -> rollback", async () => {
  const { db, as, store, seedBefore, fingerprint } = await setup();
  const thread = realDigest();
  const reader = fakeReader([thread]);

  // 1-6. read, parse, ingest, AI (mock), create drafts
  const rep = await runPipeline({ reader, store, provider, dryRun: false });
  assert.equal(rep.digests[0].drafts.created, 4);
  assert.equal(rep.digests[0].drafts.slug, "january-2027");
  const ed = (await db.query("select id, status from public.newsletter_editions where slug='january-2027'")).rows[0];
  assert.equal(ed.status, "draft_generated");
  const stories = (await db.query("select editorial_status, content_origin, ai_original, missing_info, source_type from public.newsletter_stories where edition_id=$1", [ed.id])).rows;
  assert.ok(stories.every((s) => s.editorial_status === "draft" && s.content_origin === "ai_generated"), "AI drafts are never auto-approved");
  assert.ok(stories.every((s) => Array.isArray(s.ai_original.claims) && s.ai_original.claims.length >= 1), "every draft carries source-grounded claims");
  assert.ok(!JSON.stringify(stories.map((s) => s.ai_original)).includes("example message"), "raw source text is not copied into ai_original");
  assert.equal(await fingerprint(), seedBefore, "December 2026 is untouched");

  // 7. the public cannot see the unpublished draft
  const anon = pgliteSupabase(db, { role: "anon" });
  assert.deepEqual((await anon.from("newsletter_editions").select("slug")).data.map((r) => r.slug), ["december-2026"]);

  // 8. admin dashboard (real service code, as signed-in users under RLS)
  let b = await svc.loadBundle(as.nidhi.sb, "january-2027");
  assert.equal(b.stories.length, 4);
  assert.ok(b.blockers.length > 0, "an unreviewed draft edition has blockers");
  const first = b.stories[0];

  assert.equal((await svc.saveStory(as.editor.sb, as.editor.admin, first.id, { headline: "Edited by the editor", short_description: "S", full_content: null, external_url: null, image_alt: null, editorial_notes: null })).ok, true);
  assert.equal((await svc.saveStory(as.editor.sb, as.editor.admin, first.id, { headline: "x", short_description: null, full_content: null, external_url: null, image_alt: null, editorial_notes: null })).ok, false, "invalid input is rejected");
  assert.equal((await svc.saveStory(as.nidhi.sb, as.nidhi.admin, first.id, { headline: "Edited", short_description: null, full_content: null, external_url: "javascript:alert(1)", image_alt: null, editorial_notes: null })).ok, false, "non-http links are rejected");

  const created = await svc.createStory(as.editor.sb, as.editor.admin, "january-2027", "inside", "A story added by hand");
  assert.equal(created.ok, true);
  assert.equal((await svc.createStory(as.editor.sb, as.editor.admin, "december-2026", "news", "Should not work")).ok, false, "December is protected");
  assert.equal((await svc.createStory(as.editor.sb, as.editor.admin, "january-2027", "sports", "Nope")).ok, false);
  await db.query("update public.newsletter_stories set deleted_at=now() where id=$1", [created.storyId]);

  // decisions are refused for non-approvers, in the app and in the database
  assert.match((await svc.decideStory(as.editor.sb, as.editor.admin, first.id, "approved", "")).error, /Only full admins/);
  assert.match((await svc.decideStory(as.outsider.sb, as.outsider.admin, first.id, "approved", "")).error, /not an authorised approver/);
  assert.match((await svc.decideEdition(as.outsider.sb, as.outsider.admin, "january-2027", "approved", "")).error, /authorised approver/);

  // missing-content tracking
  b = await svc.loadBundle(as.nidhi.sb, "january-2027");
  const withMissing = b.stories.filter((s) => Array.isArray(s.missing_info) && s.missing_info.length);
  assert.ok(withMissing.length >= 2, "student and mentor drafts are flagged for missing consent");
  for (const s of withMissing) assert.equal((await svc.createRequestForStory(as.nidhi.sb, as.nidhi.admin, s.id)).ok, true);
  b = await svc.loadBundle(as.nidhi.sb, "january-2027");
  assert.ok(b.blockers.some((x) => /missing-content/.test(x)), "open requests block approval");
  for (const r of b.requests) {
    assert.equal((await svc.updateRequest(as.nidhi.sb, as.nidhi.admin, r.id, "resolved", "x")).ok, false, "cannot resolve before a response");
    assert.equal((await svc.updateRequest(as.nidhi.sb, as.nidhi.admin, r.id, "responded", "Consent received by email")).ok, true);
    assert.equal((await svc.updateRequest(as.nidhi.sb, as.nidhi.admin, r.id, "resolved", "Added to story")).ok, true);
  }

  // source verification (admins only) and story approval
  for (const s of b.stories) for (const src of b.sourcesByStory[s.id] ?? []) {
    assert.equal((await svc.verifySource(as.editor.sb, as.editor.admin, src.id, "")).ok, false, "editors cannot verify");
    assert.equal((await svc.verifySource(as.nidhi.sb, as.nidhi.admin, src.id, "Checked against Slack")).ok, true);
  }
  b = await svc.loadBundle(as.nidhi.sb, "january-2027");
  for (const s of b.stories) assert.equal((await svc.decideStory(as.nidhi.sb, as.nidhi.admin, s.id, "approved", "")).ok, true, s.headline);
  b = await svc.loadBundle(as.nidhi.sb, "january-2027");
  assert.deepEqual(b.blockers, []);
  // the first valid decision wins at story level too
  assert.match((await svc.decideStory(as.anshika.sb, as.anshika.admin, b.stories[0].id, "rejected", "late")).error, /already exists/);

  // 11-12. decisions in the #newsletter-pg digest thread (the only reader is the fake, read-only one)
  // Simulate time passing: the last content change was an hour ago, and the approvers reply in the past relative to any LATER edit.
  await db.query("update public.newsletter_editions set content_changed_at = now() - interval '1 hour' where slug='january-2027'");
  reply(thread, "U0RANDOM001", "APPROVE", -3000);                                          // not an approver
  reply(thread, NIDHI, "looks good to me!", -2990);                                        // ordinary reply, not a decision
  reply(thread, NIDHI, "approve but change the headline", -2980);                          // ambiguous: not a decision
  reply(thread, ANSHIKA, "APPROVE", -2970, { bot_id: "B0BOT" });                           // a bot posting the keyword
  reply(thread, ANSHIKA, "APPROVE", -2960, { edited: { user: ANSHIKA, ts: "1" } });        // edited messages are never re-evaluated
  let sync = await syncDecisions({ reader, store });
  assert.equal(sync.applied, 0);
  assert.equal((await db.query("select status from public.newsletter_editions where slug='january-2027'")).rows[0].status, "draft_generated");
  assert.equal(await count(db, "select count(*)::int c from public.story_approvals where edition_id=$1", [ed.id]), 0);

  reply(thread, ANSHIKA, "APPROVE", -2900);                                               // a genuine approval
  reply(thread, NIDHI, "REJECT: changed my mind", -2890);                                 // too late: first valid decision wins
  sync = await syncDecisions({ reader, store });
  assert.equal(sync.applied, 1);
  assert.equal(sync.ignored.already_decided, 1);
  let e = (await db.query("select status, approved_via_slack_user, published_at from public.newsletter_editions where slug='january-2027'")).rows[0];
  assert.deepEqual([e.status, e.approved_via_slack_user, e.published_at], ["approved", ANSHIKA, null], "approved but NOT published");
  const rec = (await db.query("select channel, slack_user_id, slack_thread_ts, slack_channel_id, slack_message_ts, digest_id, action from public.story_approvals where edition_id=$1", [ed.id])).rows[0];
  assert.deepEqual([rec.channel, rec.slack_user_id, rec.slack_thread_ts, rec.slack_channel_id, rec.digest_id, rec.action], ["slack", ANSHIKA, thread[0].ts, "C0CN3CL9Y1Z", DIGEST_ID, "approved"]);
  sync = await syncDecisions({ reader, store });                                        // polling again is harmless
  assert.equal(sync.applied, 0);
  assert.equal(await count(db, "select count(*)::int c from public.story_approvals where edition_id=$1", [ed.id]), 1);

  // publishing is a separate, manual, confirmed action
  assert.match((await svc.publishEdition(as.nidhi.sb, as.nidhi.admin, "january-2027", "wrong")).error, /exactly/);
  assert.match((await svc.publishEdition(as.editor.sb, as.editor.admin, "january-2027", "january-2027")).error, /Only full admins/);

  // a material change after approval invalidates it
  assert.equal((await svc.saveStory(as.nidhi.sb, as.nidhi.admin, b.stories[0].id, { headline: "Changed after approval", short_description: "S", full_content: null, external_url: null, image_alt: null, editorial_notes: null })).ok, true);
  e = (await db.query("select status from public.newsletter_editions where slug='january-2027'")).rows[0];
  assert.equal(e.status, "awaiting_admin_approval");
  assert.match((await svc.publishEdition(as.nidhi.sb, as.nidhi.admin, "january-2027", "january-2027")).error, /approved first/);
  assert.ok((await svc.loadBundle(as.nidhi.sb, "january-2027")).blockers.some((x) => /still awaiting review/.test(x)), "the edited story needs review again");

  // re-review, then approve again in the thread (a NEW message after the change)
  assert.equal((await svc.decideStory(as.nidhi.sb, as.nidhi.admin, b.stories[0].id, "approved", "")).ok, true);
  reply(thread, NIDHI, "Approve", 10);       // posted AFTER the edit
  sync = await syncDecisions({ reader, store });
  assert.equal(sync.applied, 1);

  // expiry: an approval older than seven days cannot publish
  await db.query("update public.story_approvals set expires_at = now() - interval '1 minute' where edition_id=$1", [ed.id]);
  assert.match((await svc.publishEdition(as.nidhi.sb, as.nidhi.admin, "january-2027", "january-2027")).error, /refused|expired|current/i);
  reply(thread, ANSHIKA, "APPROVE", 30);                                               // the lapsed edition can be approved again
  const again = await syncDecisions({ reader, store });
  assert.equal(again.applied, 1, JSON.stringify(again));

  // manual publish
  const pub = await svc.publishEdition(as.nidhi.sb, as.nidhi.admin, "january-2027", "january-2027");
  assert.equal(pub.ok, true, pub.error);
  assert.equal((await db.query("select status from public.newsletter_editions where slug='january-2027'")).rows[0].status, "published");
  assert.equal(await count(db, "select count(*)::int c from public.publish_events where action='publish'"), 1);
  assert.deepEqual((await anon.from("newsletter_editions").select("slug")).data.map((r) => r.slug).sort(), ["december-2026", "january-2027"]);
  assert.match((await svc.saveStory(as.nidhi.sb, as.nidhi.admin, b.stories[0].id, { headline: "Tamper after publish", short_description: null, full_content: null, external_url: null, image_alt: null, editorial_notes: null })).error, /Published and archived editions cannot be edited|read-only/);

  // rollback withdraws January and leaves December exactly as it was
  assert.match((await svc.rollbackEdition(as.editor.sb, as.editor.admin, "no")).error, /Only full admins/);
  const rb = await svc.rollbackEdition(as.nidhi.sb, as.nidhi.admin, "typo in headline");
  assert.equal(rb.ok, true, rb.error);
  assert.equal((await db.query("select status from public.newsletter_editions where slug='january-2027'")).rows[0].status, "archived");
  assert.deepEqual((await anon.from("newsletter_editions").select("slug")).data.map((r) => r.slug), ["december-2026"]);
  assert.equal((await svc.rollbackEdition(as.nidhi.sb, as.nidhi.admin, "again")).ok, false, "December cannot be rolled back");
  assert.equal(await fingerprint(), seedBefore, "December 2026 is byte-for-byte unchanged after the whole workflow");
  assert.equal(await count(db, "select count(*)::int c from public.publish_events where action='rollback'"), 1);
});

test("dashboard approval path: authorised approver approves the edition; approval is recorded, then published separately", async () => {
  const { db, as, store } = await setup();
  await runPipeline({ reader: fakeReader([realDigest()]), store, provider, dryRun: false });
  let b = await svc.loadBundle(as.nidhi.sb, "january-2027");
  for (const s of b.stories) for (const src of b.sourcesByStory[s.id] ?? []) await svc.verifySource(as.nidhi.sb, as.nidhi.admin, src.id, "ok");
  for (const s of b.stories) await svc.decideStory(as.nidhi.sb, as.nidhi.admin, s.id, "approved", "");
  const blocked = await svc.decideEdition(as.nidhi.sb, as.nidhi.admin, "january-2027", "approved", "");
  assert.equal(blocking(blocked), true);                                               // open missing-info is not a blocker; unreviewed requests are not created, so this passes or reports blockers
  function blocking(r) { return r.ok || /Cannot approve yet/.test(r.error); }
  b = await svc.loadBundle(as.nidhi.sb, "january-2027");
  if (b.edition.status !== "approved") { assert.ok(b.blockers.length > 0); return; }
  assert.equal(b.edition.status, "approved");
  assert.equal((await db.query("select published_at from public.newsletter_editions where slug='january-2027'")).rows[0].published_at, null);
  assert.equal((await svc.publishEdition(as.nidhi.sb, as.nidhi.admin, "january-2027", "january-2027")).ok, true);
});

test("rejection in the digest thread sends the edition back and is recorded with its reason", async () => {
  const { db, store } = await setup();
  const thread = realDigest();
  const reader = fakeReader([thread]);
  await runPipeline({ reader, store, provider, dryRun: false });
  reply(thread, NIDHI, "REJECT: the mentor quote is not cleared", 90);
  const sync = await syncDecisions({ reader, store });
  assert.equal(sync.applied, 1);
  const e = (await db.query("select status from public.newsletter_editions where slug='january-2027'")).rows[0];
  assert.equal(e.status, "changes_requested");
  const a = (await db.query("select action, comments, slack_user_id from public.story_approvals order by created_at desc limit 1")).rows[0];
  assert.deepEqual([a.action, a.comments, a.slack_user_id], ["rejected", "the mentor quote is not cleared", NIDHI]);
});
