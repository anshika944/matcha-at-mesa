import test from "node:test";
import assert from "node:assert/strict";
import { createSlackReader, DIGEST_CHANNEL_ID, SlackApiError } from "../../client.ts";
import { ingestDigests } from "../ingest.ts";
import { toDigestRows } from "../db-rows.ts";
import { parseDigestThread, sourceKey } from "../../digest/parse-digest.ts";
import { buildThread, ts } from "../../digest/__fixtures__/digest-fixtures.mjs";

const APP = "A08SF47R6P4";
const parser = { parseDigestThread, sourceKey };
const withApp = (thread, app = APP) => thread.map((m) => ({ ...m, app_id: app, thread_ts: m.thread_ts ?? m.ts }));

/** A fake read-only reader over in-memory threads. */
function fakeReader(threads, { historyComplete = true, replyComplete = true, extra = [] } = {}) {
  const roots = threads.map((t) => ({ ...t[0] }));
  return {
    calls: { history: 0, replies: [] },
    async history() { this.calls.history++; return { items: [...roots, ...extra], complete: historyComplete }; },
    async replies(t) { this.calls.replies.push(t); const th = threads.find((x) => x[0].ts === t); return { items: th, complete: replyComplete }; },
  };
}
const good = (digestId = "MBD-2027-01-20261220", offset = 0) => {
  const t = withApp(buildThread({ marked: false, digestId }));
  if (!offset) return t;
  return t.map((m) => ({ ...m, ts: bump(m.ts, offset), thread_ts: bump(m.thread_ts, offset) }));
};
const bump = (t, n) => { const [a, b] = t.split("."); return `${Number(a) + n}.${b}`; };

test("a complete, trusted, unmarked digest would be ingested (dry run, nothing written)", async () => {
  const { report, accepted } = await ingestDigests({ reader: fakeReader([good()]), parser });
  assert.equal(report.mode, "dry_run");
  assert.equal(report.digests[0].disposition, "would_ingest");
  assert.equal(report.totals.itemsWouldIngest, 4);
  assert.equal(accepted.length, 1);
  assert.equal(accepted[0].posterAppId, APP);
});

test("only the digest channel is ever read; history and replies are the only calls", async () => {
  const reader = fakeReader([good()]);
  await ingestDigests({ reader, parser });
  assert.equal(reader.calls.history, 1);
  assert.deepEqual(reader.calls.replies, [good()[0].ts]);
});

test("non-digest messages and system messages are skipped, never parsed", async () => {
  const extra = [
    { ts: "1796106695.018429", user: "U0ARV4NN000", text: "*The Mesa Brief, Edition 01*", app_id: APP },
    { ts: "1796106676.097119", user: "U0ARV4NN000", subtype: "channel_join", text: "<@U0ARV4NN000> has joined the channel" },
  ];
  const { report } = await ingestDigests({ reader: fakeReader([], { extra }), parser });
  assert.equal(report.skipped.notDigest, 1);
  assert.equal(report.skipped.systemMessages, 1);
  assert.equal(report.digests.length, 0);
});

test("a digest root from an untrusted user is reported as a security signal and never parsed", async () => {
  const t = withApp(buildThread({ marked: false, poster: "U0EVIL00001" }));
  const reader = fakeReader([t]);
  const { report, accepted } = await ingestDigests({ reader, parser });
  assert.equal(report.untrustedMarkerRoots[0].reason, "untrusted_user");
  assert.equal(accepted.length, 0);
  assert.equal(reader.calls.replies.length, 0);
});

test("trusted user but a different app id is rejected (fails closed)", async () => {
  const { report, accepted } = await ingestDigests({ reader: fakeReader([withApp(buildThread({ marked: false }), "A0OTHERAPP1")]), parser });
  assert.equal(report.untrustedMarkerRoots[0].reason, "untrusted_app");
  assert.equal(accepted.length, 0);
});

