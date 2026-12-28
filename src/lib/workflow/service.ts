import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AdminProfile } from "../admin/auth.ts";
import { flags } from "../flags.ts";
import {
  buildMissingContentRequest, canApprove, canEditStory, canPublish, canRollback, canTransition, contentHash, editionBlockers, evaluateDecision,
  pickWithdrawTarget, storyContentHash, type Actor, type ApprovalRecord, type Invalidation, type RequestStatus, type ReviewStory,
} from "./editorial.ts";

/** All editorial DB work for the admin dashboard. Runs with the SIGNED-IN admin's session, so RLS and the DB triggers still apply. */
export type Result = { ok: true; message: string } | { ok: false; error: string };
const fail = (error: string): Result => ({ ok: false, error });
const ok = (message: string): Result => ({ ok: true, message });

export const toActor = (a: AdminProfile): Actor => ({ adminId: a.id, role: a.role, slackUserId: a.slack_user_id });
const missingFeature = (e: { message?: string; code?: string } | null) =>
  e && (e.code === "42703" || e.code === "42P01" || e.code === "PGRST204" || e.code === "PGRST205" || /column|relation|schema cache/i.test(e.message ?? ""));
const PENDING_MIGRATION = "This needs the proposed database migration 3, which has not been applied yet.";

type StoryRow = {
  id: string; edition_id: string; section_id: string; story_type: string; headline: string; short_description: string | null; full_content: string | null;
  image_path: string | null; image_alt: string | null; external_url: string | null; event_date_label: string | null; is_featured: boolean; display_order: number;
  payload: unknown; editorial_status: string; deleted_at: string | null; editorial_notes: string | null; missing_info: unknown; source_type: string | null; content_origin: string; ai_confidence: number | null; updated_at: string;
};
type SectionRow = { id: string; section_key: "news" | "inside" | "students" | "mentors"; section_name: string; settings: unknown };
type EditionRow = { id: string; title: string; slug: string; status: string; tagline: string | null; intro: string | null; cover_image: string | null; cover_alt: string | null; approved_by: string | null; approved_at: string | null; published_at: string | null; updated_at: string; month: number; year: number; content_version?: number | null };

export type Bundle = {
  edition: EditionRow; sections: SectionRow[]; stories: StoryRow[];
  requests: { id: string; story_id: string | null; request_description: string; request_status: RequestStatus; response_content: string | null; draft_message?: string | null; created_at: string }[];
  approvals: (ApprovalRecord & { comments: string | null; channel: string })[];
  invalidations: Invalidation[]; sourcesByStory: Record<string, Record<string, unknown>[]>;
  cleared: Record<string, boolean>; hash: string; blockers: string[];
  /** Story id -> how consent was given. Null until migration 3f is applied (the database does not require it before then either). */
  consents: Record<string, string> | null;
  /** Items the AI could not draft. After three tries they are left for a person. */
  failedItems: { ref: string; attempts: number }[];
};

