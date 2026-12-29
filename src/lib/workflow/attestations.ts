import type { SupabaseClient } from "@supabase/supabase-js";
import type { AdminProfile } from "../admin/auth.ts";
import type { Result } from "./service.ts";

/**
 * Dashboard data and privileged actions for consent attestations and ambiguous-send reconciliation (Phase 5, Step 3).
 * Everything runs with the SIGNED-IN admin's session, so RLS and the database functions decide; this layer never uses the service role.
 * Functions and tables come from the PROPOSED migrations 3f and 3g: until they are applied every loader reports `available: false`.
 * Nothing here posts to Slack, calls an AI, approves or publishes anything.
 */
const missing = (e: { message?: string; code?: string } | null | undefined) =>
  !!e && (e.code === "42703" || e.code === "42P01" || e.code === "42883" || e.code === "PGRST202" || e.code === "PGRST204" || e.code === "PGRST205" || /relation|schema cache|does not exist|could not find/i.test(e.message ?? ""));
export const NEEDS_3G = "Consent controls need the proposed database migrations 3f and 3g, which have not been applied yet.";
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const SLACK_TS = /^[0-9]{10}\.[0-9]{6}$/;

export const KIND_LABEL: Record<string, string> = { student_consent: "Student consent", mentor_consent: "Mentor consent", photo_clearance: "Photo clearance" };
export const SCOPES = [
  { value: "name_only", label: "Name only (no quotations)" },
  { value: "name_and_quote", label: "Name and the quotations in the story" },
  { value: "full_story", label: "The whole story" },
] as const;
export const USES = [
  { value: "newsletter", label: "The newsletter only" },
  { value: "newsletter_and_social", label: "The newsletter and school social channels" },
] as const;
export const REASON_TEXT: Record<string, string> = {
  person_not_found: "the person's name is no longer in the story text",
  attribution_changed: "how the person is described has changed",
  story_type_changed: "the story type changed",
  quote_added: "a quotation was added to a story attested for the name only",
  quote_changed: "a quotation was added or changed",
  quotes_unclear: "the quotations cannot be read reliably (unbalanced or unfamiliar quotation marks), so a person must check them",
  identity_unclear: "who the record covers cannot be determined from what was saved, so a person must check it",
  scope_unclear: "the scope or intended use of the record cannot be determined, so a person must check it",
  photo_replaced: "the photograph was replaced or removed",
  media_not_cleared: "the photograph's media file is no longer marked as cleared",
  story_removed: "the story was removed",
  legacy_unbound: "recorded before consent binding existed, so it is not tied to the story's content",
};
export const STATE_LABEL: Record<string, string> = { valid: "Valid", missing: "Missing", revoked: "Revoked", requires_review: "Requires review" };

export type ReportRow = {
  story_id: string; headline: string; story_type: string; editorial_status: string; kind: string; state: "valid" | "missing" | "revoked" | "requires_review"; reasons: string[];
  attestation_id: string | null; scope: string | null; publication_use: string | null; person_label: string | null; attribution: string | null; version_no: number | null; bound_hash: string | null;
  attested_at: string | null; attested_by: string | null; evidence_note: string | null; revoked_at: string | null; revoked_by: string | null; revoked_reason: string | null;
  bound_image_path: string | null; image_path: string | null;
};
export type EventRow = { id: string; attestation_id: string; story_id: string; event: string; actor_admin_id: string | null; actor: string | null; reasons: string[]; created_at: string };

export type ConsentView = { available: boolean; rows: ReportRow[]; events: EventRow[] };
export async function loadConsent(sb: SupabaseClient, editionId: string): Promise<ConsentView> {
  const rep = await sb.rpc("edition_attestation_report", { p_edition: editionId });
  if (rep.error) return { available: false, rows: [], events: [] };
  const [ev, adm] = await Promise.all([
    sb.from("attestation_events").select("id,attestation_id,story_id,event,actor_admin_id,reasons,created_at").eq("edition_id", editionId).order("created_at", { ascending: false }).limit(200),
    sb.from("admin_users").select("id,name"),
  ]);
  const names = new Map(((adm.data ?? []) as { id: string; name: string }[]).map((a) => [a.id, a.name]));
  const events = ev.error ? [] : ((ev.data ?? []) as Omit<EventRow, "actor">[]).map((e) => ({ ...e, actor: e.actor_admin_id ? names.get(e.actor_admin_id) ?? "an admin" : null }));
  return { available: true, rows: (rep.data ?? []) as ReportRow[], events };
}

