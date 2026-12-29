import test from "node:test"; import assert from "node:assert/strict"; import fs from "node:fs";
import { databaseSql, MIGRATIONS, pendingMigrations, runChecks, SCOPES, setLive, siteOrigin, slackManifest } from "../_setup.mjs";
import { flags } from "../../src/lib/flags.ts";
import { freshDb } from "../../src/lib/db-testing/harness.mjs";

const ENV = { NEXT_PUBLIC_SUPABASE_URL: "https://db.example.test", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "pub", SUPABASE_SECRET_KEY: "SECRET-1", SLACK_BOT_TOKEN: "SECRET-2", SLACK_SIGNING_SECRET: "SECRET-3", ANTHROPIC_API_KEY: "SECRET-4", NEXT_PUBLIC_SITE_URL: "https://news.example.test" };
const res = (status, body = {}, headers = {}) => ({ status, ok: status < 300, headers: { get: (k) => headers[k] ?? null }, json: async () => body });
/** Everything set up, except what `over` replaces (matched by a part of the address). */
const world = (over = {}) => { const calls = []; return { calls, f: async (url, init = {}) => {
  calls.push({ url, method: init.method ?? "GET", body: init.body });
  for (const [k, r] of Object.entries(over)) if (url.includes(k)) return typeof r === "function" ? r() : r;
  if (url.includes("auth.test")) return res(200, { ok: true }, { "x-oauth-scopes": SCOPES.join(",") });
  if (url.includes("slack.com")) return res(200, { ok: true });
  if (url.includes("admin_users")) return res(200, [{ slack_user_id: "U0B2DH0MZ2A" }, { slack_user_id: "U0C3CJ4NT52" }]);
  if (init.method === "PATCH") return res(200, [JSON.parse(init.body)]);
  if (url.includes("news.example.test")) return res(401);
  return res(200, []);
} }; };
const failing = async (over, env = ENV) => (await runChecks(env, world(over).f)).filter((c) => !c.ok);

test("a complete setup passes, and each missing piece is named without revealing any value", async () => {
  assert.deepEqual(await failing({}), []);
  const cases = [
    [{ "auth.test": res(200, { ok: true }, { "x-oauth-scopes": "chat:write" }) }, /users:read/], [{ C04RK5MMX18: res(200, { ok: false, error: "not_in_channel" }) }, /general_mesa_squad/],
    [{ admin_users: res(200, [{ slack_user_id: "U0B2DH0MZ2A" }]) }, /U0C3CJ4NT52/], [{ "/api/slack/interactions": res(404) }, /404, 401, 401/], [{ "api.anthropic.com": res(401) }, /401/],
    [{ approval_id: res(400, { code: "42703" }) }, /1 of 9 parts missing/], [{ protected_editions: res(200, [{ slug: "march-2091" }]) }, /Still locked: march-2091/], [{ "news.example.test": () => { throw new TypeError("fetch failed", { cause: 1 }); } }, /could not connect/],
  ];
  for (const [over, re] of cases) { const bad = await failing(over); assert.equal(bad.length, 1, String(re)); assert.match(`${bad[0].name} ${bad[0].todo}`, re); }
  const chosen = { "id=eq.1": res(200, [{ source_channel_ids: ["C0ONE00001", "C0TWO00001"], newsletter_channel_id: "C0REV00001" }]), C0TWO00001: res(200, { ok: false, error: "not_in_channel" }) };
  assert.deepEqual((await failing(chosen)).map((c) => c.name), ["Bot is in channel C0TWO00001"], "the channels chosen in Slack are checked, not the defaults");
  const none = await failing({}, {});
  assert.equal(none.length, 9);
  assert.doesNotMatch(JSON.stringify(await failing({ "": res(500) })), /SECRET-/);
});

