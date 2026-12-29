// READ-ONLY. Fingerprints the December 2026 edition (edition row + sections + stories + sources) so you can compare before/after each migration.
//   node scripts/verify-december-readonly.mjs            -> prints fingerprint
//   node scripts/verify-december-readonly.mjs <hash>     -> exits 1 if it differs
import fs from "node:fs"; import { createHash } from "node:crypto";
const env = {}; for (const l of fs.readFileSync(".env.local", "utf8").split(/\r?\n/)) { const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/); if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, ""); }
const get = async (p) => (await (await fetch(env.NEXT_PUBLIC_SUPABASE_URL + "/rest/v1/" + p, { headers: { apikey: env.SUPABASE_SECRET_KEY, Authorization: "Bearer " + env.SUPABASE_SECRET_KEY } })).json());
const [ed] = await get("newsletter_editions?slug=eq.december-2026&select=*");
if (!ed) { console.log("December edition NOT FOUND"); process.exit(1); }
// ignore columns that 3a and 3d legitimately ADD (content_version, is_sample etc.) so the fingerprint covers pre-existing data only
const added = new Set(["content_version", "content_changed_at", "approved_via_slack_user", "is_sample"]);
const strip = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => !added.has(k)).sort());
const secs = await get(`newsletter_sections?edition_id=eq.${ed.id}&select=*&order=id`);
const stories = await get(`newsletter_stories?edition_id=eq.${ed.id}&select=*&order=id`);
const srcs = stories.length ? await get(`content_sources?story_id=in.(${stories.map((s) => s.id).join(",")})&select=*&order=id`) : [];
const h = createHash("sha256").update(JSON.stringify([strip(ed), secs.map(strip), stories.map(strip), srcs.map(strip)])).digest("hex").slice(0, 16);
console.log(`december-2026 status=${ed.status} sections=${secs.length} stories=${stories.length} sources=${srcs.length} fingerprint=${h}`);
if (process.argv[2] && process.argv[2] !== h) { console.log("MISMATCH vs", process.argv[2]); process.exit(1); }
