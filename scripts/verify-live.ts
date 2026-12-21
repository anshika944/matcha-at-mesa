// Live verification against the real Supabase project. Creates TEMPORARY users + a TEMPORARY edition
// ("zztest-2099") and removes everything it created, even on failure. Never touches december-2026 except to read it.
//   node scripts/verify-live.ts
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";
import { env } from "./_env.mjs";
import { rowsToEdition, EDITION_COLUMNS, SECTION_COLUMNS, STORY_COLUMNS } from "../src/lib/newsletter/db-mapper.ts";
import { editionSchema } from "../src/lib/validation/newsletter.ts";
import { december2026 } from "../src/data/seed/december-2026.ts";

const URL = env("NEXT_PUBLIC_SUPABASE_URL").replace(/\/$/, ""), PUB = env("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"), SEC = env("SUPABASE_SECRET_KEY");
const o = { auth: { persistSession: false, autoRefreshToken: false } };
const svc = createClient(URL, SEC, o), anon = createClient(URL, PUB, o);

let pass = 0, fail = 0; const failures: string[] = [];
const ok = (name: string, cond: boolean, why = "") => { cond ? pass++ : (fail++, failures.push(name)); console.log((cond ? "PASS " : "FAIL ") + name + (cond ? "" : "  → " + why)); };
const section = (t: string) => console.log(`\n── ${t}`);
const denied = (r: { error: unknown; data?: unknown }) => !!r.error;
const empty = (r: { error: unknown; data?: unknown }) => !r.error && Array.isArray(r.data) && r.data.length === 0;
const hidden = (r: { error: unknown; data?: unknown }) => denied(r) || empty(r);   // RLS can answer with an error OR an empty set

const mk = async (tag: string) => {
  const email = `zz-${tag}-${randomBytes(4).toString("hex")}@example.invalid`, password = randomBytes(16).toString("base64url");
  const { data, error } = await svc.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw new Error("createUser: " + error.message);
  return { id: data.user.id, email, password };
};
const signIn = async (u: { email: string; password: string }) => {
  const c = createClient(URL, PUB, o); const { error } = await c.auth.signInWithPassword(u);
  if (error) throw new Error("signIn: " + error.message); return c;
};

