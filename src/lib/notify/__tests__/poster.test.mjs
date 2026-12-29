import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createSlackPoster } from "../../slack/poster.ts";
import { runNotifier } from "../notifier.ts";
import { fakeSlackPost } from "./fake-slack.mjs";

const TOKEN = "xoxb-fake-not-a-real-token", TS = "1800000000.000100", CH = "C0CN3CL9Y1Z", SRC = "C04RK5MMX18";
const ok = { channel: CH, threadTs: TS, text: "[SAMPLE - test data, please ignore] details missing" };

test("posts exactly one chat.postMessage, as a thread reply in #newsletter-pg, with no unfurls or broadcast", async () => {
  const f = fakeSlackPost(); const p = createSlackPoster({ token: TOKEN, fetchImpl: f.fetchImpl });
  const r = await p.postThreadReply(ok);
  assert.equal(r.ok, true);
  assert.equal(f.calls.length, 1);
  const c = f.calls[0];
  assert.equal(c.url, "https://slack.com/api/chat.postMessage"); assert.equal(c.method, "POST"); assert.ok(c.hasAuth);
  assert.deepEqual({ ...c.body, text: "x" }, { channel: CH, thread_ts: TS, text: "x", unfurl_links: false, unfurl_media: false, link_names: false, reply_broadcast: false });
});

