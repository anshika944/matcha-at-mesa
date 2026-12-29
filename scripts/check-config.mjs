// Read-only configuration check. Prints only SET / MISSING / ON / OFF — never a value. Makes no network calls.
//   npm run check:config
import fs from "node:fs";
import { flags } from "../src/lib/flags.ts";
const file = new URL("../.env.local", import.meta.url);
if (fs.existsSync(file)) for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
  if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}
const has = (k) => Boolean(process.env[k]);
const FLAG = { SLACK_INGEST_ENABLED: "slackIngest", DB_INGEST_ENABLED: "dbIngest", SLACK_COLLECT_ENABLED: "slackCollect", SLACK_REVIEW_ENABLED: "slackReview", FEATURE_APPROVALS: "approvals", FEATURE_PUBLISHING: "publishing" };
const on = (k) => flags[FLAG[k]]();                  // the app's own rules, including the NEWSLETTER_AUTOMATION switch
const row = (k, v) => console.log(`${k.padEnd(34)} ${v}`);
let problems = 0;
const need = (k, why) => { const ok = has(k); if (!ok) problems++; row(k, ok ? "SET" : `MISSING  (${why})`); };

console.log("Required for the dashboard and database");
need("NEXT_PUBLIC_SUPABASE_URL", "project URL");
need("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "browser-safe key");
need("SUPABASE_SECRET_KEY", "server only; ingestion and decision sync");
row("NEXT_PUBLIC_SITE_URL", has("NEXT_PUBLIC_SITE_URL") ? "SET" : "not set locally (defaults to localhost; MUST be set in hosting)");

console.log("\nSlack");
row("SLACK_BOT_TOKEN", has("SLACK_BOT_TOKEN") ? "SET" : "MISSING  (needed only when SLACK_INGEST_ENABLED=1)");
if (on("SLACK_REVIEW_ENABLED")) need("SLACK_SIGNING_SECRET", "required for the approval buttons");
else row("SLACK_SIGNING_SECRET", has("SLACK_SIGNING_SECRET") ? "SET (unused while SLACK_REVIEW_ENABLED is off)" : "not set (fine while SLACK_REVIEW_ENABLED is off)");
row("SLACK_TRUSTED_APP_IDS", has("SLACK_TRUSTED_APP_IDS") ? "OVERRIDDEN (default A08SF47R6P4 should normally apply)" : "default A08SF47R6P4");

console.log("\nFeature flags (everything must be OFF until you approve)");
for (const k of ["SLACK_INGEST_ENABLED", "DB_INGEST_ENABLED", "SLACK_COLLECT_ENABLED", "SLACK_REVIEW_ENABLED", "FEATURE_APPROVALS", "FEATURE_PUBLISHING"]) row(k, on(k) ? "ON" : "OFF");
const ai = flags.aiProvider();
row("AI_PROVIDER", ai);
if (ai === "anthropic") need("ANTHROPIC_API_KEY", "required for AI_PROVIDER=anthropic");
else row("ANTHROPIC_API_KEY", has("ANTHROPIC_API_KEY") ? "SET (unused while AI_PROVIDER=mock)" : "not set (fine)");
row("AI_MAX_CALLS_PER_RUN", process.env.AI_MAX_CALLS_PER_RUN ? "set" : "default 25");
row("CRON_SECRET", has("CRON_SECRET") ? "SET" : "not set (the scheduled endpoint refuses every call)");

console.log("\nSafety checks");
if (on("DB_INGEST_ENABLED") && !on("SLACK_INGEST_ENABLED")) { problems++; console.log("PROBLEM  DB_INGEST_ENABLED is on but SLACK_INGEST_ENABLED is off."); }
for (const k of ["SLACK_COLLECT_ENABLED", "SLACK_REVIEW_ENABLED"]) if (on(k) && !(on("SLACK_INGEST_ENABLED") && on("DB_INGEST_ENABLED"))) { problems++; console.log(`PROBLEM  ${k} needs SLACK_INGEST_ENABLED and DB_INGEST_ENABLED.`); }
if (on("SLACK_COLLECT_ENABLED") && ai !== "anthropic") { problems++; console.log("PROBLEM  SLACK_COLLECT_ENABLED needs AI_PROVIDER=anthropic."); }
if (on("FEATURE_PUBLISHING")) console.log("NOTE     FEATURE_PUBLISHING is ON: manual publishing is enabled.");
if (/^NEXT_PUBLIC_.*(SECRET|TOKEN)/m.test(fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "")) { problems++; console.log("PROBLEM  a secret appears to use a NEXT_PUBLIC_ name."); }
const gi = fs.existsSync(new URL("../.gitignore", import.meta.url)) ? fs.readFileSync(new URL("../.gitignore", import.meta.url), "utf8") : "";
row(".env.local ignored by git", /^\.env\*|^\.env\.local/m.test(gi) ? "yes" : "NO"); if (!/^\.env\*|^\.env\.local/m.test(gi)) problems++;
console.log(problems ? `\n${problems} problem(s).` : "\nConfiguration is consistent.");
process.exit(problems ? 1 : 0);
