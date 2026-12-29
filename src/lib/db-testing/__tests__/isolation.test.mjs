// Tests of the publish-test isolation module itself: it must refuse an unsafe environment, block the network, run production rules,
// and be destroyed after the test. PGlite only.
import test from "node:test";
import assert from "node:assert/strict";
import { isolationProblems, assertIsolatedEnvironment, createIsolatedProductionDb, networkIsBlocked, assertSyntheticOnly } from "../isolation.mjs";
import { addAdmin } from "../harness.mjs";

const SAFE = { NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54397", SUPABASE_SECRET_KEY: "local-test-not-a-real-key", SLACK_BOT_TOKEN: "", ANTHROPIC_API_KEY: "", AI_PROVIDER: "mock" };
const MIGS = ["m1", "m2", "p3a", "p3b", "p3d", "p3e", "p3f"];

test("an empty environment and the local test configuration are accepted", () => {
  assert.deepEqual(isolationProblems({}), []);
  assert.deepEqual(isolationProblems(SAFE), []);
});

test("a production or staging Supabase URL or credential makes the check fail", () => {
  for (const env of [
    { NEXT_PUBLIC_SUPABASE_URL: "https://abcdefgh.supabase.co" },
    { SUPABASE_URL: "https://staging-project.supabase.co" },
    { NEXT_PUBLIC_SUPABASE_URL: "https://db.example.com" },
    { SUPABASE_SECRET_KEY: "sb_secret_abcdefghijklmnop" },
    { SUPABASE_SECRET_KEY: "eyJhbGciOiJIUzI1NiJ9.payload.sig" },
    { SUPABASE_SERVICE_ROLE_KEY: "a-real-looking-service-role-key-value" },
    { DATABASE_URL: "postgres://u:p@db.example.com/postgres" },
    { DATABASE_URL: "http://127.0.0.1:5432/x" },
    { VERCEL_URL: "http://127.0.0.1:3000" },
  ]) assert.ok(isolationProblems(env).length > 0, JSON.stringify(Object.keys(env)));
});

test("a real Slack, Anthropic or publishing endpoint or credential makes the check fail", () => {
  for (const env of [
    { SLACK_BOT_TOKEN: "xoxb-1234-5678-abcdef" }, { SLACK_NOTIFIER_TOKEN: "xoxp-1234-abcdef" },
    { ANTHROPIC_API_KEY: "sk-ant-api03-abcdef" }, { AI_PROVIDER: "anthropic" },
    { SLACK_WEBHOOK_URL: "https://hooks.slack.com/services/T000/B000/XXXX" }, { SLACK_API_URL: "https://slack.com/api" },
    { ANTHROPIC_BASE_URL: "https://api.anthropic.com" }, { NEXT_PUBLIC_SITE_URL: "https://newsletter.example.com" },
    { VERCEL_TOKEN: "vercel_abcdef0123456789" }, { CRON_SECRET: "a-very-real-looking-cron-secret-0123456789" },
    { SLACK_INGEST_ENABLED: "1" }, { DB_INGEST_ENABLED: "true" }, { NOTIFY_QUEUE_ENABLED: "1" },
  ]) assert.ok(isolationProblems(env).length > 0, JSON.stringify(env));
  assert.throws(() => assertIsolatedEnvironment({ SLACK_BOT_TOKEN: "xoxb-1-2-3" }), /Refusing/);
});

test("the isolated database cannot even be created when the environment is unsafe", async () => {
  await assert.rejects(createIsolatedProductionDb(MIGS, { env: { NEXT_PUBLIC_SUPABASE_URL: "https://abcdefgh.supabase.co" } }), /Refusing/);
  assert.equal(networkIsBlocked(), false, "a refused creation leaves nothing patched");
});

test("lifecycle: production rules, in memory, network blocked while open, destroyed and restored on close", async () => {
  const realFetch = globalThis.fetch;
  const db = await createIsolatedProductionDb(MIGS, { env: SAFE });
  assert.equal((await db.query("select environment from public.automation_settings where id=1")).rows[0].environment, "production");
  assert.ok(!db.dataDir || db.dataDir === "memory://", "no data directory");
  assert.equal(networkIsBlocked(), true);
  assert.throws(() => fetch("https://slack.com/api/chat.postMessage"), /blocked/);
  assert.notEqual(globalThis.fetch, realFetch);
  // production rules: a sample year is refused, a real year is accepted, a sample edition can never be published
  await assert.rejects(db.exec("insert into public.newsletter_editions (title, slug, month, year, status) values ('S','march-2095',3,2095,'draft')"), /not allowed in a production database|production/i);
  await db.exec("insert into public.newsletter_editions (title, slug, month, year, status) values ('R','march-2044',3,2044,'draft')");
  // a blocked attempt is remembered and fails the close, even if the test swallowed the error
  try { await fetch("https://api.anthropic.com/v1/messages"); } catch { /* swallowed on purpose */ }
  await assert.rejects(db.assertClean(), /external side effect attempted/);
  await assert.rejects(db.closeIsolated(), /external side effect attempted: fetch/);
  assert.equal(globalThis.fetch, realFetch, "fetch is restored");
  assert.equal(networkIsBlocked(), false);
  await assert.rejects(db.query("select 1"), /closed|Closed|PGlite/, "the database is destroyed");
});

test("a clean run closes quietly, and two open databases restore the network only when the last one closes", async () => {
  const realFetch = globalThis.fetch;
  const a = await createIsolatedProductionDb(MIGS.slice(0, 5), { env: SAFE });
  const b = await createIsolatedProductionDb(MIGS.slice(0, 5), { env: SAFE });
  await a.assertClean();
  await a.closeIsolated();
  assert.equal(networkIsBlocked(), true, "still blocked for the second database");
  await b.closeIsolated();
  await b.closeIsolated();      // closing twice is harmless
  assert.equal(globalThis.fetch, realFetch);
});

test("synthetic data only: a real-looking admin address is refused", async () => {
  const db = await createIsolatedProductionDb(MIGS.slice(0, 5), { env: SAFE });
  try {
    await addAdmin(db, { role: "admin", slack: "U0C3CJ4NT52", name: "Anshika" });
    await assertSyntheticOnly(db);
    await db.exec("update public.admin_users set email = 'someone@company.com'");
    await assert.rejects(assertSyntheticOnly(db), /non-synthetic/);
  } finally { await db.closeIsolated(); }
});