// ───────────────────────────── reconciliation ─────────────────────────────
const UNKNOWN_OUTCOME = ["ambiguous_send", "network_error", "invalid_response", "server_error"];
export const ERROR_TEXT: Record<string, string> = {
  ambiguous_send: "Slack may have received the message, but the answer was lost",
  network_error: "the connection failed while sending, so the result is unknown",
  invalid_response: "Slack's answer could not be read, so the result is unknown",
  server_error: "Slack reported a server error, so the result is unknown",
};
export type OutboxRow = { id: string; digest_id: string; channel_id: string; thread_ts: string; body: string; status: string; attempts: number; last_error_code: string | null; claimed_at: string | null; slack_ts: string | null; created_at: string; reconcilable: boolean; requeued: boolean };
export type ReconRow = { id: string; outbox_id: string; action: string; actor_kind: string; actor_admin_id: string | null; actor: string | null; slack_ts: string | null; previous_error_code: string | null; note: string | null; created_at: string };
export type NotificationView = { available: boolean; unknown: OutboxRow[]; history: ReconRow[]; digests: Record<string, { digest_id: string; root_ts: string }> };

export async function loadNotifications(sb: SupabaseClient, editionId: string): Promise<NotificationView> {
  const dg = await sb.from("slack_digests").select("digest_id,root_ts").eq("edition_id", editionId);
  const digests = Object.fromEntries(((dg.data ?? []) as { digest_id: string; root_ts: string }[]).map((d) => [d.digest_id, d]));
  const ids = Object.keys(digests);
  if (!ids.length) return { available: true, unknown: [], history: [], digests };
  const [ob, adm] = await Promise.all([
    sb.from("slack_outbox").select("id,digest_id,channel_id,thread_ts,body,status,attempts,last_error_code,claimed_at,slack_ts,created_at").in("digest_id", ids).order("created_at", { ascending: false }),
    sb.from("admin_users").select("id,name"),
  ]);
  if (ob.error) return { available: !missing(ob.error) ? true : false, unknown: [], history: [], digests };
  const rows = (ob.data ?? []) as Omit<OutboxRow, "reconcilable" | "requeued">[];
  const outIds = rows.map((r) => r.id);
  const rc = outIds.length ? await sb.from("outbox_reconciliations").select("id,outbox_id,action,actor_kind,actor_admin_id,slack_ts,previous_error_code,note,created_at").in("outbox_id", outIds).order("created_at", { ascending: false }) : { data: [], error: null };
  if (rc.error) return { available: false, unknown: [], history: [], digests };
  const names = new Map(((adm.data ?? []) as { id: string; name: string }[]).map((a) => [a.id, a.name]));
  const history = ((rc.data ?? []) as Omit<ReconRow, "actor">[]).map((r) => ({ ...r, actor: r.actor_admin_id ? names.get(r.actor_admin_id) ?? "an admin" : r.actor_kind === "service" ? "the service" : null }));
  const requeued = new Set(history.filter((h) => h.action === "confirmed_not_delivered").map((h) => h.outbox_id));
  const unknown = rows.filter((r) => r.status === "failed" && !r.slack_ts && !!r.last_error_code && UNKNOWN_OUTCOME.includes(r.last_error_code))
    .map((r) => ({ ...r, reconcilable: true, requeued: requeued.has(r.id) }));
  return { available: true, unknown, history, digests };
}

