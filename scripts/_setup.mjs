// What `npm run setup` checks and generates. Network access goes through `fetchImpl`, so tests use a fake. No value is ever put in a message.
import { DEFAULT_CHANNELS } from "../src/lib/slack/channels.ts";
import { APPROVER_IDS } from "../src/lib/slack/approvals/decisions.ts";
import { editionFor } from "../src/lib/collect/collect.ts";

export const SCOPES = ["channels:history", "groups:history", "groups:read", "chat:write", "users:read"];
/** In order, each with something that exists only once it is applied. 3b adds no table: 3d refuses to run without it. 3c is optional and left out. 3h and 3i are on an unmerged branch. */
export const MIGRATIONS = [
  { file: "20261216000003a_digest_ingestion_additive.sql", probe: "slack_digests" },
  { file: "20261216000003b_content_invalidation_and_rollback.sql", probe: "slack_outbox" },
  { file: "20261221000003d_automation_outbox.sql", probe: "slack_outbox" },
  { file: "20261222000003e_clarifications_and_revisions.sql", probe: "story_revisions" },
  { file: "20261223000003f_attestations_gates_reconciliation.sql", probe: "consent_attestations" },
  { file: "20261224000003g_consent_binding_and_reconcile_controls.sql", probe: "attestation_events" },
  { file: "20261228000003j_review_buttons_and_loopholes.sql", probe: "slack_cards" },
  { file: "20261229000003k_names_and_rewrites.sql", probe: "story_revisions", column: "approval_id" },
  { file: "20261229000003l_channel_setup.sql", probe: "automation_settings", column: "source_channel_ids" },
];

/**
 * The .sql to paste: the parts still missing, each followed by its own checks, because a later part replaces functions that an earlier check looks at.
 * The results are collected and shown as ONE list at the end: the Supabase editor shows only the last result.
 */
export function databaseSql(todo, read) {
  if (!todo.length) return "-- Nothing to do: every part is already applied.\n";
  const part = (m) => /(3[a-z])_/.exec(m.file)[1];
  const checks = (m) => read(`verify_after_${part(m)}.sql`).replace(/^--.*$/gm, "").trim().replace(/;$/, "");
  return ['create temp table setup_checks (part text, "check" text, ok boolean);',
    ...todo.map((m) => `${read(m.file).trimEnd()}\n\ninsert into setup_checks select '${part(m)}', c.* from (\n${checks(m)}\n) c;`),
    'select part, "check", ok from setup_checks order by ok, part;'].join("\n\n") + "\n";
}

export const slackManifest = (site) => ({
  display_information: { name: "Matcha at Mesa", description: "Collects stories for the monthly newsletter and asks for approval" },
  features: { app_home: { home_tab_enabled: true, messages_tab_enabled: false }, bot_user: { display_name: "Matcha at Mesa", always_online: false } },
  oauth_config: { scopes: { bot: SCOPES } },
  settings: { interactivity: { is_enabled: true, request_url: `${site}/api/slack/interactions` },
    event_subscriptions: { request_url: `${site}/api/slack/events`, bot_events: ["app_home_opened"] }, org_deploy_enabled: false, socket_mode_enabled: false },
});

/** An https origin, or null. */
export function siteOrigin(v) {
  try { const u = new URL(v); return u.protocol === "https:" && !/^(localhost|127\.)/.test(u.hostname) ? u.origin : null; } catch { return null; }
}

const supabase = (env, f) => (path, init = {}) => f(`${env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/${path}`, { ...init, headers: { apikey: env.SUPABASE_SECRET_KEY, Authorization: `Bearer ${env.SUPABASE_SECRET_KEY}`, "Content-Type": "application/json", ...init.headers } });

/** Migrations not applied yet. Throws when the database cannot be asked, so "unknown" is never mistaken for "missing". */
export async function pendingMigrations(env, f = fetch) {
  const db = supabase(env, f);
  const absent = await Promise.all(MIGRATIONS.map(async (m) => {
    const r = await db(`${m.probe}?select=${m.column ?? "*"}&limit=0`);
    if (r.ok) return false;
    const code = (await r.json().catch(() => ({}))).code;
    if (["PGRST205", "42P01", "42703"].includes(code)) return true;            // no such table or column
    throw new Error(`the database answered ${r.status}`);
  }));
  return MIGRATIONS.filter((_, i) => absent[i]);
}

