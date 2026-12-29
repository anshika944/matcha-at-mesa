// Isolated test of GET /api/cron/ingest against a LOCAL production build (NEXT_DIST_DIR=.next-local-test, port 3101).
// All service credentials are overridden with dummies/empties: no Slack, Supabase or Anthropic network call can succeed or is attempted
// (the "enabled" case fails before any network call because SLACK_READER_TOKEN is empty).
//   NEXT_DIST_DIR=.next-local-test npx next build && node scripts/cron-test.mjs
import { buildThread } from "../src/lib/slack/digest/__fixtures__/digest-fixtures.mjs";
import { createHmac } from "node:crypto";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";

const PORT = 3101, SECRET = "local-cron-test-secret-0123456789abcdef";
const base = `http://127.0.0.1:${PORT}/api/cron/ingest`;
async function withServer(extraEnv, fn) {
  const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(PORT), "-H", "127.0.0.1"], {
    env: { ...process.env, NEXT_DIST_DIR: ".next-local-test", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:1", SUPABASE_SECRET_KEY: "dummy",
      SLACK_READER_TOKEN: "", SLACK_NOTIFIER_TOKEN: "", SLACK_BOT_TOKEN: "", ANTHROPIC_API_KEY: "", AI_PROVIDER: "mock", SLACK_INGEST_ENABLED: "", DB_INGEST_ENABLED: "", FEATURE_APPROVALS: "", CRON_SECRET: SECRET, ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = ""; child.stdout.on("data", (d) => (log += d)); child.stderr.on("data", (d) => (log += d));
  try {
    for (let i = 0; i < 60; i++) { if (/Ready/.test(log)) break; await new Promise((r) => setTimeout(r, 500)); }
    assert.match(log, /Ready/, "server did not start:\n" + log);
    await fn(() => log);
  } finally { child.kill(); }
}
const get = (headers = {}) => fetch(base, { headers }).then(async (r) => ({ s: r.status, t: await r.text() }));
const results = [];
const check = (name, ok) => { results.push([name, ok]); console.log((ok ? "PASS " : "FAIL ") + name); };

await withServer({}, async () => {
  let r = await get(); check("no Authorization header -> 401", r.s === 401);
  r = await get({ authorization: "Bearer wrong-secret-wrong-secret-wrong" }); check("wrong secret -> 401", r.s === 401);
  r = await get({ authorization: SECRET }); check("secret without 'Bearer ' -> 401", r.s === 401);
  r = await get({ authorization: "Bearer " + SECRET }); check("correct secret but SLACK_INGEST_ENABLED off -> 503 and does nothing", r.s === 503 && /disabled/.test(r.t));
});
await withServer({ CRON_SECRET: "" }, async () => {
  const r = await get({ authorization: "Bearer " }); check("no CRON_SECRET configured -> 401 (fails closed)", r.s === 401);
});
await withServer({ SLACK_INGEST_ENABLED: "1", SOURCE_COLLECT_ENABLED: "1" }, async (log) => {
  const r = await get({ authorization: "Bearer " + SECRET });
  check("enabled but Slack token missing -> 500 with generic body (no upstream detail)", r.s === 500 && /run failed/.test(r.t) && !/SLACK_BOT_TOKEN|token/i.test(r.t));
  check("server log carries only an error name, not the message", !/SLACK_BOT_TOKEN is not set/.test(log()));
});
await withServer({ SLACK_INGEST_ENABLED: "1" }, async () => {
  const r = await get({ authorization: "Bearer " + SECRET });
  check("source collection is off by default: the cron run reads no Slack channel and succeeds", r.s === 200 && /"ingest":"skipped"/.test(r.t));
});

// Routine hand-off route (POST /api/intake/digest)
const intakeUrl = base.replace("/cron/ingest", "/intake/digest");
const ISECRET = "i".repeat(40);
const post = (headers, body) => fetch(intakeUrl, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }).then(async (r) => ({ s: r.status, t: await r.text() }));
const msgs = buildThread({ marked: false }).map((m) => m.text.replaceAll("2027-01", "2091-03").replaceAll("20261220", "20910220").replace(/"number":2\b/, '"number":772'));
await withServer({ INTAKE_SECRET: ISECRET }, async () => {
  const r = await post({ authorization: "Bearer " + ISECRET }, { messages: msgs });
  check("intake disabled (INTAKE_ENABLED off) -> 503", r.s === 503 && /disabled/.test(r.t));
});
await withServer({ INTAKE_ENABLED: "1", INTAKE_SECRET: ISECRET }, async () => {
  let r = await post({}, { messages: msgs }); check("intake without Authorization -> 401", r.s === 401);
  r = await post({ authorization: "Bearer " + SECRET }, { messages: msgs }); check("intake with the CRON secret -> 401", r.s === 401);
  r = await post({ authorization: "Bearer " + ISECRET + "x" }, { messages: msgs }); check("intake with a wrong secret -> 401", r.s === 401);
  r = await fetch(intakeUrl, { headers: { authorization: "Bearer " + ISECRET } }).then((x) => ({ s: x.status })); check("intake GET -> 405", r.s === 405);
  const auth = { authorization: "Bearer " + ISECRET };
  r = await post(auth, "{not json"); check("intake bad JSON -> 400", r.s === 400);
  r = await post(auth, { messages: ["only one"] }); check("intake too few messages -> 400", r.s === 400);
  r = await post(auth, { messages: ["hello secret-looking text", "world"] }); check("intake unparseable digest -> 422 and the text is never echoed", r.s === 422 && !/secret-looking/.test(r.t));
  r = await post(auth, { messages: msgs }); check("intake valid digest with the database OFF -> 200 dry run, nothing stored", r.s === 200 && /"dryRun":true/.test(r.t) && /would_ingest/.test(r.t));
  r = await post(auth, { messages: msgs, posterUserId: "U0EVIL" }); check("intake extra body fields are ignored", r.s === 200);
});