export async function loadBundle(sb: SupabaseClient, slug: string): Promise<Bundle | null> {
  const { data: edition } = await sb.from("newsletter_editions").select("*").eq("slug", slug).maybeSingle();
  if (!edition) return null;
  const e = edition as EditionRow;
  const [secs, stories, reqs, apps] = await Promise.all([
    sb.from("newsletter_sections").select("id,section_key,section_name,settings").eq("edition_id", e.id),
    sb.from("newsletter_stories").select("id,edition_id,section_id,story_type,headline,short_description,full_content,image_path,image_alt,external_url,event_date_label,is_featured,display_order,payload,editorial_status,deleted_at,editorial_notes,missing_info,source_type,content_origin,ai_confidence,updated_at").eq("edition_id", e.id).is("deleted_at", null).order("display_order"),
    sb.from("missing_content_requests").select("*").eq("edition_id", e.id).order("created_at", { ascending: false }),
    sb.from("story_approvals").select("*").or(`edition_id.eq.${e.id}`).order("created_at", { ascending: false }),
  ]);
  const st = (stories.data ?? []) as unknown as StoryRow[];
  const ids = st.map((s) => s.id);
  const [storyApps, srcs, media, cons, failed] = await Promise.all([
    ids.length ? sb.from("story_approvals").select("*").in("story_id", ids).order("created_at", { ascending: false }) : Promise.resolve({ data: [] as unknown[] }),
    ids.length ? sb.from("content_sources").select("*").in("story_id", ids) : Promise.resolve({ data: [] as unknown[] }),
    sb.from("media_assets").select("path,cleared_for_external_use").in("path", st.map((s) => s.image_path).filter((p): p is string => !!p)),
    sb.from("story_consents").select("story_id,note").in("story_id", ids),
    loadFailedItems(sb, e.id),
  ]);
  const approvals = [...((apps.data ?? []) as unknown[]), ...((storyApps.data ?? []) as unknown[])] as Bundle["approvals"];
  const inv = approvals.length ? await sb.from("approval_invalidations").select("approval_id,reason").in("approval_id", approvals.map((a) => a.id)) : { data: [], error: null };
  const sourcesByStory: Bundle["sourcesByStory"] = {};
  for (const s of (srcs.data ?? []) as { story_id: string }[]) (sourcesByStory[s.story_id] ??= []).push(s as unknown as Record<string, unknown>);
  const cleared: Bundle["cleared"] = {};
  for (const m of (media.data ?? []) as { path: string; cleared_for_external_use: boolean }[]) cleared[m.path] = m.cleared_for_external_use;
  const sections = (secs.data ?? []) as unknown as SectionRow[];
  const hash = contentHash(e, sections.map((s) => ({ id: s.id, section_key: s.section_key, settings: s.settings })), st);
  const requests = (reqs.data ?? []) as Bundle["requests"];
  // Only a missing table means "not enforced yet". Any other error counts as no consent, so it can never open the gate.
  const consents = cons.error && missingFeature(cons.error) ? null : Object.fromEntries(((cons.data ?? []) as { story_id: string; note: string }[]).map((c) => [c.story_id, c.note]));
  const personal = new Set(sections.filter((x) => x.section_key === "students" || x.section_key === "mentors").map((x) => x.id));
  const review: ReviewStory[] = st.map((s) => ({ consentMissing: consents !== null && s.source_type !== "seed" && personal.has(s.section_id) && !(s.id in consents), id: s.id, headline: s.headline, editorial_status: s.editorial_status, deleted_at: s.deleted_at, image_path: s.image_path, imageCleared: s.image_path ? (cleared[s.image_path] ?? false) : null, sourcesVerified: (sourcesByStory[s.id] ?? []).some((x) => x.verified_at) || s.source_type === "seed" || s.source_type === "admin" }));
  return { edition: e, sections, stories: st, requests, approvals, invalidations: ((inv.data ?? []) as Invalidation[]), sourcesByStory, cleared, hash, blockers: editionBlockers(review, requests), consents, failedItems: failed };
}

async function loadFailedItems(sb: SupabaseClient, editionId: string): Promise<Bundle["failedItems"]> {
  const dg = await sb.from("slack_digests").select("id").eq("edition_id", editionId);
  const ids = ((dg.data ?? []) as { id: string }[]).map((d) => d.id);
  if (!ids.length) return [];
  const r = await sb.from("digest_items").select("ref,attempts").eq("processing_status", "error").in("digest_row_id", ids);
  return (r.data ?? []) as Bundle["failedItems"];
}