// ───────────────────────────── blockers panel ─────────────────────────────
export type BlockerPanel = { blockers: string[]; unresolvedRequests: number; ambiguous: number; consent: { missing: number; revoked: number; requiresReview: number }; canApprove: boolean; canPublish: boolean; reasons: string[] };
/** Everything that stops an edition being approved or published, from the database's own blocker list plus the counts shown on the consent and notification tabs. */
export function blockerPanel(args: { dbBlockers: string[]; consent: ReportRow[]; unresolvedRequests: number; ambiguous: number; status: string; approvalsEnabled?: boolean | null; publishingEnabled?: boolean | null; sample?: boolean }): BlockerPanel {
  const c = { missing: 0, revoked: 0, requiresReview: 0 };
  for (const r of args.consent) { if (r.state === "missing") c.missing++; else if (r.state === "revoked") c.revoked++; else if (r.state === "requires_review") c.requiresReview++; }
  const reasons = [...args.dbBlockers];
  if (args.ambiguous > 0) reasons.push(`${args.ambiguous} notification(s) have an unknown outcome and need a person to confirm what happened in Slack.`);
  const canApprove = reasons.length === 0 && args.approvalsEnabled !== false;
  if (args.approvalsEnabled === false) reasons.push("Approvals are switched off in the database (the owner switches them on).");
  if (args.sample) reasons.push("This is a sample edition: it can never be published.");
  if (args.publishingEnabled === false) reasons.push("Publishing is switched off in the database (the owner switches it on).");
  if (args.status !== "approved") reasons.push("The edition must be approved before it can be published.");
  const canPublish = reasons.length === 0;
  return { blockers: args.dbBlockers, unresolvedRequests: args.unresolvedRequests, ambiguous: args.ambiguous, consent: c, canApprove, canPublish, reasons };
}

// ───────────────────────────── privileged actions ─────────────────────────────
const FRIENDLY: [RegExp, string][] = [
  [/only a signed-in admin/i, "Only full admins can record, replace or revoke consent, or reconcile notifications."],
  [/too narrow/i, "The story contains a quotation, so Name only is too narrow. Choose Name and the quotations, or The whole story."],
  [/unbalanced/i, "The quotation marks in the story are unbalanced, so its quotations cannot be read reliably. Fix the story text first."],
  [/does not contain that name/i, "The story text does not contain that name. Enter the name exactly as it is written in the story."],
  [/does not contain that attribution/i, "The story text does not contain that description. Enter it exactly as it is written in the story."],
  [/attribution .* required/i, "Enter how the person is described in the story (for example: second year BBA student)."],
  [/plain name/i, "Enter the person's name as a plain name of 2 to 80 characters."],
  [/no photograph/i, "This story has no photograph to clear."],
  [/student consent is recorded on a student story|mentor consent is recorded on a mentor story/i, "That kind of consent does not match the story type."],
  [/protected seed/i, "The protected seed edition cannot be changed."],
  [/read-only|published/i, "This edition is published or archived and cannot change."],
  [/only an active attestation/i, "Only a current attestation can be replaced."],
  [/already revoked/i, "This attestation is already revoked."],
  [/reason is required/i, "Enter a reason."],
  [/violates check constraint/i, "The evidence note must be 5 to 300 characters of plain text with no markup, email addresses or long numbers."],
  [/say what you checked/i, "Say what you checked in Slack (at least 5 characters) before requeueing."],
  [/already requeued once/i, "This message was already requeued once. If it failed again, cancel the request instead of sending a third time."],
  [/used all its attempts/i, "This message has used all its attempts. Cancel the request instead."],
  [/timestamp like/i, "Enter the Slack timestamp as shown in Slack, for example 1800000001.000100."],
  [/after the digest root|older than the send attempt|in the future/i, "That timestamp does not fit this message (it must be a reply in this digest's thread, after the send attempt, and not in the future)."],
  [/already linked/i, "That Slack message is already linked to another notification."],
  [/unknown outcome/i, "This notification was already reconciled or is not waiting for a decision."],
];
const friendly = (e: { message?: string; code?: string }) => (missing(e) ? NEEDS_3G : FRIENDLY.find(([re]) => re.test(e.message ?? ""))?.[1] ?? "That could not be completed. Nothing was changed.");
export function canRecordConsent(admin: AdminProfile | null): Result {
  if (!admin) return { ok: false, error: "Sign in as an admin." };
  if (admin.role !== "admin") return { ok: false, error: "Only full admins can record, replace or revoke consent, or reconcile notifications." };
  return { ok: true, message: "" };
}
const scopeOk = (s: string) => SCOPES.some((x) => x.value === s) || s === "photo";
const usageOk = (s: string) => USES.some((x) => x.value === s);
const clean = (s: string) => s.replace(/\s+/g, " ").trim();

