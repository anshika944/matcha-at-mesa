// TEST-ONLY. The ONE way a test may build a production-equivalent database, which is what any publish-path test needs because the database
// refuses to publish a sample edition (sample years 2090+ exist only in non-production databases).
//
// Safeguards, each enforced in code and tested in isolation.test.mjs:
//   1. The database is an in-memory PGlite instance (no data directory, no socket, no connection string). It cannot reach any Supabase project.
//   2. Before it is created, assertIsolatedEnvironment() fails if the process holds a non-local Supabase URL or key, a real Slack token,
//      an Anthropic key, a deployment or database URL, or any URL for a Slack, Anthropic, Vercel or Supabase cloud endpoint.
//   3. While it exists, every outbound network call (fetch, sockets, http, https) is blocked and counted. A publish test that tries one fails at
//      the call and again when the database is closed.
//   4. The database runs with environment = 'production' (checked), so the real production rules apply: real years only, sample years refused.
//   5. Only synthetic data: assertSyntheticOnly() checks every admin address is on the reserved .test domain.
//   6. Created per test and destroyed with close(), which also restores the network functions and fails if anything was blocked.
// Real-year editions are allowed ONLY through this module. fixture-policy.test.mjs enforces that.
import net from "node:net";
import { freshDb } from "./harness.mjs";

const LOOPBACK = /^(127\.0\.0\.1|localhost|\[?::1\]?)$/;
const CLOUD = /(^|\.)(supabase\.(co|com|io)|slack\.com|slack-edge\.com|anthropic\.com|vercel\.(app|com)|amazonaws\.com)$/i;
const DUMMY = /^(|dummy.*|local-test.*|test.*|not-a-real.*|x|0+)$/i;
const SECRET_VARS = ["SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "SLACK_BOT_TOKEN", "SLACK_READER_TOKEN",
  "SLACK_NOTIFIER_TOKEN", "SLACK_SIGNING_SECRET", "ANTHROPIC_API_KEY", "CRON_SECRET", "VERCEL_TOKEN"];
const URL_VARS = ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL", "DATABASE_URL", "POSTGRES_URL", "POSTGRES_PRISMA_URL", "SLACK_WEBHOOK_URL", "SLACK_API_URL", "ANTHROPIC_BASE_URL", "NEXT_PUBLIC_SITE_URL", "VERCEL_URL"];

/** Returns a list of problems (empty when the environment is safe). Pure, so it can be tested with made-up environments. */
export function isolationProblems(env = process.env) {
  const bad = [];
  for (const k of URL_VARS) {
    const v = env[k];
    if (!v) continue;
    let host = "";
    try { host = new URL(v).hostname; } catch { bad.push(`${k} is set and is not a loopback URL`); continue; }
    if (k === "NEXT_PUBLIC_SITE_URL" && LOOPBACK.test(host)) continue;
    if (!LOOPBACK.test(host)) bad.push(`${k} points at ${CLOUD.test(host) ? "an external service" : "a non-loopback host"} (${host})`);
    else if (/^(DATABASE|POSTGRES)/.test(k) || k === "VERCEL_URL") bad.push(`${k} is set (a database or deployment URL has no place in a test)`);
  }
  for (const k of SECRET_VARS) {
    const v = env[k];
    if (v && !DUMMY.test(v)) bad.push(`${k} holds a value that is not an obvious dummy`);
  }
  for (const k of ["SLACK_BOT_TOKEN", "SLACK_READER_TOKEN", "SLACK_NOTIFIER_TOKEN"]) if (/^xox[a-z]-/i.test(env[k] ?? "")) bad.push(`${k} looks like a real Slack token`);
  if (env.SLACK_READER_TOKEN && env.SLACK_READER_TOKEN === env.SLACK_NOTIFIER_TOKEN) bad.push("the reader and notifier credentials are the same value");
  if (/^sk-ant-/i.test(env.ANTHROPIC_API_KEY ?? "")) bad.push("ANTHROPIC_API_KEY looks like a real Anthropic key");
  if (/^(eyJ|sb_secret_|sb_publishable_)/.test(env.SUPABASE_SECRET_KEY ?? "")) bad.push("SUPABASE_SECRET_KEY looks like a real Supabase key");
  if (env.AI_PROVIDER === "anthropic") bad.push("AI_PROVIDER is anthropic (tests use the mock provider)");
  for (const k of ["SLACK_INGEST_ENABLED", "DB_INGEST_ENABLED", "NOTIFY_QUEUE_ENABLED", "NOTIFY_SEND_ENABLED", "SOURCE_COLLECT_ENABLED", "INTAKE_ENABLED", "SLACK_INTERACTIONS_ENABLED", "SLACK_REPLY_APPROVAL_ENABLED"]) if (/^(1|true)$/i.test(env[k] ?? "")) bad.push(`${k} is on (it would let the app reach Slack or a database)`);
  return bad;
}
export function assertIsolatedEnvironment(env = process.env) {
  const bad = isolationProblems(env);
  if (bad.length) throw new Error("Refusing to build a publish-test database: " + bad.join("; "));
}

