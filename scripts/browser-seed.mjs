// TEST-ONLY seed for the local PGlite backend (scripts/local-test-backend.mjs). Refuses to run against anything but 127.0.0.1.
const BASE = process.env.LOCAL_BACKEND_URL ?? "http://127.0.0.1:54399";
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(BASE)) throw new Error("browser-seed only talks to the local test backend");
const post = async (path, body) => { const r = await fetch(BASE + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); const j = await r.json(); if (!r.ok) throw new Error(JSON.stringify(j)); return j; };
const sql = (s, params = []) => post("/__admin/sql", { sql: s, params });
export const ACCOUNTS = {
  nidhi: { email: "nidhi@local.test", name: "Nidhi (local test)", role: "admin", slack: "U0B2DH0MZ2A" },
  anshika: { email: "anshika@local.test", name: "Anshika (local test)", role: "admin", slack: "U0C3CJ4NT52" },
  editor: { email: "editor@local.test", name: "Editor (local test)", role: "editor", slack: null },
  admin2: { email: "other@local.test", name: "Other admin (local test)", role: "admin", slack: null },
};
export async function seed() {
  const ids = {};
  for (const [k, a] of Object.entries(ACCOUNTS)) ids[k] = await post("/__admin/user", a);
  const dec = (await sql("insert into public.newsletter_editions (title, slug, month, year, status) values ('December 2026 (local stand-in)','december-2026',12,2026,'draft') returning id"))[0];
  const decSec = (await sql("select id from public.newsletter_sections where edition_id=$1 and section_key='news'", [dec.id]))[0];
  await sql("insert into public.newsletter_stories (edition_id, section_id, story_type, headline, source_type, editorial_status, display_order) values ($1,$2,'news','LOCAL December seed story','seed','draft',1)", [dec.id, decSec.id]);
  const ed = (await sql("insert into public.newsletter_editions (title, slug, month, year, status) values ('LOCAL TEST edition','january-2091',1,2091,'draft') returning id"))[0];
  const sec = Object.fromEntries((await sql("select id, section_key from public.newsletter_sections where edition_id=$1", [ed.id])).map((r) => [r.section_key, r.id]));
  const st = async (section, type, headline, extra = {}) => (await sql(
    "insert into public.newsletter_stories (edition_id, section_id, story_type, headline, short_description, source_type, content_origin, editorial_status, display_order, image_path) values ($1,$2,$3,$4,$5,$6,$7,'draft',$8,$9) returning id",
    [ed.id, sec[section], type, headline, extra.desc ?? "LOCAL TEST description for this draft.", extra.source ?? "slack", extra.origin ?? "ai_generated", extra.order ?? 1, extra.image ?? null]))[0].id;
  ids.news1 = await st("news", "news", "LOCAL TEST: Alpha Labs announces funding", { order: 1 });
  ids.student1 = await st("students", "student", "LOCAL TEST: Student project wins prize", { order: 1, image: "local-test/student.jpg" });
  ids.inside1 = await st("inside", "update", "LOCAL TEST: Workshop recap", { order: 1, source: "admin", origin: "admin_created" });
  await sql("insert into public.content_sources (story_id, source_platform, source_channel, source_message_id, source_url, source_author, original_content) values ($1,'slack','C04RK5MMX18','1700000000.000100','https://example.test/p1','U000TEST','LOCAL TEST original message text')", [ids.news1]);
  await sql("insert into public.content_sources (story_id, source_platform, source_channel, source_message_id, source_url, source_author, original_content) values ($1,'slack','C04RK5MMX18','1700000000.000200','https://example.test/p2','U000TEST','LOCAL TEST student message')", [ids.student1]);
  await sql("insert into public.media_assets (bucket, path, alt_text) values ('newsletter-images','local-test/student.jpg','LOCAL TEST image')");
  await sql("insert into public.missing_content_requests (edition_id, section_id, story_id, request_description, requested_from) values ($1,$2,$3,'LOCAL TEST: need the student quote','U000TEST')", [ed.id, sec.students, ids.student1]);
  ids.edition = ed.id; ids.december = dec.id;
  return ids;
}
export const query = sql;
/** The newest unused sign-in link for an address, as it would arrive by email. null = no email was sent. */
export const mailedLink = async (site, email) => { const { token } = await (await fetch(`${BASE}/__admin/link?email=${encodeURIComponent(email)}`)).json(); return token && `${site}/admin/auth/callback?token_hash=${token}&type=email`; };
/** Asks for a link on the sign-in page. */
export async function askForLink(p, site, email) {
  await p.goto(site + "/admin/login"); await p.fill("input[name=email]", email); await p.click("button[type=submit]");
  await p.getByText("Check your email").waitFor({ timeout: 60000 });
}
/** The whole sign-in as a person does it: ask, open the emailed link, press the button. */
export async function signInByLink(p, site, email) {
  await askForLink(p, site, email);
  await p.goto(await mailedLink(site, email)); await p.click("[data-testid=confirm-link-button]");
  await p.waitForURL((u) => !/auth\/callback/.test(u.pathname), { timeout: 60000 }); await p.waitForLoadState("networkidle");
}
if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, "/")}`) console.log(JSON.stringify(await seed()));
