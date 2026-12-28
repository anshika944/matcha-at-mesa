/**
 * Editorial workflow rules, independent of Slack and of any database: approval authority, content hashing,
 * approval validity/expiry/invalidation, edition-approval blockers, missing-content state machine and the
 * publish / rollback gates. Pure functions only, so every rule is unit-testable and the dashboard and the
 * database triggers enforce the same thing from two sides.
 *
 * Nothing here sends a Slack message. Anything addressed to Slack is only DRAFTED as text.
 */
import { createHash } from "node:crypto";

// ───────────────────────────── identity ─────────────────────────────
/** Slack member IDs allowed to approve. Identity is the Slack ID, never a display name or e-mail. */
export const APPROVER_SLACK_IDS: readonly string[] = ["U0B2DH0MZ2A" /* Nidhi J */, "U0C3CJ4NT52" /* Anshika Vishwakarma */];
export const PROTECTED_EDITION_SLUGS: readonly string[] = ["december-2026"];   // seed edition: never published/rolled back/changed by this workflow

export type Actor = { adminId: string; role: "admin" | "editor"; slackUserId: string | null };
export type Denied = { ok: false; code: string; message: string };
export type Allowed = { ok: true };
export const deny = (code: string, message: string): Denied => ({ ok: false, code, message });

export function canApprove(actor: Actor | null | undefined, approvers: readonly string[] = APPROVER_SLACK_IDS): Allowed | Denied {
  if (!actor) return deny("NOT_SIGNED_IN", "Sign in as an admin.");
  if (actor.role !== "admin") return deny("NOT_FULL_ADMIN", "Only full admins can approve or reject.");
  if (!actor.slackUserId) return deny("NO_SLACK_IDENTITY", "This admin account has no Slack member ID on file, so it cannot approve.");
  if (!approvers.includes(actor.slackUserId)) return deny("NOT_AN_APPROVER", "This Slack identity is not an authorised approver.");
  return { ok: true };
}

// ───────────────────────────── content hash ─────────────────────────────
export type HashStory = {
  id: string; section_id: string; headline: string; short_description: string | null; full_content: string | null;
  image_path: string | null; image_alt: string | null; external_url: string | null; event_date_label: string | null;
  is_featured: boolean; display_order: number; payload: unknown; deleted_at: string | null;
};
export type HashSection = { id: string; section_key: string; settings: unknown };
export type HashEdition = { title: string; tagline: string | null; intro: string | null; cover_image: string | null; cover_alt: string | null };

const canonical = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(canonical)
  : v && typeof v === "object" ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, canonical(x)]))
  : v ?? null;

/** Stable SHA-256 of everything a reader would see. Status fields are excluded on purpose. */
export function contentHash(edition: HashEdition, sections: readonly HashSection[], stories: readonly HashStory[]): string {
  const live = stories.filter((s) => !s.deleted_at)
    .map((s) => ({ id: s.id, section_id: s.section_id, headline: s.headline, short_description: s.short_description, full_content: s.full_content, image_path: s.image_path, image_alt: s.image_alt, external_url: s.external_url, event_date_label: s.event_date_label, is_featured: s.is_featured, display_order: s.display_order, payload: s.payload }))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  const secs = sections.map((s) => ({ id: s.id, key: s.section_key, settings: s.settings })).sort((a, b) => (a.id < b.id ? -1 : 1));
  // Only the reader-visible edition fields: callers pass whole database rows, whose status / version / timestamps must never change the hash.
  const ed = { title: edition.title, tagline: edition.tagline ?? null, intro: edition.intro ?? null, cover_image: edition.cover_image ?? null, cover_alt: edition.cover_alt ?? null };
  return createHash("sha256").update(JSON.stringify(canonical({ edition: ed, secs, live }))).digest("hex");
}

/** Hash of ONE story's reader-visible content, so a story approval is bound to that story only. */
export function storyContentHash(s: HashStory): string {
  const { id, section_id, headline, short_description, full_content, image_path, image_alt, external_url, event_date_label, is_featured, display_order, payload } = s;
  return createHash("sha256").update(JSON.stringify(canonical({ id, section_id, headline, short_description, full_content, image_path, image_alt, external_url, event_date_label, is_featured, display_order, payload }))).digest("hex");
}

// ───────────────────────────── approvals ─────────────────────────────
export type ApprovalRecord = {
  id: string; story_id: string | null; edition_id: string | null; admin_id: string;
  action: "approved" | "rejected" | "changes_requested"; content_hash: string | null; content_version?: number | null; slack_user_id: string | null;
  created_at: string; expires_at: string | null;
};
export type Invalidation = { approval_id: string; reason: "content_changed" | "expired" | "withdrawn" | "superseded" };
export const DEFAULT_APPROVAL_EXPIRY_HOURS = 168;