export type AttestInput = { storyId: string; kind: string; scope: string; use: string; person: string; attribution: string; evidence: string };
function checkInput(i: AttestInput): string | null {
  if (!UUID.test(i.storyId)) return "Story not found.";
  if (!KIND_LABEL[i.kind]) return "Choose what is being attested.";
  if ((i.kind === "photo_clearance") !== (i.scope === "photo") || !scopeOk(i.scope)) return "Choose a scope that fits (photo clearance covers the photograph only).";
  if (!usageOk(i.use)) return "Choose where the story will be used.";
  if (clean(i.person).length < 2) return "Enter the person's name (or, for a photo, who or what is pictured).";
  if (i.kind !== "photo_clearance" && clean(i.attribution).length < 3) return "Enter how the person is described in the story.";
  if (clean(i.evidence).length < 5) return "Add an evidence note (5 or more characters) saying where the consent is recorded.";
  return null;
}

export async function attestConsent(sb: SupabaseClient, admin: AdminProfile, i: AttestInput): Promise<Result> {
  const gate = canRecordConsent(admin); if (!gate.ok) return gate;
  const bad = checkInput(i); if (bad) return { ok: false, error: bad };
  const { data, error } = await sb.rpc("attest_consent", { p_story: i.storyId, p_kind: i.kind, p_scope: i.scope, p_use: i.use, p_person: clean(i.person), p_attribution: i.kind === "photo_clearance" ? null : clean(i.attribution), p_evidence: clean(i.evidence) });
  if (error) return { ok: false, error: friendly(error) };
  const r = data as { result?: string } | null;
  if (r?.result === "attested") return { ok: true, message: `${KIND_LABEL[i.kind]} recorded. It is tied to the person, how they are described, the quotations and the photograph as they are now. Nothing was approved or published.` };
  if (r?.result === "already_attested") return { ok: false, error: "There is already a current attestation of this kind for this story. Replace or revoke it instead." };
  return { ok: false, error: "That could not be completed. Nothing was changed." };
}
export async function reattestConsent(sb: SupabaseClient, admin: AdminProfile, attestationId: string, i: Omit<AttestInput, "storyId" | "kind">): Promise<Result> {
  const gate = canRecordConsent(admin); if (!gate.ok) return gate;
  if (!UUID.test(attestationId)) return { ok: false, error: "Attestation not found." };
  const bad = checkInput({ ...i, storyId: "00000000-0000-0000-0000-000000000000", kind: i.scope === "photo" ? "photo_clearance" : "student_consent" }); if (bad) return { ok: false, error: bad };
  const { data, error } = await sb.rpc("reattest_consent", { p_id: attestationId, p_scope: i.scope, p_use: i.use, p_person: clean(i.person), p_attribution: i.scope === "photo" ? null : clean(i.attribution), p_evidence: clean(i.evidence) });
  if (error) return { ok: false, error: friendly(error) };
  const r = data as { result?: string; version_no?: number } | null;
  if (r?.result === "reattested") return { ok: true, message: `Attestation replaced (version ${r.version_no}). The earlier one is kept in the history as revoked. Any earlier approval of the edition was withdrawn; approval is required again.` };
  return { ok: false, error: "That could not be completed. Nothing was changed." };
}
export async function revokeConsent(sb: SupabaseClient, admin: AdminProfile, attestationId: string, reason: string): Promise<Result> {
  const gate = canRecordConsent(admin); if (!gate.ok) return gate;
  if (!UUID.test(attestationId)) return { ok: false, error: "Attestation not found." };
  if (clean(reason).length < 3) return { ok: false, error: "Enter a reason." };
  const { data, error } = await sb.rpc("revoke_attestation", { p_id: attestationId, p_reason: clean(reason) });
  if (error) return { ok: false, error: friendly(error) };
  return (data as { result?: string } | null)?.result === "revoked"
    ? { ok: true, message: "Attestation revoked. Any approval of the edition was withdrawn, and the edition cannot be approved or published until consent is recorded again." }
    : { ok: false, error: "That could not be completed. Nothing was changed." };
}