// ───────────────────────────── story editing ─────────────────────────────
const storyEdit = z.object({
  headline: z.string().trim().min(3).max(140),
  short_description: z.string().trim().max(700).nullable(),
  full_content: z.string().trim().max(8000).nullable(),
  external_url: z.string().trim().url().regex(/^https?:\/\//).nullable(),
  image_alt: z.string().trim().max(300).nullable(),
  editorial_notes: z.string().trim().max(2000).nullable(),
}).strict();
export type StoryEdit = z.infer<typeof storyEdit>;

/** Any content edit withdraws story approval and sends an approved edition back for re-approval. */
export async function saveStory(sb: SupabaseClient, admin: AdminProfile, storyId: string, input: unknown): Promise<Result> {
  const parsed = storyEdit.safeParse(input);
  if (!parsed.success) return fail("Check the fields: " + parsed.error.issues.map((i) => i.path.join(".")).join(", "));
  const { data: story } = await sb.from("newsletter_stories").select("id,edition_id,editorial_status").eq("id", storyId).maybeSingle();
  if (!story) return fail("Story not found.");
  const { data: ed } = await sb.from("newsletter_editions").select("id,slug,status").eq("id", story.edition_id).maybeSingle();
  if (!ed) return fail("Edition not found.");
  const gate = canEditStory({ actor: toActor(admin), editionSlug: ed.slug, editionStatus: ed.status });
  if (!gate.ok) return fail(gate.message);

  const patch: Record<string, unknown> = { ...parsed.data };
  if (story.editorial_status === "approved") patch.editorial_status = "awaiting_review";
  const upd = await sb.from("newsletter_stories").update(patch).eq("id", storyId);
  if (upd.error) return fail("Could not save the story.");
  if (ed.status === "approved") {
    const back = await sb.from("newsletter_editions").update({ status: "awaiting_admin_approval" }).eq("id", ed.id);
    if (back.error) return fail("Saved, but could not withdraw the edition approval. Do not publish until this is fixed.");
  }
  return ok(story.editorial_status === "approved" || ed.status === "approved" ? "Saved. The previous approval no longer applies; re-approval is required." : "Saved.");
}

// ───────────────────────────── approvals ─────────────────────────────
export async function decideStory(sb: SupabaseClient, admin: AdminProfile, storyId: string, decision: "approved" | "rejected" | "changes_requested", comment: string): Promise<Result> {
  if (!flags.approvals()) return fail("Approvals are disabled (FEATURE_APPROVALS is not 1).");
  const { data: story } = await sb.from("newsletter_stories").select("*").eq("id", storyId).maybeSingle();
  if (!story) return fail("Story not found.");
  const { data: ed } = await sb.from("newsletter_editions").select("slug,status").eq("id", story.edition_id).maybeSingle();
  const gate = canEditStory({ actor: toActor(admin), editionSlug: ed?.slug ?? "", editionStatus: ed?.status ?? "" });
  if (!gate.ok) return fail(gate.message);
  const hash = storyContentHash(story);
  const { data: existing } = await sb.from("story_approvals").select("*").eq("story_id", storyId);
  const ids = (existing ?? []).map((a: { id: string }) => a.id);
  const inv = ids.length ? await sb.from("approval_invalidations").select("approval_id,reason").in("approval_id", ids) : { data: [] };
  const out = evaluateDecision({ decision, scope: "story", targetId: storyId, actor: toActor(admin), currentHash: hash, existing: (existing ?? []) as ApprovalRecord[], invalidations: (inv.data ?? []) as Invalidation[], now: new Date(), comment });
  if (!out.ok) return fail(out.message);
  const ins = await sb.from("story_approvals").insert({ ...out.record, channel: "dashboard" });
  if (ins.error) return fail(missingFeature(ins.error) ? PENDING_MIGRATION : "The decision could not be recorded.");
  const status = decision === "approved" ? "approved" : decision === "rejected" ? "rejected" : "changes_requested";
  const upd = await sb.from("newsletter_stories").update({ editorial_status: status }).eq("id", storyId);
  if (upd.error) return fail("Decision recorded but the story status could not be updated.");
  return ok(`Story ${status.replace("_", " ")}.`);
}

export async function decideEdition(sb: SupabaseClient, admin: AdminProfile, slug: string, decision: "approved" | "rejected" | "changes_requested", comment: string): Promise<Result> {
  if (!flags.approvals()) return fail("Approvals are disabled (FEATURE_APPROVALS is not 1).");
  const who = canApprove(toActor(admin));
  if (!who.ok) return fail(who.message);                                       // identity first: do not reveal edition details to non-approvers
  const b = await loadBundle(sb, slug);
  if (!b) return fail("Edition not found.");
  const gate = canEditStory({ actor: toActor(admin), editionSlug: b.edition.slug, editionStatus: b.edition.status });
  if (!gate.ok) return fail(gate.message);
  if (decision === "approved" && b.blockers.length) return fail("Cannot approve yet: " + b.blockers[0] + (b.blockers.length > 1 ? ` (+${b.blockers.length - 1} more)` : ""));
  const edApprovals = b.approvals.filter((a) => a.edition_id === b.edition.id && a.story_id === null);
  const out = evaluateDecision({ decision, scope: "edition", targetId: b.edition.id, actor: toActor(admin), currentHash: b.hash, currentVersion: b.edition.content_version ?? null, existing: edApprovals, invalidations: b.invalidations, now: new Date(), comment });
  if (!out.ok) return fail(out.message);
  const ins = await sb.from("story_approvals").insert({ ...out.record, channel: "dashboard" });
  if (ins.error) return fail(missingFeature(ins.error) ? PENDING_MIGRATION : "The decision could not be recorded.");
  const next = decision === "approved" ? { status: "approved", approved_by: admin.id } : { status: "changes_requested" };
  const upd = await sb.from("newsletter_editions").update(next).eq("id", b.edition.id);
  if (upd.error) return fail("Decision recorded but the edition status could not be updated.");
  return ok(decision === "approved" ? "Edition approved. It is NOT published." : "Edition sent back for changes.");
}

// ───────────────────────────── media + sources ─────────────────────────────
export async function clearMedia(sb: SupabaseClient, admin: AdminProfile, path: string, cleared: boolean): Promise<Result> {
  if (admin.role !== "admin") return fail("Only full admins can clear media.");
  const patch = cleared ? { cleared_for_external_use: true, cleared_by: admin.id, cleared_at: new Date().toISOString() } : { cleared_for_external_use: false, cleared_by: null, cleared_at: null };
  const { data, error } = await sb.from("media_assets").update(patch).eq("path", path).select("id");
  if (error) return fail("Could not update clearance.");
  if (!data?.length) return fail("No media record exists for this image yet.");
  return ok(cleared ? "Image cleared for external use." : "Clearance removed.");
}

export async function verifySource(sb: SupabaseClient, admin: AdminProfile, sourceId: string, note: string): Promise<Result> {
  if (admin.role !== "admin") return fail("Only full admins can verify sources.");
  const { error } = await sb.from("content_sources").update({ verified_by: admin.id, verified_at: new Date().toISOString(), verification_note: note.slice(0, 500) || null }).eq("id", sourceId);
  if (error) return fail(missingFeature(error) ? PENDING_MIGRATION : "Could not verify the source.");
  return ok("Source marked as verified against the original.");
}

/** Records (or withdraws) that the person featured agreed to appear. Withdrawing also withdraws an edition approval. */
export async function setConsent(sb: SupabaseClient, admin: AdminProfile, storyId: string, given: boolean, note: string): Promise<Result> {
  if (admin.role !== "admin") return fail("Only full admins can record consent.");
  if (given && note.trim().length < 3) return fail("Write who agreed and how, for example: \"Asha agreed by email on 12 January\".");
  const { error } = given
    ? await sb.from("story_consents").insert({ story_id: storyId, confirmed_by: admin.id, note: note.trim().slice(0, 500) })
    : await sb.from("story_consents").delete().eq("story_id", storyId);
  if (error) return fail(missingFeature(error) ? "This needs the proposed database migration 3f, which has not been applied yet." : "Could not save the consent.");
  return ok(given ? "Consent recorded." : "Consent withdrawn. The edition needs a new approval.");
}

// ───────────────────────────── missing content ─────────────────────────────
export async function createRequestForStory(sb: SupabaseClient, admin: AdminProfile, storyId: string): Promise<Result> {
  const { data: s } = await sb.from("newsletter_stories").select("id,edition_id,section_id,headline,missing_info").eq("id", storyId).maybeSingle();
  if (!s) return fail("Story not found.");
  const missing = (Array.isArray(s.missing_info) ? s.missing_info : []) as { field: string; why: string }[];
  if (!missing.length) return fail("This story has no missing information recorded.");
  const row = buildMissingContentRequest({ editionId: s.edition_id, sectionId: s.section_id, storyId: s.id, headline: s.headline, missing });
  const { error } = await sb.from("missing_content_requests").insert(row);
  if (error) return fail(missingFeature(error) ? PENDING_MIGRATION : "Could not create the request.");
  return ok("Request created. Nothing was sent to Slack.");
}

export async function updateRequest(sb: SupabaseClient, admin: AdminProfile, id: string, to: RequestStatus, text: string): Promise<Result> {
  const { data: r } = await sb.from("missing_content_requests").select("id,request_status").eq("id", id).maybeSingle();
  if (!r) return fail("Request not found.");
  if (!canTransition(r.request_status as RequestStatus, to)) return fail(`A ${r.request_status} request cannot become ${to}.`);
  if ((to === "responded" || to === "resolved") && !text.trim()) return fail(to === "responded" ? "Paste the information that was received." : "Add a note on how it was incorporated.");
  const patch: Record<string, unknown> = { request_status: to };
  if (to === "responded") { patch.response_content = text.trim().slice(0, 8000); patch.responded_at = new Date().toISOString(); }
  if (to === "resolved") { patch.resolved_by = admin.id; patch.resolved_at = new Date().toISOString(); patch.resolution_note = text.trim().slice(0, 2000); }
  const { error } = await sb.from("missing_content_requests").update(patch).eq("id", id);
  if (error) return fail(missingFeature(error) ? PENDING_MIGRATION : "Could not update the request.");
  return ok(`Request ${to.replace(/_/g, " ")}.`);
}

// ───────────────────────────── publishing ─────────────────────────────
export async function publishEdition(sb: SupabaseClient, admin: AdminProfile, slug: string, confirmSlug: string): Promise<Result> {
  const b = await loadBundle(sb, slug);
  if (!b) return fail("Edition not found.");
  const check = canPublish({
    edition: b.edition, actor: toActor(admin), publishingEnabled: flags.publishing(), currentHash: b.hash, currentVersion: b.edition.content_version ?? null, confirmSlug,
    editionApprovals: b.approvals.filter((a) => a.edition_id === b.edition.id && a.story_id === null), invalidations: b.invalidations, now: new Date(),
  });
  if (!check.ok) return fail(check.message);
  const { data: current } = await sb.from("newsletter_editions").select("id").eq("status", "published").limit(1).maybeSingle();
  // Audit FIRST: if the audit row cannot be written, nothing is published.
  const audit = await sb.from("publish_events").insert({ edition_id: b.edition.id, action: "publish", admin_id: admin.id, previous_edition_id: current?.id ?? null, note: `content ${b.hash.slice(0, 12)}` });
  if (audit.error) return fail(missingFeature(audit.error) ? PENDING_MIGRATION : "The audit log could not be written, so nothing was published.");
  const upd = await sb.from("newsletter_editions").update({ status: "published" }).eq("id", b.edition.id);
  if (upd.error) return fail("Publishing was refused by the database: " + upd.error.message.slice(0, 160));
  return ok("Published. Set NEWSLETTER_DATA_SOURCE=supabase for the public site to read it.");
}

export async function rollbackEdition(sb: SupabaseClient, admin: AdminProfile, note: string): Promise<Result> {
  const gate = canRollback({ actor: toActor(admin), publishingEnabled: flags.publishing() });
  if (!gate.ok) return fail(gate.message);
  const { data: all } = await sb.from("newsletter_editions").select("id,slug,status,published_at").eq("status", "published");
  const target = pickWithdrawTarget((all ?? []).map((e: { id: string; slug: string; published_at: string | null }) => ({ edition_id: e.id, slug: e.slug, published_at: e.published_at })));
  if (!("id" in target)) return fail(target.message);
  const { error } = await sb.rpc("rollback_published_edition", { p_edition: target.id, p_note: note.slice(0, 300) || null });
  if (error) return fail(missingFeature(error) ? PENDING_MIGRATION : "Rollback was refused by the database.");
  return ok("Rolled back: the latest published edition was withdrawn; the previous one is current again.");
}

// ───────────────────────────── story creation ─────────────────────────────
const SECTION_STORY_TYPE = { news: "news", inside: "update", students: "student", mentors: "mentor" } as const;
export async function createStory(sb: SupabaseClient, admin: AdminProfile, slug: string, sectionKey: string, headline: string): Promise<Result & { storyId?: string }> {
  if (!(sectionKey in SECTION_STORY_TYPE)) return fail("Choose one of the four sections.");
  const h = headline.trim();
  if (h.length < 3 || h.length > 140) return fail("Headline must be 3 to 140 characters.");
  const { data: ed } = await sb.from("newsletter_editions").select("id,slug,status").eq("slug", slug).maybeSingle();
  if (!ed) return fail("Edition not found.");
  const gate = canEditStory({ actor: toActor(admin), editionSlug: ed.slug, editionStatus: ed.status });
  if (!gate.ok) return fail(gate.message);
  const { data: sec } = await sb.from("newsletter_sections").select("id").eq("edition_id", ed.id).eq("section_key", sectionKey).maybeSingle();
  if (!sec) return fail("Section not found.");
  const { data: existing } = await sb.from("newsletter_stories").select("display_order").eq("section_id", sec.id).order("display_order", { ascending: false }).limit(1);
  const order = ((existing?.[0] as { display_order: number } | undefined)?.display_order ?? 0) + 1;
  const ins = await sb.from("newsletter_stories").insert({
    edition_id: ed.id, section_id: sec.id, story_type: SECTION_STORY_TYPE[sectionKey as keyof typeof SECTION_STORY_TYPE], headline: h,
    source_type: "admin", content_origin: "admin_created", editorial_status: "draft", display_order: order,
  }).select("id").single();
  if (ins.error || !ins.data) return fail("Could not create the story.");
  return { ok: true, message: "Story created as a draft.", storyId: (ins.data as { id: string }).id };
}
