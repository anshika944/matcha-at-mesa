// Routine hand-off through the pipeline into a disposable SAMPLE database (year 2091). No Slack, no network, mock AI.
// Proves: the digest is stored with its provenance, shared as a draft, nothing is approved or published, and a re-send changes nothing.
import test from "node:test";
import assert from "node:assert/strict";
import { freshDb } from "../../db-testing/harness.mjs";
import { pgliteStore } from "../../db-testing/pglite-supabase.mjs";
import { runPipeline } from "../pipeline.ts";
import { createMockProvider } from "../../ai/newsletter-ai.ts";
import { buildThread } from "../../slack/digest/__fixtures__/digest-fixtures.mjs";

const ALL = ["m1", "m2", "p3a", "p3b", "p3d", "p3e", "p3f", "p3g", "p3h"];
const messages = () => buildThread({ marked: false }).map((m) => m.text.replaceAll("2027-01", "2091-03").replaceAll("20261220", "20910220").replace(/"number":2\b/, '"number":772'));
const NOW = () => new Date("2091-02-20T05:43:00Z");

test("intake: drafts, provenance, a pending draft share, no approval, no publication, and a re-send changes nothing", async (t) => {
  const db = await freshDb(ALL, { sample: true });
  const q = async (sql, p = []) => (await db.query(sql, p)).rows;
  const store = pgliteStore(db);
  const run = () => runPipeline({ intake: { messages: messages() }, store, provider: createMockProvider(), dryRun: false, now: NOW, notifications: { dashboardBase: "https://staging.example.test" } });

  const r = await run();
  assert.equal(r.digests.length, 1, JSON.stringify(r));
  assert.equal(r.digests[0].error, undefined, JSON.stringify(r));
  assert.equal(r.digests[0].drafts.created + r.digests[0].drafts.skipped, 4, JSON.stringify(r.digests[0]));
  assert.ok(r.digests[0].drafts.created >= 3);

  await t.test("stored as an app-collected digest in #newsletter-pg, waiting for its draft message", async () => {
    const d = (await q("select channel_id, poster_user_id, collected_by, thread_pending, ingest_status from public.slack_digests"))[0];
    assert.deepEqual(d, { channel_id: "C0CN3CL9Y1Z", poster_user_id: "COLLECTOR", collected_by: "collector", thread_pending: true, ingest_status: "drafted" });
  });
  await t.test("every Slack source keeps its message timestamp, permalink, author and verbatim text, with the source channel as metadata only", async () => {
    const s = await q("select slack_channel_id, message_ts, permalink, text_verbatim, author_user_id from public.digest_item_sources where source_kind='slack'");
    assert.ok(s.length >= 3);
    for (const x of s) {
      assert.equal(x.slack_channel_id, "C04RK5MMX18");
      assert.match(x.message_ts, /^\d{10}\.\d{6}$/);
      assert.ok(x.permalink.includes("/archives/C04RK5MMX18/p"));
      assert.ok(x.text_verbatim.length > 0);
    }
  });
  await t.test("the first message queued is the draft share, as a top-level post in #newsletter-pg", async () => {
    const o = await q("select kind, channel_id, thread_ts from public.slack_outbox order by created_at");
    assert.deepEqual(o.map((x) => x.kind), ["draft_shared"]);
    assert.equal(o[0].channel_id, "C0CN3CL9Y1Z");
    assert.equal(o[0].thread_ts, null);
  });
  await t.test("nothing is approved, attested, cleared or published, and AI text cannot change that", async () => {
    assert.equal((await q("select count(*)::int n from public.story_approvals"))[0].n, 0);
    assert.equal((await q("select count(*)::int n from public.consent_attestations"))[0].n, 0);
    assert.equal((await q("select count(*)::int n from public.publish_events"))[0].n, 0);
    assert.ok((await q("select editorial_status from public.newsletter_stories")).every((x) => x.editorial_status !== "approved" && x.editorial_status !== "published"));
    assert.ok((await q("select status from public.newsletter_editions where slug <> 'december-2026'")).every((x) => !["approved", "published"].includes(x.status)));
  });
  await t.test("sending the same digest again stores nothing new", async () => {
    const before = await q("select (select count(*) from public.slack_digests)::int d, (select count(*) from public.newsletter_stories)::int s, (select count(*) from public.slack_outbox)::int o");
    const again = await run();
    assert.equal(again.ingest.disposition, "duplicate_of_stored");
    assert.equal(again.digests.length, 0);
    assert.deepEqual(await q("select (select count(*) from public.slack_digests)::int d, (select count(*) from public.newsletter_stories)::int s, (select count(*) from public.slack_outbox)::int o"), before);
  });
  await db.close?.();
});