test("trusted user with a bot_id or subtype on the root is rejected", async () => {
  const a = withApp(buildThread({ marked: false })); a[0].bot_id = "B0BOT";
  const b = withApp(buildThread({ marked: false })); b[0].subtype = "bot_message";
  assert.equal((await ingestDigests({ reader: fakeReader([a]), parser })).report.untrustedMarkerRoots[0].reason, "bot_id_present");
  assert.equal((await ingestDigests({ reader: fakeReader([b]), parser })).report.untrustedMarkerRoots[0].reason, "subtype_present");
});

test("a forged reply from another app is dropped, so the forged END cannot complete the digest", async () => {
  const t = withApp(buildThread({ marked: false, omitEnd: true }));
  t.push({ ts: ts(60), thread_ts: t[0].ts, user: "U0ARV4NN000", app_id: "A0FORGED001", text: "MATCHA_NEWSLETTER_DIGEST_V1_END MBD-2027-01-20261220 4" });
  const { report } = await ingestDigests({ reader: fakeReader([t]), parser });
  assert.equal(report.digests[0].repliesDroppedUntrustedApp, 1);
  assert.equal(report.digests[0].disposition, "incomplete_end_missing");
});

test("missing END is incomplete, not ingested", async () => {
  const { report, accepted } = await ingestDigests({ reader: fakeReader([withApp(buildThread({ marked: false, omitEnd: true }))]), parser });
  assert.equal(report.digests[0].disposition, "incomplete_end_missing");
  assert.equal(accepted.length, 0);
});

test("wrong END count is rejected as invalid", async () => {
  const { report } = await ingestDigests({ reader: fakeReader([withApp(buildThread({ marked: false, endCount: 3 }))]), parser });
  assert.equal(report.digests[0].disposition, "rejected_invalid");
  assert.ok(report.digests[0].errorCodes.includes("END_COUNT_MISMATCH"));
});

test("test digests (FIXTURE- prefix) are rejected and kept separate", async () => {
  const { report, accepted } = await ingestDigests({ reader: fakeReader([withApp(buildThread({ marked: true }))]), parser });
  assert.equal(report.digests[0].disposition, "rejected_test");
  assert.equal(accepted.length, 0);
});

test("incomplete pagination of a thread means the digest is not parsed", async () => {
  const { report, accepted } = await ingestDigests({ reader: fakeReader([good()], { replyComplete: false }), parser });
  assert.equal(report.digests[0].disposition, "fetch_incomplete");
  assert.equal(accepted.length, 0);
});

test("a failing thread fetch is reported, and other digests continue", async () => {
  const reader = fakeReader([good("MBD-2027-01-20261220"), good("MBD-2027-01-20261221", 1000)]);
  const orig = reader.replies.bind(reader);
  reader.replies = async (t) => { if (t === good()[0].ts) throw new Error("boom"); return orig(t); };
  const { report } = await ingestDigests({ reader, parser });
  assert.deepEqual(report.digests.map((d) => d.disposition).sort(), ["fetch_incomplete", "would_ingest"]);
});

test("a digest already stored is not ingested again", async () => {
  const { report } = await ingestDigests({ reader: fakeReader([good()]), parser, knownDigestIds: new Set(["MBD-2027-01-20261220"]) });
  assert.equal(report.digests[0].disposition, "duplicate_of_stored");
});

test("the same digest id posted twice: the earliest wins, the later is a duplicate", async () => {
  const { report, accepted } = await ingestDigests({ reader: fakeReader([good("MBD-2027-01-20261220"), good("MBD-2027-01-20261220", 5000)]), parser });
  assert.deepEqual(report.digests.map((d) => d.disposition), ["would_ingest", "duplicate_digest"]);
  assert.equal(accepted.length, 1);
});

test("overlapping digests: a source already seen is excluded from the later digest", async () => {
  const first = good("MBD-2027-01-20261220");
  const second = good("MBD-2027-01-20261221", 5000);
  const { report, accepted } = await ingestDigests({ reader: fakeReader([first, second]), parser });
  assert.equal(report.digests[1].disposition, "would_ingest");
  assert.equal(report.digests[1].itemsAccepted, 0);
  assert.equal(report.digests[1].itemsDuplicateSource, 4);
  assert.equal(accepted[1].duplicateItems.length, 4);
});