test("going live is refused while anything is missing; stopping always works", async () => {
  const bad = world({ C0CN3CL9Y1Z: res(200, { ok: false, error: "not_in_channel" }) });
  assert.equal((await setLive(ENV, true, bad.f)).ok, false);
  assert.ok(!bad.calls.some((c) => c.method === "PATCH"));
  assert.equal((await setLive(ENV, false, bad.f)).ok, true);
  const good = world();
  assert.equal((await setLive(ENV, true, good.f)).ok, true);
  assert.deepEqual(JSON.parse(good.calls.at(-1).body), { enabled: true, notifications_enabled: true, approvals_enabled: true });
  assert.equal((await setLive(ENV, false, world({ automation_settings: res(200, []) }).f)).ok, false, "no row changed is not a success");
});

test("only missing migrations are listed, an unreachable database is not reported as empty, and the listed files run in order", async () => {
  const none = res(404, { code: "PGRST205" });
  const files = async (over) => (await pendingMigrations(ENV, world(over).f)).map((m) => m.file.slice(8, 16));
  assert.equal((await files({ "": none })).length, 9);
  assert.deepEqual(await files({ slack_cards: none, approval_id: res(400, { code: "42703" }), source_channel_ids: res(400, { code: "42703" }) }), ["000003j_", "000003k_", "000003l_"]);
  await assert.rejects(files({ "": res(401) }), /401/);
  const db = await freshDb(), read = (f) => fs.readFileSync(new URL(`../../supabase/proposed/${f}`, import.meta.url), "utf8");
  await db.exec(`insert into public.slack_channels (slack_channel_id, name) values ('C04RK5MMX18','general_mesa_squad'),('C0CN3CL9Y1Z','newsletter-pg') on conflict do nothing;
    insert into public.newsletter_editions (title, slug, month, year, status) values ('Dec','december-2026',12,2026,'draft');
    insert into public.newsletter_stories (edition_id, section_id, story_type, headline, source_type, display_order) select e.id, s.id, 'news', 'S'||g, 'seed', g
      from public.newsletter_editions e join public.newsletter_sections s on s.edition_id=e.id and s.section_key='news', generate_series(1,10) g;`);
  const checks = (await db.exec(databaseSql(MIGRATIONS, read))).at(-1).rows;                 // the one file the owner pastes, exactly as written
  assert.ok(checks.length > 90);
  assert.deepEqual([...new Set(checks.map((r) => r.part))], ["3a", "3b", "3d", "3e", "3f", "3g", "3j", "3k", "3l"], "every part is checked");
  assert.deepEqual(checks.filter((r) => r.ok !== true), []);
  for (const m of MIGRATIONS) await db.query(`select ${m.column ?? "*"} from public.${m.probe} limit 0`);
});

test("the site must be a public https address, and the Slack app points at it", () => {
  assert.deepEqual(["https://a.example/x", "http://a.example", "https://localhost:3000", "a.example", undefined].map(siteOrigin), ["https://a.example", null, null, null, null]);
  assert.equal(slackManifest("https://a.example").settings.interactivity.request_url, "https://a.example/api/slack/interactions");
  assert.equal(slackManifest("https://a.example").settings.event_subscriptions.request_url, "https://a.example/api/slack/events");
});

test("one switch turns on the monthly process but never publishing; a single flag can still say no", () => {
  const on = { NEWSLETTER_AUTOMATION: "1", SLACK_INGEST_ENABLED: "" };
  const all = (env) => [flags.slackIngest(env), flags.dbIngest(env), flags.slackCollect(env), flags.slackReview(env), flags.approvals(env), flags.aiProvider(env), flags.publishing(env)];
  assert.deepEqual(all(on), [true, true, true, true, true, "anthropic", false]);
  assert.deepEqual(all({}), [false, false, false, false, false, "mock", false]);
  assert.deepEqual([flags.slackReview({ ...on, SLACK_REVIEW_ENABLED: "0" }), flags.aiProvider({ ...on, AI_PROVIDER: "mock" })], [false, "mock"]);
});