const created = { users: [] as string[], editions: [] as string[], objects: [] as { bucket: string; path: string }[] };
try {
  // ───────────────────────── 1–2. connection + tables ─────────────────────────
  section("1. Connection");
  const h = await fetch(`${URL}/auth/v1/health`, { headers: { apikey: PUB } });
  ok("Supabase Auth reachable", h.ok);
  const s = await svc.from("automation_settings").select("*").single();
  ok("service key can query the database", !s.error, s.error?.message);

  section("2. Tables");
  const spec = await (await fetch(`${URL}/rest/v1/`, { headers: { apikey: SEC, Authorization: `Bearer ${SEC}` } })).json();
  const tables = Object.keys(spec.paths ?? {}).filter((p) => p !== "/" && !p.startsWith("/rpc/")).map((p) => p.slice(1)).sort();
  const want = ["admin_users","automation_logs","automation_settings","content_sources","media_assets","missing_content_requests","newsletter_editions","newsletter_sections","newsletter_stories","slack_channels","slack_messages","story_approvals"];
  ok("exactly the 12 expected tables are exposed", JSON.stringify(tables) === JSON.stringify(want), tables.join(","));
  for (const t of want) { const r = await svc.from(t).select("*", { count: "exact", head: true }); if (r.error) ok(`table ${t} queryable`, false, r.error.message); }

  // ───────────────────────── 6. automation state ─────────────────────────
  section("6. Automation safety");
  ok("automation is DISABLED", s.data?.enabled === false);
  ok("dry-run is ENABLED", s.data?.dry_run === true);
  const ch = await svc.from("slack_channels").select("name,enabled");
  ok("17 Slack channels seeded; only #newsletter-pg and #general_mesa_squad enabled",
     ch.data?.length === 17 && JSON.stringify(ch.data.filter((c) => c.enabled).map((c) => c.name).sort()) === JSON.stringify(["general_mesa_squad", "newsletter-pg"]));
  const lg = await svc.from("automation_logs").select("id", { count: "exact", head: true });
  ok("no automation run has ever executed", lg.count === 0, String(lg.count));
  const sm = await svc.from("slack_messages").select("id", { count: "exact", head: true });
  ok("no Slack messages collected yet", sm.count === 0);

  // ───────────────────────── 7. December ─────────────────────────
  section("7. December 2026");
  const { data: dec } = await svc.from("newsletter_editions").select("*").eq("slug", "december-2026").maybeSingle();
  ok("december-2026 exists in the database", !!dec);
  ok("it is still a DRAFT (not approved, not published)", dec?.status === "draft" && !dec?.approved_at && !dec?.published_at, JSON.stringify([dec?.status, dec?.approved_at]));
  const decSecs = await svc.from("newsletter_sections").select("section_key,completion_status").eq("edition_id", dec!.id);
  ok("4 sections exist", decSecs.data?.length === 4);
  const decStories = await svc.from("newsletter_stories").select("editorial_status,content_origin").eq("edition_id", dec!.id);
  ok("10 stories, all draft + imported", decStories.data?.length === 10 && decStories.data.every((x) => x.editorial_status === "draft" && x.content_origin === "imported"));
  ok("anon CANNOT see the December edition", empty(await anon.from("newsletter_editions").select(EDITION_COLUMNS).eq("slug", "december-2026")));
  ok("anon CANNOT see any December story", empty(await anon.from("newsletter_stories").select("id").eq("edition_id", dec!.id)));
  ok("anon CANNOT see December sections", empty(await anon.from("newsletter_sections").select("id").eq("edition_id", dec!.id)));

  // lossless round trip: DB → Edition equals the seed
  const [{ data: er }, { data: sr }, { data: tr }] = await Promise.all([
    svc.from("newsletter_editions").select(EDITION_COLUMNS).eq("slug", "december-2026").single(),
    svc.from("newsletter_sections").select(SECTION_COLUMNS).eq("edition_id", dec!.id),
    svc.from("newsletter_stories").select(STORY_COLUMNS).eq("edition_id", dec!.id).order("display_order"),
  ]);
  const fromDb = editionSchema.parse(rowsToEdition(er as never, sr as never, tr as never, (p) => `${URL}/storage/v1/object/public/newsletter-media/${p}`));
  const norm = (x: unknown): unknown => JSON.parse(JSON.stringify(x, (k, v) => {
    if (k === "id" || k === "createdAt") return undefined;
    if (k === "src" && typeof v === "string") return v.split("/").pop()!.replace(/^[0-9a-f-]{36}-/, "");
    if (k === "thumbnailUrl" && typeof v === "string") return v.split("/").pop()!.replace(/^[0-9a-f-]{36}-/, "");
    if ((k === "width" || k === "height") && false) return undefined;
    return v;
  }));
  const stable = (v: unknown): string => JSON.stringify(v, (_k, val) => val && typeof val === "object" && !Array.isArray(val) ? Object.fromEntries(Object.entries(val).sort(([a], [b]) => a.localeCompare(b))) : val);
  const a = norm(fromDb) as any, b = norm(editionSchema.parse(december2026)) as any;
  delete a.heroImage?.width; delete a.heroImage?.height; delete b.heroImage?.width; delete b.heroImage?.height;   // edition table has no dimension columns
  ok("DB → app model round-trips to the exact seed content (lossless import)", stable(a) === stable(b));
  const img = await fetch(fromDb.heroImage!.src);
  ok("hero image is served from Supabase Storage (public URL → 200)", img.status === 200 && (img.headers.get("content-type") ?? "").includes("image/png"), String(img.status));

  // ───────────────────────── auth config ─────────────────────────
  section("Auth configuration");
  const as = await (await fetch(`${URL}/auth/v1/settings`, { headers: { apikey: PUB } })).json();
  ok("public sign-ups are DISABLED (disable_signup = true)", as.disable_signup === true, "Open sign-ups: turn off 'Allow new users to sign up' in Supabase → Authentication");
  ok("email/password sign-in provider is enabled", as.external?.email === true);

  // ───────────────────────── users + behaviour ─────────────────────────
  section("3–5. Constraints, triggers, RLS (temporary users + temporary edition)");
  const [ua, ue, un] = await Promise.all([mk("admin"), mk("editor"), mk("nobody")]);
  created.users.push(ua.id, ue.id, un.id);
  const ins = await svc.from("admin_users").insert([
    { auth_user_id: ua.id, name: "ZZ Test Admin", email: ua.email, role: "admin" },
    { auth_user_id: ue.id, name: "ZZ Test Editor", email: ue.email, role: "editor" },
  ]).select("id,role");
  const adminRowId = ins.data!.find((r) => r.role === "admin")!.id;
  const [A, E, N] = await Promise.all([signIn(ua), signIn(ue), signIn(un)]);

  // editions + sections + constraints
  const mkEd = (c: SupabaseClient, slug: string, month: number, status = "draft") =>
    c.from("newsletter_editions").insert({ title: "ZZ test", slug, month, year: 2099, status }).select("id").single();
  const e1 = await mkEd(E, "zztest-2099", 1);
  ok("editor can create a draft edition", !e1.error, e1.error?.message);
  const edId = e1.data!.id as string; created.editions.push(edId);
  ok("4 sections auto-created by trigger", (await svc.from("newsletter_sections").select("id").eq("edition_id", edId)).data?.length === 4);
  ok("editor cannot create an edition as 'published'", denied(await mkEd(E, "zztest-2098", 2, "published")));
  ok("duplicate (year, month) rejected", denied(await mkEd(E, "zzdupe-2099", 1)));
  ok("malformed slug rejected", denied(await mkEd(E, "Bad Slug", 3)));
  ok("anon cannot create editions", denied(await mkEd(anon, "zzanon-2099", 4)));
  ok("non-admin (signed in) cannot create editions", denied(await mkEd(N, "zznobody-2099", 5)));

  const e2 = await svc.from("newsletter_editions").insert({ title: "ZZ other", slug: "zzother-2099", month: 6, year: 2099 }).select("id").single();
  created.editions.push(e2.data!.id);
  const secOf = async (e: string, k: string) => (await svc.from("newsletter_sections").select("id").eq("edition_id", e).eq("section_key", k).single()).data!.id as string;
  const story = (c: SupabaseClient, e: string, sec: string, extra: object = {}) =>
    c.from("newsletter_stories").insert({ edition_id: e, section_id: sec, story_type: "news", headline: "ZZ story", source_reference: "zz:secret", ...extra }).select("id").single();
  ok("story whose section belongs to ANOTHER edition is rejected (composite FK)", denied(await story(E, edId, await secOf(e2.data!.id, "news"))));
  const newsSec = await secOf(edId, "news");
  const st1 = await story(E, edId, newsSec, { is_featured: true });
  ok("editor can create a story", !st1.error, st1.error?.message);
  ok("second featured story in same section rejected", denied(await story(E, edId, newsSec, { is_featured: true })));
  const st2 = await story(E, edId, newsSec);
  ok("story with invalid external_url rejected", denied(await story(E, edId, newsSec, { external_url: "javascript:alert(1)" })));

  // workflow guards
  const setStory = (c: SupabaseClient, id: string, editorial_status: string) => c.from("newsletter_stories").update({ editorial_status }).eq("id", id).select("id");
  ok("editor cannot approve a story", denied(await setStory(E, st1.data!.id, "approved")));
  ok("editor can send a story for review", (await setStory(E, st1.data!.id, "awaiting_review")).data?.length === 1);
  const setEd = (c: SupabaseClient, id: string, patch: object) => c.from("newsletter_editions").update(patch).eq("id", id).select("id");
  ok("editor cannot approve an edition", denied(await setEd(E, edId, { status: "approved", approved_by: adminRowId })));
  ok("admin approves a story", (await setStory(A, st1.data!.id, "approved")).data?.length === 1);

  // publish gate
  ok("PUBLISH GATE: draft → published is refused", denied(await setEd(A, edId, { status: "published" })));
  ok("PUBLISH GATE: even the service key cannot skip approval", denied(await setEd(svc, edId, { status: "published" })));
  ok("editor cannot publish", denied(await setEd(E, edId, { status: "published" })));
  ok("anon sees nothing before publish", empty(await anon.from("newsletter_editions").select("id").eq("id", edId)) && empty(await anon.from("newsletter_stories").select("id").eq("edition_id", edId)));
  ok("admin approves the edition", (await setEd(A, edId, { status: "approved", approved_by: adminRowId })).data?.length === 1);
  ok("approved_at stamped by trigger", !!(await svc.from("newsletter_editions").select("approved_at").eq("id", edId).single()).data?.approved_at);
  ok("approved ≠ public (still hidden from anon)", empty(await anon.from("newsletter_editions").select("id").eq("id", edId)));
  ok("admin publishes the approved edition", (await setEd(A, edId, { status: "published" })).data?.length === 1);
  ok("approved story auto-became 'published'", (await svc.from("newsletter_stories").select("editorial_status").eq("id", st1.data!.id).single()).data?.editorial_status === "published");

  // public access after publish
  const pubEd = await anon.from("newsletter_editions").select(EDITION_COLUMNS).eq("id", edId);
  ok("anon now sees the published edition", pubEd.data?.length === 1);
  const pubSt = await anon.from("newsletter_stories").select("id,headline").eq("edition_id", edId);
  ok("anon sees ONLY the approved/published story (not the draft one)", pubSt.data?.length === 1 && pubSt.data[0].id === st1.data!.id, JSON.stringify(pubSt.data));
  ok("anon CANNOT read source_reference", denied(await anon.from("newsletter_stories").select("source_reference").eq("edition_id", edId)));
  ok("anon CANNOT read ai_original / editorial_notes", denied(await anon.from("newsletter_stories").select("ai_original,editorial_notes").eq("edition_id", edId)));
  ok("anon CANNOT read approved_by", denied(await anon.from("newsletter_editions").select("approved_by").eq("id", edId)));
  ok("anon SELECT * is refused", denied(await anon.from("newsletter_stories").select("*").eq("edition_id", edId)));
  ok("signed-in non-admin sees published content only", (await N.from("newsletter_editions").select("id").in("id", [edId, e2.data!.id])).data?.length === 1);
  ok("anon cannot modify published content", hidden(await anon.from("newsletter_stories").update({ headline: "pwned" }).eq("id", st1.data!.id).select("id")));
  ok("published edition cannot be reverted to draft", denied(await setEd(A, edId, { status: "draft" })));
  ok("admin cannot delete a published edition (RLS)", (await A.from("newsletter_editions").delete().eq("id", edId).select("id")).data?.length === 0);

  // admin-only tables
  for (const t of ["slack_channels","slack_messages","content_sources","missing_content_requests","automation_logs","automation_settings","admin_users","story_approvals","media_assets"]) {
    ok(`anon has no access to ${t}`, hidden(await anon.from(t).select("*").limit(1)));
    ok(`signed-in non-admin has no access to ${t}`, hidden(await N.from(t).select("*").limit(1)));
  }
  ok("admin can read Slack channels; editor too", (await A.from("slack_channels").select("id")).data?.length === 17 && (await E.from("slack_channels").select("id")).data?.length === 17);
  ok("admins cannot write automation_logs (service role only)", denied(await A.from("automation_logs").insert({ workflow_type: "x" })));
  ok("admins cannot write slack_messages (service role only)", denied(await A.from("slack_messages").insert({ channel_id: ch.data ? undefined : undefined, slack_ts: "1" } as never)));
  ok("editor cannot change automation settings", hidden(await E.from("automation_settings").update({ enabled: true }).eq("id", 1).select("id")));
  ok("automation still disabled after those attempts", (await svc.from("automation_settings").select("enabled").single()).data?.enabled === false);
  ok("non-admin cannot self-register as admin", denied(await N.from("admin_users").insert({ auth_user_id: un.id, name: "x", email: un.email, role: "admin" })));
  ok("editor cannot promote themselves", hidden(await E.from("admin_users").update({ role: "admin" }).eq("auth_user_id", ue.id).select("id")));
  ok("approval log: editor cannot write", denied(await E.from("story_approvals").insert({ story_id: st1.data!.id, admin_id: adminRowId, action: "approved" })));

  // ───────────────────────── 5. storage ─────────────────────────
  section("5. Storage buckets + policies");
  const bk = await svc.storage.listBuckets();
  const nm = bk.data?.find((b) => b.id === "newsletter-media"), si = bk.data?.find((b) => b.id === "slack-imports");
  ok("bucket newsletter-media exists and is PUBLIC", nm?.public === true);
  ok("bucket slack-imports exists and is PRIVATE", si?.public === false);
  ok("newsletter-media limited to 8 MB and image types", nm?.file_size_limit === 8388608 && JSON.stringify(nm?.allowed_mime_types?.sort()) === JSON.stringify(["image/avif","image/jpeg","image/png","image/webp"]));
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
  const up = (c: SupabaseClient, bucket: string, p: string, body: Buffer | string = png, type = "image/png") => c.storage.from(bucket).upload(p, body, { contentType: type });
  const p1 = `zztest/${randomBytes(6).toString("hex")}.png`;
  const r1 = await up(E, "newsletter-media", p1); if (!r1.error) created.objects.push({ bucket: "newsletter-media", path: p1 });
  ok("editor CAN upload an image to newsletter-media", !r1.error, r1.error?.message);
  const pub = await fetch(`${URL}/storage/v1/object/public/newsletter-media/${p1}`);
  ok("uploaded image is publicly readable via its URL", pub.status === 200);
  ok("anon cannot upload", denied(await up(anon, "newsletter-media", `zztest/${randomBytes(6).toString("hex")}.png`)));
  ok("signed-in non-admin cannot upload", denied(await up(N, "newsletter-media", `zztest/${randomBytes(6).toString("hex")}.png`)));
  ok("non-image file type is rejected", denied(await up(E, "newsletter-media", `zztest/${randomBytes(6).toString("hex")}.txt`, "hello", "text/plain")));
  ok("editor cannot delete media", (await E.storage.from("newsletter-media").remove([p1])).data?.length === 0);
  ok("NO signed-in user (even admin) can write to private slack-imports", denied(await up(A, "slack-imports", `zztest/${randomBytes(6).toString("hex")}.png`)));
  const p2 = `zztest/${randomBytes(6).toString("hex")}.png`;
  const r2 = await up(svc, "slack-imports", p2); if (!r2.error) created.objects.push({ bucket: "slack-imports", path: p2 });
  ok("service role CAN write to slack-imports", !r2.error, r2.error?.message);
  const leak = await fetch(`${URL}/storage/v1/object/public/slack-imports/${p2}`);
  ok("slack-imports object is NOT reachable by a public URL", leak.status !== 200, String(leak.status));
  ok("anon cannot list or read slack-imports", denied(await anon.storage.from("slack-imports").download(p2)));
  ok("admin cannot read slack-imports", denied(await A.storage.from("slack-imports").download(p2)));
} catch (e) {
  fail++; failures.push("script error"); console.error("\nSCRIPT ERROR:", (e as Error).message);
} finally {
  section("Cleanup (temporary data only)");
  for (const { bucket, path } of created.objects) await svc.storage.from(bucket).remove([path]);
  for (const id of created.editions) await svc.from("newsletter_editions").delete().eq("id", id);
  for (const id of created.users) await svc.auth.admin.deleteUser(id);
  const left = await svc.from("newsletter_editions").select("slug").like("slug", "zz%");
  const lu = (await svc.auth.admin.listUsers({ perPage: 200 })).data?.users.filter((u) => u.email?.startsWith("zz-")).length ?? 0;
  const dec = await svc.from("newsletter_editions").select("status").eq("slug", "december-2026").single();
  console.log(`leftover test editions: ${left.data?.length ?? "?"}, leftover test users: ${lu}, december-2026 status: ${dec.data?.status}`);
  console.log(`\n${pass} passed, ${fail} failed${fail ? "\nFAILED: " + failures.join(" | ") : ""}`);
  process.exit(fail ? 1 : 0);
}
