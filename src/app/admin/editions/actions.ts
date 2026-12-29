"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAdmin, requireFullAdmin } from "@/lib/admin/auth";
import {
  clearMedia, createRequestForStory, createStory, decideEdition, decideStory, publishEdition, rollbackEdition, saveStory, updateRequest, verifySource, type Result,
} from "@/lib/workflow/service";
import { flags } from "@/lib/flags";
import { acknowledgeSourceChange } from "@/lib/workflow/service";
import { queueAfter } from "@/lib/workflow/workflow-messages-server";
import { runIngestion, runDecisionSync } from "@/lib/pipeline/run";
import type { RequestStatus } from "@/lib/workflow/editorial";

const str = (f: FormData, k: string) => (typeof f.get(k) === "string" ? (f.get(k) as string) : "");
const nullable = (f: FormData, k: string) => str(f, k).trim() || null;
const slugOk = (s: string) => /^[a-z]+-[0-9]{4}$/.test(s);

function done(r: Result, slug: string, storyId?: string): never {
  revalidatePath(`/admin/editions/${slug}`);
  const base = storyId ? `/admin/editions/${slug}/stories/${storyId}` : `/admin/editions/${slug}`;
  redirect(`${base}?${r.ok ? "msg" : "error"}=${encodeURIComponent(r.ok ? r.message : r.error)}`);
}

export async function saveStoryAction(formData: FormData) {
  const { sb, admin } = await requireAdmin();
  const slug = str(formData, "slug"), id = str(formData, "storyId");
  if (!slugOk(slug)) redirect("/admin");
  done(await saveStory(sb, admin, id, {
    headline: str(formData, "headline"), short_description: nullable(formData, "short_description"), full_content: nullable(formData, "full_content"),
    external_url: nullable(formData, "external_url"), image_alt: nullable(formData, "image_alt"), editorial_notes: nullable(formData, "editorial_notes"),
  }), slug, id);
}

export async function storyDecisionAction(formData: FormData) {
  const { sb, admin } = await requireFullAdmin();
  const slug = str(formData, "slug"), id = str(formData, "storyId"), d = str(formData, "decision");
  if (!slugOk(slug) || !["approved", "rejected", "changes_requested"].includes(d)) redirect("/admin");
  done(await decideStory(sb, admin, id, d as "approved", str(formData, "comment")), slug, id);
}

export async function editionDecisionAction(formData: FormData) {
  const { sb, admin } = await requireFullAdmin();
  const slug = str(formData, "slug"), d = str(formData, "decision");
  if (!slugOk(slug) || !["approved", "rejected", "changes_requested"].includes(d)) redirect("/admin");
  done(await decideEdition(sb, admin, slug, d as "approved", str(formData, "comment")), slug);
}

export async function clearMediaAction(formData: FormData) {
  const { sb, admin } = await requireFullAdmin();
  const slug = str(formData, "slug"), id = str(formData, "storyId");
  if (!slugOk(slug)) redirect("/admin");
  done(await clearMedia(sb, admin, str(formData, "path"), str(formData, "cleared") === "1"), slug, id);
}

export async function verifySourceAction(formData: FormData) {
  const { sb, admin } = await requireFullAdmin();
  const slug = str(formData, "slug"), id = str(formData, "storyId");
  if (!slugOk(slug)) redirect("/admin");
  done(await verifySource(sb, admin, str(formData, "sourceId"), str(formData, "note")), slug, id);
}

export async function createRequestAction(formData: FormData) {
  const { sb, admin } = await requireAdmin();
  const slug = str(formData, "slug");
  if (!slugOk(slug)) redirect("/admin");
  done(await createRequestForStory(sb, admin, str(formData, "storyId")), slug);
}

export async function updateRequestAction(formData: FormData) {
  const { sb, admin } = await requireAdmin();
  const slug = str(formData, "slug"), to = str(formData, "to");
  if (!slugOk(slug) || !["responded", "resolved", "cancelled", "confirmed_no_updates"].includes(to)) redirect("/admin");
  done(await updateRequest(sb, admin, str(formData, "requestId"), to as RequestStatus, str(formData, "text")), slug);
}

export async function publishAction(formData: FormData) {
  const { sb, admin } = await requireFullAdmin();
  const slug = str(formData, "slug");
  if (!slugOk(slug)) redirect("/admin");
  const r = await publishEdition(sb, admin, slug, str(formData, "confirm").trim());
  if (r.ok) await queueAfter("publication_confirmation", slug);   // queues the confirmation; posts nothing
  done(r, slug);
}

export async function acknowledgeSourceChangeAction(formData: FormData) {
  const { sb, admin } = await requireFullAdmin();
  const slug = str(formData, "slug");
  if (!slugOk(slug)) redirect("/admin");
  done(await acknowledgeSourceChange(sb, admin, str(formData, "sourceId"), str(formData, "note")), slug);
}

/** Queues the final-approval request for #newsletter-pg. It approves nothing: approval is recorded in the dashboard by an approver. */
export async function requestApprovalAction(formData: FormData) {
  await requireFullAdmin();
  const slug = str(formData, "slug");
  if (!slugOk(slug)) redirect("/admin");
  const q = await queueAfter("approval_request", slug);
  done(q.queued ? { ok: true, message: "The approval request was queued for #newsletter-pg. It is sent only when sending is switched on." } : { ok: false, error: q.reason === "duplicate" ? "An approval request for this exact draft version is already queued." : "The request could not be queued (the draft message must be delivered first)." }, slug);
}

export async function rollbackAction(formData: FormData) {
  const { sb, admin } = await requireFullAdmin();
  const slug = str(formData, "slug");
  const r = await rollbackEdition(sb, admin, str(formData, "note"));
  revalidatePath("/admin");
  redirect(`${slugOk(slug) ? `/admin/editions/${slug}` : "/admin"}?${r.ok ? "msg" : "error"}=${encodeURIComponent(r.ok ? r.message : r.error)}`);
}

export async function createStoryAction(formData: FormData) {
  const { sb, admin } = await requireAdmin();
  const slug = str(formData, "slug");
  if (!slugOk(slug)) redirect("/admin");
  const r = await createStory(sb, admin, slug, str(formData, "section"), str(formData, "headline"));
  if (r.ok && r.storyId) {
    revalidatePath(`/admin/editions/${slug}`);
    redirect(`/admin/editions/${slug}/stories/${r.storyId}?msg=${encodeURIComponent(r.message)}`);
  }
  done(r, slug);
}

/** Reads #newsletter-pg (read-only), ingests new digests and applies thread decisions. Every step is flag-gated. */
export async function syncFromSlackAction(formData: FormData) {
  await requireFullAdmin();
  const slug = str(formData, "slug");
  if (!slugOk(slug)) redirect("/admin");
  let msg: string, ok = true;
  try {
    const ing = await runIngestion();
    const parts = [`Ingestion${ing.dryRun ? " (dry run, nothing saved)" : ""}: ${`${ing.digests.length} new digest(s) processed`}`];
    if (flags.dbIngest() && flags.approvals()) parts.push(`Decisions: ${JSON.stringify(await runDecisionSync())}`);
    msg = parts.join(" | ");
  } catch (e) {
    ok = false;
    msg = e instanceof Error ? e.message.slice(0, 200) : "Sync failed.";
  }
  done(ok ? { ok: true, message: msg } : { ok: false, error: msg }, slug);
}