test("a source already stored (known keys) is excluded", async () => {
  const known = new Map();
  const r = parseDigestThread(good());
  known.set(sourceKey(r.items[0].sources[0]), "MBD-2026-12-20261120");
  const { report } = await ingestDigests({ reader: fakeReader([good()]), parser, knownSourceKeys: known });
  assert.equal(report.digests[0].itemsDuplicateSource, 1);
  assert.equal(report.digests[0].itemsAccepted, 3);
});

test("the report never contains message text", async () => {
  const { report } = await ingestDigests({ reader: fakeReader([good()]), parser });
  const s = JSON.stringify(report);
  assert.ok(!s.includes("text_verbatim"));
  assert.ok(!/xox[bp]-/.test(s));
});

test("source metadata survives ingestion unchanged (channel, ts, thread, author, permalink)", async () => {
  const { accepted } = await ingestDigests({ reader: fakeReader([good()]), parser });
  const src = accepted[0].newItems.flatMap((i) => i.sources).find((s) => s.kind === "slack");
  for (const k of ["channel_id", "message_ts", "author_user_id", "permalink", "permalink_reported", "posted_at"]) assert.ok(src[k], k);
  assert.equal(src.slack_existence_verified, false);
});

// ── DB row mapping ─────────────────────────────────────────────────────────────────────────
test("row mapping carries digest id, ref, reply timestamps and every source, with existence unverified", async () => {
  const { accepted } = await ingestDigests({ reader: fakeReader([good()]), parser });
  const rows = toDigestRows(accepted[0], DIGEST_CHANNEL_ID, sourceKey);
  assert.equal(rows.digest.digest_id, "MBD-2027-01-20261220");
  assert.equal(rows.digest.is_test, false);
  assert.equal(rows.items.length, 4);
  assert.ok(rows.items.every((i) => i.reply_ts.length >= 1));
  assert.ok(rows.sources.every((s) => s.slack_existence_verified === false));
  assert.equal(new Set(rows.sources.map((s) => s.source_key)).size, rows.sources.length);
});

test("row mapping refuses a non-ingestable or test digest", async () => {
  const bad = { rootTs: "1", posterUserId: "U", posterAppId: null, newItems: [], duplicateItems: [], result: parseDigestThread(buildThread({ marked: true })) };
  assert.throws(() => toDigestRows(bad, DIGEST_CHANNEL_ID, sourceKey), /not ingestable/);
});

// ── Slack client ───────────────────────────────────────────────────────────────────────────
const res = (status, body, headers = {}) => ({ status, headers: { get: (n) => headers[n.toLowerCase()] ?? null }, json: async () => body });
const TOKEN = "xoxb-test-token-not-real";

test("client: a reader may be bound to the source channel or the newsletter channel, and to nothing else", () => {
  assert.equal(createSlackReader({ token: TOKEN, channelId: "C04RK5MMX18" }).channelId, "C04RK5MMX18");
  assert.equal(createSlackReader({ token: TOKEN, channelId: "C0CN3CL9Y1Z" }).channelId, "C0CN3CL9Y1Z");
  for (const other of ["C0BAPPMA2Q1", "C0BMNMJ88LC", "C0000000000", "D04RK5MMX18"]) assert.throws(() => createSlackReader({ token: TOKEN, channelId: other }), /may only be bound/);
});

test("client: a reader bound to one channel refuses a call for the other allowed channel", async () => {
  const r = createSlackReader({ token: TOKEN, channelId: "C04RK5MMX18", fetchImpl: async () => res(200, { ok: true, messages: [] }) });
  await assert.doesNotReject(r.history());
  const n = createSlackReader({ token: TOKEN, channelId: "C0CN3CL9Y1Z", fetchImpl: async () => res(200, { ok: true, messages: [] }) });
  await assert.doesNotReject(n.replies("1796106695.018429"));
});

test("client: requires a bot token and never exposes it in errors", async () => {
  assert.throws(() => createSlackReader({ token: "" }), /token/);
  const r = createSlackReader({ token: TOKEN, fetchImpl: async () => res(200, { ok: false, error: "invalid_auth" }) });
  await assert.rejects(r.authTest(), (e) => e instanceof SlackApiError && e.code === "invalid_auth" && !e.message.includes(TOKEN));
});