/** Each check: { name, ok, todo }. Read-only. */
export async function runChecks(env, f = fetch) {
  const out = [];
  const check = async (name, todo, fn) => {
    let ok = false, why = "";
    try { const r = await fn(); ok = r === true; if (typeof r === "string") why = r; } catch (e) { why = e.cause ? "could not connect" : e.message; }
    return { name, ok, todo: ok ? "" : [why, todo].filter(Boolean).join(". ") };
  };
  const has = (...keys) => { const no = keys.filter((k) => !env[k]); return no.length ? `Not set: ${no.join(", ")}` : null; };
  const db = supabase(env, f), site = siteOrigin(env.NEXT_PUBLIC_SITE_URL);
  const slack = async (method, qs = "") => { const r = await f(`https://slack.com/api/${method}${qs}`, { headers: { Authorization: `Bearer ${env.SLACK_BOT_TOKEN}` } }); return { headers: r.headers, body: await r.json() }; };
  const row = env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SECRET_KEY ? await db("automation_settings?select=newsletter_channel_id,source_channel_ids&id=eq.1").then((r) => (r.ok ? r.json() : [])).then((x) => x[0], () => null) : null;
  const channels = row ? { sources: row.source_channel_ids, review: row.newsletter_channel_id } : DEFAULT_CHANNELS;
  const NAMES = { [DEFAULT_CHANNELS.sources[0]]: "#general_mesa_squad", [DEFAULT_CHANNELS.review]: "#newsletter-pg" };
  const inChannel = (id, name = NAMES[id] ?? `channel ${id}`) => check(`Bot is in ${name}`, `Choose the channels on the app's Home tab in Slack, or open ${name} and type /invite @Matcha at Mesa`, async () => {
    const no = has("SLACK_BOT_TOKEN"); if (no) return no;
    const { body } = await slack("conversations.history", `?channel=${id}&limit=1`);
    return body.ok || `Slack says ${body.error}`;
  });
  out.push(...await Promise.all([
    check("Database updated", "Run .setup/1-database.sql in the Supabase SQL editor", async () => {
      const no = has("NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "SUPABASE_SECRET_KEY"); if (no) return no;
      const p = await pendingMigrations(env, f); return !p.length || `${p.length} of ${MIGRATIONS.length} parts missing`;
    }),
    check("The next edition is unlocked", "Run in the Supabase SQL editor: update public.protected_editions set unlocked = true where slug = '<edition>';", async () => {
      const no = has("NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SECRET_KEY"); if (no) return no;
      const r = await db(`protected_editions?select=slug&mode=eq.locked_until_unlocked&unlocked=is.false&edition_key=eq.${editionFor(new Date()).id}`); if (!r.ok) return `the database answered ${r.status}`;
      const locked = (await r.json()).map((x) => x.slug); return !locked.length || `Still locked: ${locked.join(", ")}`;
    }),
    check("Both approvers have a dashboard account", 'npm run admin:create -- --email <email> --name "<name>" --role admin --slack <Slack member ID>', async () => {
      const no = has("NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SECRET_KEY"); if (no) return no;
      const r = await db("admin_users?select=slack_user_id&role=eq.admin"); if (!r.ok) return `the database answered ${r.status}`;
      const ids = (await r.json()).map((x) => x.slack_user_id), missing = APPROVER_IDS.filter((x) => !ids.includes(x));
      return !missing.length || `No account for ${missing.join(", ")}`;
    }),
    check("Slack app installed with the right permissions", "Create the app from .setup/2-slack-app.json (api.slack.com/apps), install it, and set SLACK_BOT_TOKEN", async () => {
      const no = has("SLACK_BOT_TOKEN"); if (no) return no;
      const { headers, body } = await slack("auth.test"); if (!body.ok) return `Slack says ${body.error}`;
      const got = (headers.get("x-oauth-scopes") ?? "").split(",").map((s) => s.trim()), missing = SCOPES.filter((s) => !got.includes(s));
      return !missing.length || `Missing permissions: ${missing.join(", ")}`;
    }),
    ...[...channels.sources, channels.review].map((id) => inChannel(id)),
    check("Slack signing secret set", "Slack app > Basic Information > Signing Secret", async () => has("SLACK_SIGNING_SECRET") ?? true),
    check("Claude key works", "Set ANTHROPIC_API_KEY (console.anthropic.com)", async () => {
      const no = has("ANTHROPIC_API_KEY"); if (no) return no;
      const r = await f("https://api.anthropic.com/v1/models?limit=1", { headers: { "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" } });
      return r.ok || `Anthropic answered ${r.status}`;
    }),
    // 401 to an unsigned request = deployed and switched on. 404 = off, or an older version. 503 = the scheduled endpoint is off.
    check("Website is live with these settings", "Copy .env.local to your hosting settings (including NEWSLETTER_AUTOMATION=1) and redeploy", async () => {
      if (!site) return "NEXT_PUBLIC_SITE_URL is not a public https address";
      const got = (await Promise.all([f(`${site}/api/slack/interactions`, { method: "POST" }), f(`${site}/api/slack/events`, { method: "POST" }), f(`${site}/api/cron/ingest`)])).map((r) => r.status);
      return got.every((x) => x === 401) || `The site answered ${got.join(", ")}, expected 401 each time`;
    }),
  ]));
  return out;
}

/** Flips the three database switches of the monthly process (publishing is never one of them). Turning on is refused unless every check passes. */
export async function setLive(env, on, f = fetch) {
  if (on) { const bad = (await runChecks(env, f)).filter((c) => !c.ok); if (bad.length) return { ok: false, bad }; }
  const r = await supabase(env, f)("automation_settings?id=eq.1", { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ enabled: on, notifications_enabled: on, approvals_enabled: on }) });
  const rows = r.ok ? await r.json() : [];
  return { ok: rows.length === 1 && ["enabled", "notifications_enabled", "approvals_enabled"].every((k) => rows[0][k] === on), bad: [] };
}
