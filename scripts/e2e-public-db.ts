// Public site reading from Supabase (NEWSLETTER_DATA_SOURCE=supabase must be set on the running dev server).
// Publishes a TEMPORARY edition (zzdemo-2099), checks the rendered HTML, then deletes it.
import { createClient } from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";
import { env } from "./_env.mjs";
import { editionToRows } from "../src/lib/newsletter/db-mapper.ts";
import { editionSchema } from "../src/lib/validation/newsletter.ts";
import { december2026 } from "../src/data/seed/december-2026.ts";

const BASE = "http://localhost:3000";
const svc = createClient(env("NEXT_PUBLIC_SUPABASE_URL"), env("SUPABASE_SECRET_KEY"), { auth: { persistSession: false } });
let pass = 0, fail = 0; const ok = (n: string, c: boolean, w = "") => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  → " + w)); };
const get = async (p: string) => { const r = await fetch(BASE + p); return { status: r.status, html: await r.text() }; };

let userId: string | null = null, edId: string | null = null;
try {
  const before = await get("/");
  ok("with only a DRAFT in the DB, home shows the intentional empty state", before.status === 200 && before.html.includes("hasn&#x27;t been published yet"), String(before.status));
  ok("December (draft) is 404 on the public site", (await get("/newsletter/december-2026")).status === 404);

  const email = `zz-pub-${randomBytes(3).toString("hex")}@example.invalid`;
  const { data: u } = await svc.auth.admin.createUser({ email, password: randomBytes(12).toString("base64url"), email_confirm: true });
  userId = u.user!.id;
  const { data: adm } = await svc.from("admin_users").insert({ auth_user_id: userId, name: "ZZ", email, role: "admin" }).select("id").single();

  const demo = editionSchema.parse({ ...december2026, slug: "zzdemo-2099", month: 1, year: 2099, title: "ZZ demo edition" });
  const rows = editionToRows(demo, (s) => s);                      // keep local /assets paths for this temp copy
  const { data: ed } = await svc.from("newsletter_editions").insert({ ...rows.edition, status: "draft" }).select("id").single();
  edId = ed!.id;
  const { data: secs } = await svc.from("newsletter_sections").select("id,section_key").eq("edition_id", edId);
  const sid = Object.fromEntries(secs!.map((s) => [s.section_key, s.id]));
  for (const [k, settings] of Object.entries(rows.sectionSettings)) await svc.from("newsletter_sections").update({ settings }).eq("id", sid[k]);
  const { error: stErr } = await svc.from("newsletter_stories").insert(rows.stories.map(({ section_key, ...s }) => ({ ...s, edition_id: edId, section_id: sid[section_key], editorial_status: "approved" })));
  if (stErr) throw new Error(stErr.message);
  await svc.from("newsletter_editions").update({ status: "approved", approved_by: adm!.id }).eq("id", edId);
  const pub = await svc.from("newsletter_editions").update({ status: "published" }).eq("id", edId);
  ok("temporary edition published through the real approve → publish path", !pub.error, pub.error?.message);

  const page = await get("/newsletter/zzdemo-2099");
  ok("/newsletter/zzdemo-2099 renders from the database (200)", page.status === 200, String(page.status));
  for (const [label, needle] of [["lead story", "Mesa raises ₹110 crore"], ["Inside Mesa update", "C4 students head to Dubai"], ["valuation card", "Valued at ₹385 crore"], ["student", "Vishrut Ashish"], ["student project", "Automated lead qualification"], ["mentor", "Vinay Sharma"], ["stat", "Student startups at MSL"], ["mentor placeholder preserved", "to be added"], ["masthead", "Matcha"]])
    ok(`rendered: ${label}`, page.html.includes(needle));
  ok("no internal fields leak into the public HTML (source_reference / seed ids)", !page.html.includes("seed:news-funding") && !page.html.includes("source_reference"));
  const home = await get("/");
  ok("home now shows the published edition", home.status === 200 && home.html.includes("ZZ demo edition") || home.html.includes("Mesa raises"));
  ok("December draft is STILL hidden", (await get("/newsletter/december-2026")).status === 404);
  ok("archive/switcher on the public page does not list the draft", !page.html.includes("december-2026"));
} catch (e) { fail++; console.error("SCRIPT ERROR:", (e as Error).message); }
finally {
  if (edId) await svc.from("newsletter_editions").delete().eq("id", edId);
  if (userId) await svc.auth.admin.deleteUser(userId);
  const left = (await svc.from("newsletter_editions").select("slug")).data!.map((e) => e.slug);
  console.log(`\neditions now in DB: ${left.join(", ")}\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