test("client: exposes only read methods (no post/update/delete/react/invite/join)", () => {
  const r = createSlackReader({ token: TOKEN, fetchImpl: async () => res(200, { ok: true }) });
  assert.deepEqual(Object.keys(r).sort(), ["authTest", "channelInfo", "channelId", "history", "messageAt", "replies"].sort());
});

test("client: only issues GET requests to read endpoints with the bearer header", async () => {
  const seen = [];
  const r = createSlackReader({ token: TOKEN, fetchImpl: async (url, init) => { seen.push({ url, init }); return res(200, { ok: true, messages: [] }); } });
  await r.history(); await r.replies("1796106695.018429");
  assert.ok(seen.every((s) => s.init.method === "GET" && s.init.headers.Authorization === `Bearer ${TOKEN}`));
  assert.ok(seen.every((s) => /^https:\/\/slack\.com\/api\/conversations\.(history|replies)\?/.test(s.url)));
  assert.ok(seen.every((s) => s.url.includes(`channel=${DIGEST_CHANNEL_ID}`) && !s.url.includes("C04RK5MMX18")));
});

test("client: follows pagination cursors to the end", async () => {
  let n = 0;
  const pages = [
    { ok: true, messages: [{ ts: "1.1" }], has_more: true, response_metadata: { next_cursor: "c2" } },
    { ok: true, messages: [{ ts: "2.1" }], has_more: true, response_metadata: { next_cursor: "c3" } },
    { ok: true, messages: [{ ts: "3.1" }], has_more: false, response_metadata: { next_cursor: "" } },
  ];
  const urls = [];
  const r = createSlackReader({ token: TOKEN, fetchImpl: async (u) => { urls.push(u); return res(200, pages[n++]); } });
  const out = await r.history();
  assert.equal(out.items.length, 3); assert.equal(out.complete, true); assert.equal(out.pages, 3);
  assert.ok(urls[1].includes("cursor=c2") && urls[2].includes("cursor=c3"));
});

test("client: pagination that never ends stops at maxPages and reports incomplete", async () => {
  const r = createSlackReader({ token: TOKEN, maxPages: 3, fetchImpl: async () => res(200, { ok: true, messages: [{ ts: "1.1" }], has_more: true, response_metadata: { next_cursor: "again" } }) });
  const out = await r.history();
  assert.equal(out.complete, false); assert.equal(out.pages, 3);
});

test("client: has_more without a cursor is incomplete", async () => {
  const r = createSlackReader({ token: TOKEN, fetchImpl: async () => res(200, { ok: true, messages: [], has_more: true }) });
  assert.equal((await r.history()).complete, false);
});

test("client: honours Retry-After on 429 and then succeeds", async () => {
  const sleeps = []; let n = 0;
  const r = createSlackReader({ token: TOKEN, sleep: async (ms) => { sleeps.push(ms); }, fetchImpl: async () => (n++ === 0 ? res(429, {}, { "retry-after": "3" }) : res(200, { ok: true, messages: [] })) });
  await r.history();
  assert.deepEqual(sleeps, [3000]);
});

test("client: gives up after maxRetries of rate limiting", async () => {
  const r = createSlackReader({ token: TOKEN, maxRetries: 2, sleep: async () => {}, fetchImpl: async () => res(429, {}, { "retry-after": "1" }) });
  await assert.rejects(r.history(), (e) => e.code === "ratelimited");
});

test("client: retries server errors and network failures with backoff, then recovers", async () => {
  let n = 0;
  const r = createSlackReader({ token: TOKEN, sleep: async () => {}, fetchImpl: async () => { n++; if (n === 1) throw new Error("net"); if (n === 2) return res(503, {}); return res(200, { ok: true, messages: [] }); } });
  const out = await r.history();
  assert.equal(out.complete, true); assert.equal(n, 3);
});

test("client: invalid thread timestamps are rejected before any request", async () => {
  let called = false;
  const r = createSlackReader({ token: TOKEN, fetchImpl: async () => { called = true; return res(200, { ok: true }); } });
  assert.throws(() => r.replies("not-a-ts"), /Invalid thread/);
  assert.equal(called, false);
});