// Reference counted, so several isolated databases can be open at once and the real functions come back only when the last one closes.
const saved = { open: 0, fetch: null, connect: null };
const ATTEMPTS = [];
/** Blocks outbound network use and counts attempts. Returns { attempts(), restore }. */
export function blockNetwork() {
  const from = ATTEMPTS.length;
  if (saved.open++ === 0) {
    saved.fetch = globalThis.fetch; saved.connect = net.Socket.prototype.connect;
    globalThis.fetch = function blockedFetch(input) { ATTEMPTS.push(`fetch ${String(input?.url ?? input).slice(0, 60)}`); throw new Error("blocked: outbound network call in a publish test"); };
    net.Socket.prototype.connect = function blockedConnect() { ATTEMPTS.push("socket connect"); throw new Error("blocked: outbound socket in a publish test"); };
  }
  let done = false;
  return {
    get attempts() { return ATTEMPTS.slice(from); },
    restore() {
      if (done) return; done = true;
      if (--saved.open === 0) { globalThis.fetch = saved.fetch; net.Socket.prototype.connect = saved.connect; }
    },
  };
}
export const networkIsBlocked = () => saved.open > 0;

export async function assertSyntheticOnly(db) {
  const r = await db.query("select email from public.admin_users where email !~* '\\.test$'");
  if (r.rows.length) throw new Error("non-synthetic admin address in a publish-test database: " + r.rows.map((x) => x.email).join(", "));
}

/**
 * A fresh, in-memory, production-equivalent database for ONE test. Always call close() (use try/finally or test.after).
 * Returns the PGlite db with isolation helpers attached.
 */
export async function createIsolatedProductionDb(migs, { env = process.env } = {}) {
  assertIsolatedEnvironment(env);
  const guard = blockNetwork();
  let db;
  try {
    db = await freshDb(migs);
    const e = (await db.query("select environment from public.automation_settings where id = 1")).rows[0].environment;
    if (e !== "production") throw new Error(`publish-test database must be production-equivalent, found environment '${e}'`);
    if (db.dataDir && db.dataDir !== "memory://") throw new Error("publish-test database must be in memory");
  } catch (err) { guard.restore(); await db?.close?.().catch(() => {}); throw err; }
  let closed = false;
  return Object.assign(db, {
    isolation: { blockedAttempts: () => [...guard.attempts] },
    async assertClean() { if (guard.attempts.length) throw new Error("external side effect attempted: " + guard.attempts.join("; ")); await assertSyntheticOnly(db); },
    /** Destroys the database, restores the network functions, and fails if anything external was attempted. */
    async closeIsolated() {
      if (closed) return; closed = true;
      guard.restore();
      const attempts = [...guard.attempts];
      await db.close();
      if (attempts.length) throw new Error("external side effect attempted: " + attempts.join("; "));
    },
  });
}
