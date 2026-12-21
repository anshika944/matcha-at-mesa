// Imports the December 2026 seed edition into Supabase AS A DRAFT. Idempotent: never overwrites an existing edition.
//   node scripts/import-december.ts
import "./_env.mjs";
import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { env } from "./_env.mjs";
import { editionToRows } from "../src/lib/newsletter/db-mapper.ts";
import { editionSchema } from "../src/lib/validation/newsletter.ts";
import { december2026 } from "../src/data/seed/december-2026.ts";

const BUCKET = "newsletter-media";
const sb = createClient(env("NEXT_PUBLIC_SUPABASE_URL"), env("SUPABASE_SECRET_KEY"), { auth: { persistSession: false } });
const edition = editionSchema.parse(december2026);

const { data: existing, error: exErr } = await sb.from("newsletter_editions").select("id,status").eq("slug", edition.slug).maybeSingle();
if (exErr) throw new Error("lookup failed: " + exErr.message);
if (existing) { console.log(`"${edition.slug}" already exists (status: ${existing.status}). Nothing changed.`); process.exit(0); }

// 1. decide storage paths (random prefix → unguessable URLs while the edition is still a draft)
const pathFor = new Map<string, string>();
const toPath = (src: string) => {
  if (!pathFor.has(src)) pathFor.set(src, `${edition.slug}/${randomUUID()}-${path.basename(src)}`);
  return pathFor.get(src)!;
};
const rows = editionToRows(edition, toPath);

const uploaded: string[] = [];
let editionId: string | null = null;
try {
  // 2. upload each distinct image once + record it in media_assets
  for (const [src, storagePath] of pathFor) {
    const file = fs.readFileSync(path.join("public", src));
    const { error } = await sb.storage.from(BUCKET).upload(storagePath, file, { contentType: "image/png", upsert: false });
    if (error) throw new Error(`upload ${src}: ${error.message}`);
    uploaded.push(storagePath);
    const { error: mErr } = await sb.from("media_assets").insert({ bucket: BUCKET, path: storagePath, mime_type: "image/png", size_bytes: file.length, source_platform: "seed" });
    if (mErr) throw new Error(`media_assets ${src}: ${mErr.message}`);
  }

  // 3. the edition itself — always a draft; the DB trigger creates the four sections
  const { data: ed, error: eErr } = await sb.from("newsletter_editions").insert({ ...rows.edition, status: "draft" }).select("id").single();
  if (eErr) throw new Error("edition insert: " + eErr.message);
  editionId = ed.id;

  const { data: secs, error: sErr } = await sb.from("newsletter_sections").select("id,section_key").eq("edition_id", editionId);
  if (sErr || secs?.length !== 4) throw new Error("expected 4 auto-created sections, got " + secs?.length);
  const secId = Object.fromEntries(secs.map((s) => [s.section_key, s.id]));

  for (const [key, settings] of Object.entries(rows.sectionSettings)) {
    // Mentor section keeps editable placeholders (role, quote, feedback…) → incomplete; nothing is marked "complete" automatically.
    const { error } = await sb.from("newsletter_sections").update({ settings, completion_status: key === "mentors" ? "incomplete" : "pending" }).eq("id", secId[key]);
    if (error) throw new Error(`section ${key}: ${error.message}`);
  }

  const storyRows = rows.stories.map(({ section_key, ...s }) => ({ ...s, edition_id: editionId, section_id: secId[section_key] }));
  const { error: stErr } = await sb.from("newsletter_stories").insert(storyRows);
  if (stErr) throw new Error("stories insert: " + stErr.message);

  console.log(`Imported "${edition.slug}" as DRAFT: ${storyRows.length} stories, ${pathFor.size} images uploaded.`);
} catch (e) {
  console.error("IMPORT FAILED — rolling back:", (e as Error).message);
  if (editionId) await sb.from("newsletter_editions").delete().eq("id", editionId);   // cascades sections + stories
  if (uploaded.length) { await sb.storage.from(BUCKET).remove(uploaded); await sb.from("media_assets").delete().in("path", uploaded); }
  process.exit(1);
}
