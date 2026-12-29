// One command for the whole setup. Never prints a secret.
//   npm run setup -- --site https://your-site   first time: also writes .env.local values that can be generated, and the Slack app file
//   npm run setup                               shows what is done and what is left (read-only, apart from the files in .setup/)
//   npm run setup -- --go-live                  turns the monthly process on, only if every check passes
//   npm run setup -- --stop                     turns it off
import fs from "node:fs";
import { randomBytes } from "node:crypto";
import { databaseSql, MIGRATIONS, pendingMigrations, runChecks, setLive, siteOrigin, slackManifest } from "./_setup.mjs";

const root = new URL("../", import.meta.url), envFile = new URL(".env.local", root), out = new URL(".setup/", root);
const args = process.argv.slice(2), siteArg = args.includes("--site") ? args[args.indexOf("--site") + 1] : undefined;
const readEnv = () => Object.fromEntries((fs.existsSync(envFile) ? fs.readFileSync(envFile, "utf8") : "").split(/\r?\n/).map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/)).filter(Boolean).map((m) => [m[1], m[2].replace(/^["']|["']$/g, "")]));
let env = readEnv();

if (args.includes("--stop") || args.includes("--go-live")) {
  const on = !args.includes("--stop");
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SECRET_KEY) { console.error("The Supabase values are missing in .env.local. Nothing was changed."); process.exit(1); }
  const r = await setLive(env, on);
  if (!r.ok) { console.error(r.bad.length ? `Not turned on. Still to do:\n${r.bad.map((c) => `  - ${c.name}: ${c.todo}`).join("\n")}` : "The database did not confirm the change. Check automation_settings in Supabase."); process.exit(1); }
  console.log(on ? "ON. Stories are collected from the collection day (default the 20th) by the next scheduled call. Approvals are switched on; publishing is not." : "OFF. Nothing is collected or posted, and nothing can be approved, until you run --go-live again.");
  process.exit(0);
}

if (siteArg !== undefined) {
  const site = siteOrigin(siteArg);
  if (!site) { console.error("--site must be the public https address, for example https://newsletter.example.com"); process.exit(1); }
  // Only fills gaps: an existing value is never replaced, except the localhost default of the site address.
  const add = { NEWSLETTER_AUTOMATION: "1", CRON_SECRET: randomBytes(32).toString("base64url"), NEXT_PUBLIC_SUPABASE_URL: "", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "", SUPABASE_SECRET_KEY: "", SLACK_BOT_TOKEN: "", SLACK_SIGNING_SECRET: "", ANTHROPIC_API_KEY: "" };
  let text = fs.existsSync(envFile) ? fs.readFileSync(envFile, "utf8") : "";
  if (env.NEXT_PUBLIC_SITE_URL && siteOrigin(env.NEXT_PUBLIC_SITE_URL) && siteOrigin(env.NEXT_PUBLIC_SITE_URL) !== site) { console.error("NEXT_PUBLIC_SITE_URL in .env.local is a different address. Change it there first."); process.exit(1); }
  if ("NEXT_PUBLIC_SITE_URL" in env) text = text.replace(/^\s*NEXT_PUBLIC_SITE_URL\s*=.*$/m, () => `NEXT_PUBLIC_SITE_URL=${site}`); else add.NEXT_PUBLIC_SITE_URL = site;
  const lines = Object.entries(add).filter(([k]) => !(k in env)).map(([k, v]) => `${k}=${v}`);
  fs.writeFileSync(envFile, [text.trimEnd(), ...lines].filter(Boolean).join("\n") + "\n", { mode: 0o600 });
  env = readEnv();
}

fs.mkdirSync(out, { recursive: true });
let todo = MIGRATIONS, note = "";
if (env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SECRET_KEY) {
  try { todo = await pendingMigrations(env); } catch { note = "-- NOTE: the database could not be reached, so this file holds every part. Fill in the Supabase values and run `npm run setup` again first.\n"; }
}
const sql = databaseSql(todo, (f) => fs.readFileSync(new URL(`supabase/proposed/${f}`, root), "utf8"));
fs.writeFileSync(new URL("1-database.sql", out), `-- BACK UP THE DATABASE FIRST. Paste everything into the Supabase SQL editor and run it once.\n-- Each part is all-or-nothing. The last result is a list of checks: every row must say ok = true.\n${note}\n${sql}`);
const site = siteOrigin(env.NEXT_PUBLIC_SITE_URL);
if (site) fs.writeFileSync(new URL("2-slack-app.json", out), JSON.stringify(slackManifest(site), null, 2) + "\n");

const checks = await runChecks(env);
for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${c.todo}`}`);
const left = checks.filter((c) => !c.ok).length;
if (!site) console.log("\nStart with: npm run setup -- --site https://your-site");
console.log(left ? `\n${left} step(s) left. Run this again after each one.` : "\nEverything is ready. Schedule GET /api/cron/ingest every hour with the header  Authorization: Bearer <CRON_SECRET>,\nthen turn it on with: npm run setup -- --go-live");
process.exit(left ? 1 : 0);
