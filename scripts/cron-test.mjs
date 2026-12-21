// Isolated test of GET /api/cron/ingest against a LOCAL production build (NEXT_DIST_DIR=.next-local-test, port 3101).
// All service credentials are overridden with dummies/empties: no Slack, Supabase or Anthropic network call can succeed or is attempted
// (the "enabled" case fails before any network call because SLACK_BOT_TOKEN is empty).
//   NEXT_DIST_DIR=.next-local-test npx next build && node scripts/cron-test.mjs
import { spawn } from "node:child_process";
import assert from "node:assert/strict";

const PORT = 3101, SECRET = "local-cron-test-secret-0123456789abcdef";
const base = `http://127.0.0.1:${PORT}/api/cron/ingest`;
async function withServer(extraEnv, fn) {
  const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(PORT), "-H", "127.0.0.1"], {
    env: { ...process.env, NEXT_DIST_DIR: ".next-local-test", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:1", SUPABASE_SECRET_KEY: "dummy",
      SLACK_BOT_TOKEN: "", ANTHROPIC_API_KEY: "", AI_PROVIDER: "mock", SLACK_INGEST_ENABLED: "", DB_INGEST_ENABLED: "", FEATURE_APPROVALS: "", CRON_SECRET: SECRET, ...extraEnv },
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
await withServer({ SLACK_INGEST_ENABLED: "1" }, async (log) => {
  const r = await get({ authorization: "Bearer " + SECRET });
  check("enabled but Slack token missing -> 500 with generic body (no upstream detail)", r.s === 500 && /run failed/.test(r.t) && !/SLACK_BOT_TOKEN|token/i.test(r.t));
  check("server log carries only an error name, not the message", !/SLACK_BOT_TOKEN is not set/.test(log()));
});
const bad = results.filter(([, ok]) => !ok);
console.log(`\n${results.length - bad.length}/${results.length} cron checks passed (LOCAL build, dummy credentials; not production)`);
process.exit(bad.length ? 1 : 0);