// Slack Approve button route (POST /api/slack/interactions)
const slackUrl = base.replace("/cron/ingest", "/slack/interactions");
const SSECRET = "slack-signing-secret-for-local-test-0123";
const sign = (body, ts) => "v0=" + createHmac("sha256", SSECRET).update("v0:" + ts + ":" + body).digest("hex");
const slackPost = (body, { ts = String(Math.floor(Date.now() / 1000)), sig } = {}) => fetch(slackUrl, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-slack-request-timestamp": ts, "x-slack-signature": sig ?? sign(body, ts) }, body }).then(async (r) => ({ s: r.status, t: await r.text() }));
const click = "payload=" + encodeURIComponent(JSON.stringify({ type: "block_actions", trigger_id: "t.1", user: { id: "U0C3CJ4NT52" }, channel: { id: "C0CN3CL9Y1Z" }, container: { message_ts: "1900000000.000100" }, actions: [{ type: "button", action_id: "approve_edition", value: "v1:11111111-2222-4333-8444-555555555555" }] }));
await withServer({ SLACK_SIGNING_SECRET: SSECRET }, async () => {
  const r = await slackPost(click); check("slack interactions disabled (SLACK_INTERACTIONS_ENABLED off) -> 404 even when correctly signed", r.s === 404);
});
await withServer({ SLACK_INTERACTIONS_ENABLED: "1", SLACK_SIGNING_SECRET: SSECRET }, async () => {
  let r = await fetch(slackUrl, { method: "POST", body: click }).then((x) => ({ s: x.status })); check("slack click with no signature headers -> 401", r.s === 401);
  r = await slackPost(click, { sig: "v0=" + "0".repeat(64) }); check("slack click with a wrong signature -> 401", r.s === 401);
  r = await slackPost(click, { ts: String(Math.floor(Date.now() / 1000) - 3600) }); check("slack click correctly signed but an hour old (replay) -> 401", r.s === 401);
  r = await slackPost(click + "x"); check("slack click with a valid signature passes the signature check (an unreadable payload is then ignored, not a 401)", r.s !== 401);
  r = await slackPost("payload=" + encodeURIComponent(JSON.stringify({ type: "view_submission" }))); check("slack signed request that is not our button -> 200 and nothing done", r.s === 200 && r.t === "");
  r = await fetch(slackUrl, { headers: {} }).then((x) => ({ s: x.status })); check("slack route GET -> 405", r.s === 405);
});
await withServer({ SLACK_INTERACTIONS_ENABLED: "1" }, async () => {
  const r = await slackPost(click); check("slack interactions enabled but no signing secret configured -> 401 (fails closed)", r.s === 401);
});
const bad = results.filter(([, ok]) => !ok);
console.log(`\n${results.length - bad.length}/${results.length} cron checks passed (LOCAL build, dummy credentials; not production)`);
process.exit(bad.length ? 1 : 0);
