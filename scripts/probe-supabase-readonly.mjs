// READ-ONLY probe of the real Supabase project. Never writes, never prints secrets.
import fs from "node:fs";
const env = {};
for (const l of fs.readFileSync(".env.local", "utf8").split(/\r?\n/)) {
  const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/); if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}
const url = env.NEXT_PUBLIC_SUPABASE_URL, pub = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, sec = env.SUPABASE_SECRET_KEY;
if (/127\.0\.0\.1|localhost/.test(url)) { console.log("REFUSING: url is local"); process.exit(1); }
console.log("host:", new URL(url).host.replace(/^[^.]+/, "<project-ref>"));
const get = async (path, key, extra = {}) => {
  try { const r = await fetch(url + path, { headers: { apikey: key, Authorization: "Bearer " + key, ...extra } });
    const t = await r.text(); let j; try { j = JSON.parse(t) } catch { j = t.slice(0, 120) } return { s: r.status, j, h: r.headers }; }
  catch (e) { return { s: "ERR", j: String(e.message) } }
};
const st = await get("/auth/v1/settings", pub);
console.log("auth settings:", st.s, st.j && { disable_signup: st.j.disable_signup, external_email: st.j.external?.email, autoconfirm: st.j.mailer_autoconfirm });
for (const t of ["newsletter_editions","newsletter_sections","newsletter_stories","admin_users","story_approvals","slack_digests","slack_channels","slack_messages","digest_items","digest_item_sources","approval_invalidations","publish_events","content_sources","media_assets","automation_settings","automation_logs"]) {
  const r = await get(`/rest/v1/${t}?select=*&limit=0`, sec, { Prefer: "count=exact" });
  console.log("table", t, r.s, r.s === 200 ? "count=" + r.h.get("content-range") : (r.j?.code || r.j?.message || ""));
}
const ed = await get("/rest/v1/newsletter_editions?select=slug,status&limit=10", sec);
console.log("editions:", ed.s, JSON.stringify(ed.j));
const anon = await get("/rest/v1/newsletter_editions?select=slug,status&limit=10", pub);
console.log("publishable-key read editions:", anon.s, JSON.stringify(anon.j));
for (const f of ["ingest_digest","create_drafts","apply_slack_decision","edition_blockers","has_valid_edition_approval","rollback_published_edition"]) {
  const r = await get(`/rest/v1/rpc/${f}`, sec); // GET on rpc is rejected by PostgREST; only tests existence via error code
  console.log("rpc", f, r.s, r.j?.code || "");
}
const b = await get("/storage/v1/bucket", sec);
console.log("storage buckets:", b.s, Array.isArray(b.j) ? b.j.map(x => `${x.name}(public=${x.public})`).join(", ") : JSON.stringify(b.j));
