// Run by the owner, who must be signed in to the Vercel CLI and have this folder linked (vercel link).
// Sends the private settings from .env.local to the linked project, for Production only, stored as Secrets. Prints names, never values.
//   node scripts/send-settings-to-vercel.mjs             adds the ones that are missing
//   node scripts/send-settings-to-vercel.mjs --replace   also overwrites existing ones
import fs from "node:fs";
import { spawnSync } from "node:child_process";

const NAMES = ["SUPABASE_SECRET_KEY", "SLACK_BOT_TOKEN", "SLACK_SIGNING_SECRET", "ANTHROPIC_API_KEY", "CRON_SECRET"];
const replace = process.argv.includes("--replace"), root = new URL("../", import.meta.url);
const env = Object.fromEntries(fs.readFileSync(new URL(".env.local", root), "utf8").split(/\r?\n/).map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/)).filter(Boolean).map((m) => [m[1], m[2].replace(/^["']|["']$/g, "")]));
// The value goes in through stdin, so it never appears on a command line. Arguments are fixed words from this file.
const vercel = (args, input) => spawnSync(`${process.platform === "win32" ? "vercel.cmd" : "vercel"} ${args.join(" ")}`, { cwd: root, input, encoding: "utf8", shell: true });

const empty = NAMES.filter((n) => !env[n]);
if (empty.length) { console.error(`Not sent. Empty in .env.local: ${empty.join(", ")}`); process.exit(1); }
const list = vercel(["env", "ls", "--environment", "production"]);
if (list.status !== 0) { console.error("Not sent. Sign in first (vercel.cmd login) and link this folder (vercel.cmd link)."); process.exit(1); }
let failed = 0;
for (const n of NAMES) {
  const exists = new RegExp(`^\\s*${n}\\s`, "m").test(list.stdout);
  if (exists && !replace) { console.log(`- ${n}: already in Vercel, left as it is`); continue; }
  const r = vercel(["env", "add", n, "--environment", "production", "--sensitive", "--yes", ...(exists ? ["--force", "--confirm-name", n] : [])], env[n]);
  if (r.status === 0) console.log(`✓ ${n}: saved`); else { failed++; console.log(`✗ ${n}: not saved (exit ${r.status})`); }
}
console.log(failed ? "\nSome settings were not saved. Nothing secret was printed." : "\nDone. The live site uses them after the next deployment.");
process.exit(failed ? 1 : 0);