test("the source channel (#general_mesa_squad) is refused BEFORE any network call, as is any other channel", async () => {
  const f = fakeSlackPost(); const p = createSlackPoster({ token: TOKEN, fetchImpl: f.fetchImpl });
  await assert.rejects(p.postThreadReply({ ...ok, channel: SRC }), /read-only/);
  await assert.rejects(p.postThreadReply({ ...ok, channel: "C0OTHER0001" }), /only #newsletter-pg/);
  assert.equal(f.calls.length, 0);
});

test("a top-level post (no thread), a bad thread, a broadcast, an unknown mention and private data are all refused before any call", async () => {
  const f = fakeSlackPost(); const p = createSlackPoster({ token: TOKEN, fetchImpl: f.fetchImpl });
  for (const bad of [{ threadTs: "" }, { threadTs: "abc" }, { text: "<!channel> hi" }, { text: "@everyone hi" }, { text: "<@U0RANDOM999> hi" }, { text: "mail me at a@b.com" }, { text: "see C04RK5MMX18" }])
    await assert.rejects(p.postThreadReply({ ...ok, ...bad }));
  assert.equal(f.calls.length, 0);
});

test("a token that is not a bot token is rejected at construction", () => {
  assert.throws(() => createSlackPoster({ token: "" })); assert.throws(() => createSlackPoster({ token: "hello" }));
});

test("results: 429 is retryable with Retry-After; a network error or 5xx is AMBIGUOUS and not retryable; Slack errors are normalised", async () => {
  const f = fakeSlackPost({ failWith: [{ status: 429, retryAfter: 7 }, "throw", { status: 502, json: { ok: false } }, { error: "channel_not_found" }, { error: "Some Free Text <script>" }] });
  const p = createSlackPoster({ token: TOKEN, fetchImpl: f.fetchImpl });
  assert.deepEqual(await p.postThreadReply(ok), { ok: false, code: "ratelimited", retryable: true, retryAfterSeconds: 7 });
  assert.deepEqual(await p.postThreadReply(ok), { ok: false, code: "network_error", retryable: false, ambiguous: true });
  assert.deepEqual(await p.postThreadReply(ok), { ok: false, code: "server_error", retryable: false, ambiguous: true });
  assert.deepEqual(await p.postThreadReply(ok), { ok: false, code: "channel_not_found", retryable: false });
  assert.deepEqual(await p.postThreadReply(ok), { ok: false, code: "unknown_error", retryable: false }, "free text from Slack is never echoed");
});

test("the poster source contains no other Slack write or read method and no reference to the source channel's id", () => {
  const src = fs.readFileSync(new URL("../../slack/poster.ts", import.meta.url), "utf8");
  const methods = [...src.matchAll(/slack\.com\/api\/([a-zA-Z.]+)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(methods)], ["chat.postMessage"]);
  assert.doesNotMatch(src, /C04RK5MMX18/);
});

test("only the gated notifier entry point (pipeline/run.ts) constructs a poster or reads the notifier token", () => {
  const roots = ["../../pipeline", "../../../app", "../../../../scripts"];
  const hits = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = new URL(`${e.name}${e.isDirectory() ? "/" : ""}`, d); if (e.isDirectory()) { if (e.name !== "__tests__" && e.name !== "node_modules") walk(p); } else if (/\.(ts|tsx|mjs)$/.test(e.name) && /createSlackPoster|notifierToken\(|chat\.postMessage/.test(fs.readFileSync(p, "utf8"))) hits.push(e.name); } };
  for (const r of roots) walk(new URL(r + "/", import.meta.url));
  assert.deepEqual(hits, ["run.ts"]);
  const run = fs.readFileSync(new URL("../../pipeline/run.ts", import.meta.url), "utf8");
  // the poster is built in exactly one function, which first requires the send flag and the database flag
  assert.equal((run.match(/createSlackPoster\(/g) ?? []).length, 1);
  assert.match(run, /export async function runNotification[\s\S]*?flags\.notifySend\(\)[\s\S]*?assertSeparateCredentials\(\)[\s\S]*?createSlackPoster\(/);
});

// ---- notifier orchestration (fake store, fake Slack) ----
const row = (o = {}) => ({ id: "r1", kind: "missing_info_request", digest_id: "MBD-2099-01-20990101", channel_id: CH, thread_ts: TS, body: ok.text, attempts: 1, ...o });
function memStore(rows) {
  const log = [];
  return { log, async peekQueued() { return rows; }, async claim() { log.push("claim"); return rows; },
    async markSent(id, ts) { log.push(["sent", id, ts]); }, async markFailed(id, code, retry, ra) { log.push(["failed", id, code, retry, ra]); } };
}
test("dry run reports what would be sent, claims nothing and posts nothing", async () => {
  const st = memStore([row()]);
  const rep = await runNotifier({ store: st, poster: null, dryRun: true });
  assert.deepEqual(rep, { dryRun: true, wouldSend: 1, claimed: 0, sent: 0, retried: 0, failed: 0 });
  assert.deepEqual(st.log, []);
});
test("a successful send is recorded once; a 429 is re-queued with the wait; an ambiguous result is never retried", async () => {
  const f = fakeSlackPost({ failWith: [undefined, { status: 429, retryAfter: 9 }, "throw"] });
  const st = memStore([row({ id: "a" }), row({ id: "b" }), row({ id: "c" })]);
  const rep = await runNotifier({ store: st, poster: createSlackPoster({ token: TOKEN, fetchImpl: f.fetchImpl }), dryRun: false, sleep: async () => {} });
  assert.deepEqual(rep, { dryRun: false, claimed: 3, sent: 1, retried: 1, failed: 1 });
  assert.deepEqual(st.log, ["claim", ["sent", "a", "1800000001.000100"], ["failed", "b", "ratelimited", true, 9], ["failed", "c", "network_error", false, undefined]]);
});
test("a row addressed to the source channel, or with a bad body, is failed without a network call", async () => {
  const f = fakeSlackPost();
  const st = memStore([row({ id: "x", channel_id: SRC }), row({ id: "y", body: "<!channel> hi" })]);
  const rep = await runNotifier({ store: st, poster: createSlackPoster({ token: TOKEN, fetchImpl: f.fetchImpl }), dryRun: false, sleep: async () => {} });
  assert.equal(rep.failed, 2); assert.equal(f.calls.length, 0);
  assert.deepEqual(st.log.slice(1), [["failed", "x", "wrong_channel", false, undefined], ["failed", "y", "outbound_scan", false, undefined]]);
});