export function approvalState(a: ApprovalRecord, currentHash: string, invalidations: readonly Invalidation[], now: Date, currentVersion?: number | null): "valid" | "invalidated" | "expired" | "stale" {
  if (invalidations.some((i) => i.approval_id === a.id)) return "invalidated";
  if (a.expires_at && new Date(a.expires_at) <= now) return "expired";
  // The database binds approvals to content_version; when both sides carry one it decides, otherwise the content hash does.
  if (a.content_version != null && currentVersion != null) { if (a.content_version !== currentVersion) return "stale"; }
  else if (!a.content_hash || a.content_hash !== currentHash) return "stale";        // content changed after the decision
  return "valid";
}

export type DecisionInput = {
  decision: "approved" | "rejected" | "changes_requested";
  scope: "story" | "edition";
  targetId: string;
  actor: Actor | null;
  currentHash: string;
  currentVersion?: number | null;
  existing: readonly ApprovalRecord[];
  invalidations: readonly Invalidation[];
  now: Date;
  expiryHours?: number;
  comment?: string | null;
};
export type DecisionOutcome = { ok: true; record: Omit<ApprovalRecord, "id" | "created_at"> & { created_at: string; comments: string | null } } | Denied;

/** First valid decision wins: once a valid decision exists for this exact content, another is refused. */
export function evaluateDecision(i: DecisionInput): DecisionOutcome {
  const auth = canApprove(i.actor);
  if (!auth.ok) return auth;
  const actor = i.actor as Actor;
  if (i.decision !== "approved" && !(i.comment ?? "").trim()) return deny("COMMENT_REQUIRED", "A reason is required when rejecting or requesting changes.");
  const mine = i.existing.filter((a) => (i.scope === "story" ? a.story_id === i.targetId : a.edition_id === i.targetId && a.story_id === null));
  const winner = mine.find((a) => approvalState(a, i.currentHash, i.invalidations, i.now, i.currentVersion) === "valid");
  if (winner) return deny("ALREADY_DECIDED", "A decision already exists for this exact content. Edit the content to make a new decision.");
  const hours = i.expiryHours ?? DEFAULT_APPROVAL_EXPIRY_HOURS;
  return {
    ok: true,
    record: {
      story_id: i.scope === "story" ? i.targetId : null,
      edition_id: i.scope === "edition" ? i.targetId : null,
      admin_id: actor.adminId, action: i.decision, content_hash: i.currentHash, slack_user_id: actor.slackUserId,
      created_at: i.now.toISOString(),
      expires_at: i.decision === "approved" ? new Date(i.now.getTime() + hours * 3600_000).toISOString() : null,
      comments: i.comment?.trim() || null,
    },
  };
}

/** Which approvals must be recorded as invalidated because the content changed or time ran out. */
export function approvalsToInvalidate(all: readonly ApprovalRecord[], currentHash: string, invalidations: readonly Invalidation[], now: Date, currentVersion?: number | null): Invalidation[] {
  const out: Invalidation[] = [];
  for (const a of all) {
    if (a.action !== "approved") continue;
    const st = approvalState(a, currentHash, invalidations, now, currentVersion);
    if (st === "stale") out.push({ approval_id: a.id, reason: "content_changed" });
    if (st === "expired") out.push({ approval_id: a.id, reason: "expired" });
  }
  return out;
}

// ───────────────────────────── edition approval blockers ─────────────────────────────
export type ReviewStory = { id: string; headline: string; editorial_status: string; deleted_at: string | null; image_path: string | null; imageCleared: boolean | null; sourcesVerified: boolean; /** A student or mentor story with no recorded consent. */ consentMissing?: boolean };
export type ReviewRequest = { id: string; request_status: string };

export function editionBlockers(stories: readonly ReviewStory[], requests: readonly ReviewRequest[]): string[] {
  const live = stories.filter((s) => !s.deleted_at);
  const out: string[] = [];
  if (!live.some((s) => s.editorial_status === "approved")) out.push("No story has been approved yet.");
  for (const s of live) {
    if (!["approved", "rejected"].includes(s.editorial_status)) out.push(`Story "${s.headline.slice(0, 50)}" is still ${s.editorial_status.replace(/_/g, " ")}.`);
    if (s.editorial_status === "approved" && s.image_path && s.imageCleared !== true) out.push(`Story "${s.headline.slice(0, 50)}" has an image that is not cleared for external use.`);
    if (s.editorial_status === "approved" && !s.sourcesVerified) out.push(`Story "${s.headline.slice(0, 50)}" has sources that are not verified.`);
    if (s.editorial_status === "approved" && s.consentMissing) out.push(`Story "${s.headline.slice(0, 50)}" has no recorded consent from the person featured.`);
  }
  const open = requests.filter((r) => ["pending", "sent", "responded"].includes(r.request_status));
  if (open.length) out.push(`${open.length} missing-content request(s) are still open.`);
  return out;
}

