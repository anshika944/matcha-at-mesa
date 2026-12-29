"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireFullAdmin } from "@/lib/admin/auth";
import { queueAfter } from "@/lib/workflow/workflow-messages-server";
import { acceptRevision, discardRevision, normaliseFields, UUID } from "@/lib/workflow/revisions";

const str = (f: FormData, k: string) => (typeof f.get(k) === "string" ? (f.get(k) as string) : "");
const slugOk = (s: string) => /^[a-z]+-[0-9]{4}$/.test(s);

/**
 * Accept a revision proposal. Server-side checks, in order: signed-in FULL admin (redirects otherwise), valid ids, an explicit confirmation
 * field from the second screen, and at least one named field. The database then checks the role again and refuses a stale proposal.
 * Nothing here approves or publishes anything.
 */
export async function acceptRevisionAction(formData: FormData) {
  const { sb, admin } = await requireFullAdmin();
  const slug = str(formData, "slug"), id = str(formData, "revisionId");
  if (!slugOk(slug) || !UUID.test(id)) redirect("/admin");
  const base = `/admin/editions/${slug}/revisions/${id}`;
  if (str(formData, "confirm") !== "accept") redirect(`${base}?error=${encodeURIComponent("Confirm the acceptance on the confirmation screen first.")}`);
  const r = await acceptRevision(sb, admin, id, normaliseFields(formData.getAll("fields")));
  if (r.ok) await queueAfter("draft_revised", slug);         // queues the revised-draft message; posts nothing
  revalidatePath(`/admin/editions/${slug}`, "layout");
  redirect(`${base}?${r.ok ? "msg" : "error"}=${encodeURIComponent(r.ok ? r.message : r.error)}`);
}

export async function discardRevisionAction(formData: FormData) {
  const { sb, admin } = await requireFullAdmin();
  const slug = str(formData, "slug"), id = str(formData, "revisionId");
  if (!slugOk(slug) || !UUID.test(id)) redirect("/admin");
  const base = `/admin/editions/${slug}/revisions/${id}`;
  if (str(formData, "confirm") !== "discard") redirect(`${base}?error=${encodeURIComponent("Confirm the discard on the confirmation screen first.")}`);
  const r = await discardRevision(sb, admin, id, str(formData, "reason"));
  revalidatePath(`/admin/editions/${slug}`, "layout");
  redirect(`${base}?${r.ok ? "msg" : "error"}=${encodeURIComponent(r.ok ? r.message : r.error)}`);
}