export async function reconcileNotification(sb: SupabaseClient, admin: AdminProfile, outboxId: string, delivered: boolean, slackTs: string, note: string): Promise<Result> {
  const gate = canRecordConsent(admin); if (!gate.ok) return gate;
  if (!UUID.test(outboxId)) return { ok: false, error: "Notification not found." };
  if (delivered && !SLACK_TS.test(slackTs.trim())) return { ok: false, error: "Enter the Slack timestamp as shown in Slack, for example 1800000001.000100." };
  if (!delivered && clean(note).length < 5) return { ok: false, error: "Say what you checked in Slack (at least 5 characters) before requeueing." };
  const { data, error } = await sb.rpc("reconcile_outbox", { p_id: outboxId, p_delivered: delivered, p_slack_ts: delivered ? slackTs.trim() : null, p_note: clean(note) || null });
  if (error) return { ok: false, error: friendly(error) };
  const r = (data as { result?: string } | null)?.result;
  if (r === "delivered_recorded") return { ok: true, message: "Recorded as delivered. Nothing was sent again." };
  if (r === "requeued") return { ok: true, message: "Requeued once. The sender will try again at its next run; if it fails again this message cannot be requeued a second time." };
  return { ok: false, error: "That could not be completed. Nothing was changed." };
}

// ───────────────────────────── one call for every screen that shows blockers ─────────────────────────────
export type EditionPanel = { panel: BlockerPanel; consent: ConsentView; notifications: NotificationView; counts: { consentIssues: number; ambiguous: number }; dbBlockers: boolean };
export async function loadEditionPanel(sb: SupabaseClient, a: { editionId: string; status: string; year: number; fallbackBlockers: string[]; requests: { request_status: string }[] }): Promise<EditionPanel> {
  const [consent, notifications, bl, gates] = await Promise.all([
    loadConsent(sb, a.editionId), loadNotifications(sb, a.editionId),
    sb.rpc("edition_blockers", { p_edition: a.editionId }),
    sb.from("automation_settings").select("approvals_enabled,publishing_enabled").eq("id", 1).maybeSingle(),
  ]);
  const dbBlockers = !bl.error && Array.isArray(bl.data);
  const g = gates.error ? null : (gates.data as { approvals_enabled?: boolean; publishing_enabled?: boolean } | null);
  const unresolved = a.requests.filter((r) => ["pending", "sent", "responded", "expired"].includes(r.request_status)).length;
  const panel = blockerPanel({
    dbBlockers: dbBlockers ? (bl.data as string[]) : a.fallbackBlockers, consent: consent.rows, unresolvedRequests: unresolved, ambiguous: notifications.unknown.length, status: a.status,
    approvalsEnabled: g?.approvals_enabled ?? null, publishingEnabled: g?.publishing_enabled ?? null, sample: a.year >= 2090,
  });
  return { panel, consent, notifications, dbBlockers, counts: { consentIssues: consent.rows.filter((r) => r.state !== "valid").length, ambiguous: notifications.unknown.length } };
}

/** Every tab badge for screens that do not load the full panel (the revision review page). Never throws. */
export async function loadNavCounts(sb: SupabaseClient, editionId: string): Promise<{ openRequests: number; pendingProposals: number; consentIssues: number; ambiguous: number }> {
  try {
    const [consent, n, req, rev] = await Promise.all([
      loadConsent(sb, editionId), loadNotifications(sb, editionId),
      sb.from("missing_content_requests").select("id").eq("edition_id", editionId).in("request_status", ["pending", "sent", "responded", "expired"]),
      sb.from("story_revisions").select("id").eq("edition_id", editionId).eq("status", "proposed"),
    ]);
    return { openRequests: req.error ? 0 : (req.data ?? []).length, pendingProposals: rev.error ? 0 : (rev.data ?? []).length, consentIssues: consent.rows.filter((r) => r.state !== "valid").length, ambiguous: n.unknown.length };
  } catch { return { openRequests: 0, pendingProposals: 0, consentIssues: 0, ambiguous: 0 }; }
}