// ───────────────────────────── missing content ─────────────────────────────
export type RequestStatus = "pending" | "sent" | "responded" | "resolved" | "confirmed_no_updates" | "expired" | "cancelled";
const TRANSITIONS: Record<RequestStatus, RequestStatus[]> = {
  pending: ["responded", "confirmed_no_updates", "cancelled", "expired"],
  sent: ["responded", "confirmed_no_updates", "cancelled", "expired"],     // 'sent' is unreachable until Slack posting is approved and built
  responded: ["resolved", "pending", "cancelled"],
  resolved: [], confirmed_no_updates: [], expired: ["pending"], cancelled: [],
};
export const canTransition = (from: RequestStatus, to: RequestStatus) => TRANSITIONS[from]?.includes(to) ?? false;

export function buildMissingContentRequest(args: { editionId: string; sectionId: string | null; storyId: string | null; headline: string; missing: { field: string; why: string }[]; approverSlackIds?: readonly string[] }) {
  const fields = args.missing.map((m) => ({ field: m.field, why: m.why }));
  const lines = fields.map((f) => `• ${f.field.replace(/_/g, " ")}: ${f.why}`).join("\n");
  return {
    edition_id: args.editionId, section_id: args.sectionId, story_id: args.storyId,
    request_description: `More information needed for "${args.headline.slice(0, 80)}":\n${lines}`,
    fields_needed: fields,
    requested_from: (args.approverSlackIds ?? APPROVER_SLACK_IDS).join(","),
    request_status: "pending" as const,
    /** DRAFT ONLY. Posting this to Slack is not implemented and needs explicit owner permission. */
    draft_message: `Missing information for the newsletter story "${args.headline.slice(0, 80)}":\n${lines}\nReply in this thread with the details, or say "no updates".`,
  };
}

// ───────────────────────────── publishing ─────────────────────────────
export type PublishEdition = { id: string; slug: string; status: string };
export type PublishCheck = {
  edition: PublishEdition; actor: Actor | null; publishingEnabled: boolean; currentHash: string; currentVersion?: number | null;
  editionApprovals: readonly ApprovalRecord[]; invalidations: readonly Invalidation[]; now: Date; confirmSlug: string;
};

export function canPublish(c: PublishCheck): Allowed | Denied {
  if (!c.publishingEnabled) return deny("PUBLISHING_DISABLED", "Publishing is disabled (FEATURE_PUBLISHING is not 1).");
  if (PROTECTED_EDITION_SLUGS.includes(c.edition.slug)) return deny("PROTECTED_EDITION", "This edition is protected and cannot be published or changed by this workflow.");
  if (!c.actor) return deny("NOT_SIGNED_IN", "Sign in as an admin.");
  if (c.actor.role !== "admin") return deny("NOT_FULL_ADMIN", "Only full admins can publish.");
  if (c.confirmSlug !== c.edition.slug) return deny("CONFIRMATION_MISMATCH", "Type the edition slug exactly to confirm publishing.");
  if (c.edition.status !== "approved") return deny("NOT_APPROVED", `Edition status is "${c.edition.status}"; it must be approved first.`);
  const valid = c.editionApprovals.filter((a) => a.action === "approved" && approvalState(a, c.currentHash, c.invalidations, c.now, c.currentVersion) === "valid");
  if (!valid.length) return deny("APPROVAL_NOT_CURRENT", "No valid approval matches the current content (it may have changed or expired). Approve again.");
  return { ok: true };
}

/** Rollback withdraws the most recently published edition that is not protected; earlier published editions stay live. */
export function pickWithdrawTarget(published: readonly { edition_id: string; slug: string; published_at: string | null }[]): { id: string } | Denied {
  const live = published.filter((e) => !PROTECTED_EDITION_SLUGS.includes(e.slug)).sort((a, b) => ((a.published_at ?? "") < (b.published_at ?? "") ? 1 : -1));
  if (!live.length) return deny("NOTHING_TO_ROLL_BACK", "No published edition can be rolled back (the protected seed edition cannot).");
  return { id: live[0].edition_id };
}

export function canRollback(args: { actor: Actor | null; publishingEnabled: boolean }): Allowed | Denied {
  if (!args.publishingEnabled) return deny("PUBLISHING_DISABLED", "Publishing is disabled (FEATURE_PUBLISHING is not 1).");
  if (!args.actor) return deny("NOT_SIGNED_IN", "Sign in as an admin.");
  if (args.actor.role !== "admin") return deny("NOT_FULL_ADMIN", "Only full admins can roll back.");
  return { ok: true };
}

/** Story edits are blocked on protected editions and on published ones. */
export function canEditStory(args: { actor: Actor | null; editionSlug: string; editionStatus: string }): Allowed | Denied {
  if (!args.actor) return deny("NOT_SIGNED_IN", "Sign in as an admin.");
  if (PROTECTED_EDITION_SLUGS.includes(args.editionSlug)) return deny("PROTECTED_EDITION", "This edition is protected and read-only here.");
  if (args.editionStatus === "published" || args.editionStatus === "archived") return deny("EDITION_LOCKED", "Published and archived editions cannot be edited.");
  return { ok: true };
}
