"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireFullAdmin } from "@/lib/admin/auth";
import { attestConsent, reattestConsent, reconcileNotification, revokeConsent, UUID } from "@/lib/workflow/attestations";

const str = (f: FormData, k: string) => (typeof f.get(k) === "string" ? (f.get(k) as string) : "");
const slugOk = (s: string) => /^[a-z]+-[0-9]{4}$/.test(s);
const back = (slug: string, tab: "consent" | "notifications", r: { ok: true; message: string } | { ok: false; error: string }) =>
  redirect(`/admin/editions/${slug}/${tab}?${r.ok ? "msg" : "error"}=${encodeURIComponent(r.ok ? r.message : r.error)}`);

/**
 * Every action here: signed-in FULL admin (redirects otherwise), a valid slug and ids, and an explicit confirmation checkbox
 * (the field `confirm` must equal "yes"). The database then checks the role again (is_full_admin) and enforces every rule itself.
 * Nothing here approves or publishes anything, and nothing here sends to Slack.
 */
export async function attestAction(formData: FormData) {
  const { sb, admin } = await requireFullAdmin();
  const slug = str(formData, "slug");
  if (!slugOk(slug)) redirect("/admin");
  if (str(formData, "confirm") !== "yes") back(slug, "consent", { ok: false, error: "Tick the confirmation box before recording consent." });
  const r = await attestConsent(sb, admin, { storyId: str(formData, "storyId"), kind: str(formData, "kind"), scope: str(formData, "scope"), use: str(formData, "use"), person: str(formData, "person"), attribution: str(formData, "attribution"), evidence: str(formData, "evidence") });
  revalidatePath(`/admin/editions/${slug}`, "layout");
  back(slug, "consent", r);
}

export async function reattestAction(formData: FormData) {
  const { sb, admin } = await requireFullAdmin();
  const slug = str(formData, "slug"), id = str(formData, "attestationId");
  if (!slugOk(slug) || !UUID.test(id)) redirect("/admin");
  if (str(formData, "confirm") !== "yes") back(slug, "consent", { ok: false, error: "Tick the confirmation box before replacing an attestation." });
  const r = await reattestConsent(sb, admin, id, { scope: str(formData, "scope"), use: str(formData, "use"), person: str(formData, "person"), attribution: str(formData, "attribution"), evidence: str(formData, "evidence") });
  revalidatePath(`/admin/editions/${slug}`, "layout");
  back(slug, "consent", r);
}

export async function revokeAction(formData: FormData) {
  const { sb, admin } = await requireFullAdmin();
  const slug = str(formData, "slug"), id = str(formData, "attestationId");
  if (!slugOk(slug) || !UUID.test(id)) redirect("/admin");
  if (str(formData, "confirm") !== "yes") back(slug, "consent", { ok: false, error: "Tick the confirmation box before revoking." });
  const r = await revokeConsent(sb, admin, id, str(formData, "reason"));
  revalidatePath(`/admin/editions/${slug}`, "layout");
  back(slug, "consent", r);
}

export async function reconcileAction(formData: FormData) {
  const { sb, admin } = await requireFullAdmin();
  const slug = str(formData, "slug"), id = str(formData, "outboxId"), outcome = str(formData, "outcome");
  if (!slugOk(slug) || !UUID.test(id) || (outcome !== "delivered" && outcome !== "not_delivered")) redirect("/admin");
  if (str(formData, "confirm") !== "yes") back(slug, "notifications", { ok: false, error: "Tick the confirmation box before recording what happened." });
  const r = await reconcileNotification(sb, admin, id, outcome === "delivered", str(formData, "slackTs"), str(formData, "note"));
  revalidatePath(`/admin/editions/${slug}`, "layout");
  back(slug, "notifications", r);
}
