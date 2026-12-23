import type { SupabaseClient } from "@supabase/supabase-js";
import type { AdminProfile } from "../admin/auth.ts";
import { PROTECTED_EDITION_SLUGS } from "./editorial.ts";
import { REVISION_FIELDS, explainRevision, fieldViews, type FieldView, type MissingItem, type RevisionField } from "./revision-diff.ts";
import type { Result } from "./service.ts";

/**
 * Dashboard data and privileged actions for clarifications and revision proposals (Phase 3).
 * Everything runs with the SIGNED-IN admin's session, so RLS and the database functions decide; this layer never uses the service role.
 * Tables and functions come from the PROPOSED migration 3e: until it is applied, every loader reports `available: false` instead of failing.
 */
const missing = (e: { message?: string; code?: string } | null | undefined) =>
  !!e && (e.code === "42703" || e.code === "42P01" || e.code === "42883" || e.code === "PGRST202" || e.code === "PGRST204" || e.code === "PGRST205" || /relation|schema cache|does not exist|could not find/i.test(e.message ?? ""));
export const NEEDS_3E = "Revision review needs the proposed database migration 3e, which has not been applied yet.";
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type RevisionRow = {
  id: string; story_id: string; edition_id: string; revision_no: number | null; status: "proposed" | "accepted" | "discarded" | "superseded" | "failed"; input_key: string;
  response_ids: string[]; provider: string | null; proposed_headline: string | null; proposed_short_description: string | null; proposed_full_content: string | null;
  proposed_external_url: string | null; proposed_missing: MissingItem[]; warnings: unknown; failure_code: string | null; applied_fields: string[]; applied_before: Record<string, string | null> | null;
  decided_by: string | null; decided_at: string | null; decision_reason: string | null; created_at: string;
};
export type ResponseRow = { id: string; request_id: string; story_id: string | null; field: string; value: string; slack_user_id: string; message_ts: string; created_at: string };
export type AuditRow = { id: string; slack_user_id: string; outcome: "accepted" | "ignored"; reason: string; item_ref: string | null; field: string | null; created_at: string; message_ts: string };
export type AdminAuditRow = { id: string; admin_id: string | null; action: string; story_id: string | null; revision_id: string | null; detail: Record<string, unknown>; created_at: string };
export type RequestRow = {
  id: string; story_id: string | null; digest_item_ref: string | null; request_status: string; fields_needed: { field: string; why?: string }[]; request_description: string;
  created_at: string; responded_at: string | null; resolved_at: string | null; resolution_note: string | null; outbox_id: string | null;
};

/** Facts only a person can confirm. A chat reply never satisfies these (the database refuses them too). */
export const DASHBOARD_ONLY = ["student_consent", "photo_clearance", "mentor_consent"] as const;
export const isDashboardOnly = (f: string) => (DASHBOARD_ONLY as readonly string[]).includes(f);
export const FIELD_NAME: Record<string, string> = {
  publisher: "Publisher", link: "Link to the article", publication_date: "Publication date", date_or_timeframe: "Date or timeframe", role_and_company: "Role and company",
  student_consent: "Student consent", photo_clearance: "Photo clearance", mentor_consent: "Mentor consent",
};

export type StoryLite = { id: string; edition_id: string; section_id: string; headline: string; short_description: string | null; full_content: string | null; external_url: string | null;
  content_origin: string; editorial_status: string; ai_original: unknown; missing_info: unknown; updated_at: string; deleted_at: string | null };

const STORY_COLS = "id,edition_id,section_id,headline,short_description,full_content,external_url,content_origin,editorial_status,ai_original,missing_info,updated_at,deleted_at";

// ───────────────────────────── overview ─────────────────────────────
export type Overview = {
  perSection: Record<string, number>; total: number; approved: number; rejected: number; unresolved: number;
  requests: Record<string, number>; openRequests: number; responses: number; pendingProposals: number; available: boolean;
};
export function summarise(args: {
  stories: { section_key: string; editorial_status: string; deleted_at: string | null }[]; requests: { request_status: string }[]; responses: number; proposed: number; available: boolean;
}): Overview {
  const live = args.stories.filter((s) => !s.deleted_at);
  const perSection: Record<string, number> = { news: 0, inside: 0, students: 0, mentors: 0 };
  for (const s of live) perSection[s.section_key] = (perSection[s.section_key] ?? 0) + 1;
  const approved = live.filter((s) => s.editorial_status === "approved" || s.editorial_status === "published").length;
  const rejected = live.filter((s) => s.editorial_status === "rejected").length;
  const requests: Record<string, number> = {};
  for (const r of args.requests) requests[r.request_status] = (requests[r.request_status] ?? 0) + 1;
  return { perSection, total: live.length, approved, rejected, unresolved: live.length - approved - rejected, requests,
    openRequests: ["pending", "sent", "responded", "expired"].reduce((n, k) => n + (requests[k] ?? 0), 0), responses: args.responses, pendingProposals: args.proposed, available: args.available };
}

export async function loadOverview(sb: SupabaseClient, editionId: string, stories: { id: string; section_id: string; editorial_status: string; deleted_at: string | null }[],
  sections: { id: string; section_key: string }[], requests: { request_status: string }[]): Promise<Overview> {
  const key = new Map(sections.map((s) => [s.id, s.section_key]));
  const ids = stories.map((s) => s.id);
  const [rev, resp] = await Promise.all([
    sb.from("story_revisions").select("id").eq("edition_id", editionId).eq("status", "proposed"),
    ids.length ? sb.from("request_responses").select("id").in("story_id", ids) : Promise.resolve({ data: [] as unknown[], error: null }),
  ]);
  const available = !missing(rev.error) && !missing((resp as { error: unknown }).error as never);
  return summarise({ stories: stories.map((s) => ({ section_key: key.get(s.section_id) ?? "news", editorial_status: s.editorial_status, deleted_at: s.deleted_at })), requests,
    responses: available ? ((resp.data ?? []) as unknown[]).length : 0, proposed: available ? ((rev.data ?? []) as unknown[]).length : 0, available });
}

// ───────────────────────────── clarifications ─────────────────────────────
export type ClarificationView = { available: boolean; requests: (RequestRow & { headline: string | null; answered: Record<string, ResponseRow>; waiting: string[]; dashboardOnly: string[] })[]; audit: AuditRow[] };

export async function loadClarifications(sb: SupabaseClient, editionId: string): Promise<ClarificationView> {
  const [reqs, stories] = await Promise.all([
    sb.from("missing_content_requests").select("id,story_id,digest_item_ref,request_status,fields_needed,request_description,created_at,responded_at,resolved_at,resolution_note,outbox_id").eq("edition_id", editionId).order("created_at", { ascending: false }),
    sb.from("newsletter_stories").select("id,headline").eq("edition_id", editionId),
  ]);
  const rows = (reqs.data ?? []) as unknown as RequestRow[];
  const heads = new Map(((stories.data ?? []) as { id: string; headline: string }[]).map((s) => [s.id, s.headline]));
  const ids = rows.map((r) => r.id);
  const [resp, aud] = await Promise.all([
    ids.length ? sb.from("request_responses").select("id,request_id,story_id,field,value,slack_user_id,message_ts,created_at").in("request_id", ids) : Promise.resolve({ data: [], error: null }),
    sb.from("slack_reply_audit").select("id,slack_user_id,outcome,reason,item_ref,field,created_at,message_ts,digest_id").order("created_at", { ascending: false }).limit(200),
  ]);
  const available = !missing(resp.error) && !missing(aud.error);
  const byReq = new Map<string, Record<string, ResponseRow>>();
  for (const r of (available ? (resp.data ?? []) : []) as ResponseRow[]) (byReq.get(r.request_id) ?? byReq.set(r.request_id, {}).get(r.request_id)!)[r.field] = r;
  const refs = new Set(rows.map((r) => r.digest_item_ref).filter(Boolean));
  return {
    available,
    requests: rows.map((r) => {
      const answered = byReq.get(r.id) ?? {};
      const fields = (r.fields_needed ?? []).map((f) => f.field);
      return { ...r, headline: r.story_id ? heads.get(r.story_id) ?? null : null, answered,
        waiting: fields.filter((f) => !isDashboardOnly(f) && !answered[f]), dashboardOnly: fields.filter(isDashboardOnly) };
    }),
    audit: available ? ((aud.data ?? []) as (AuditRow & { digest_id?: string })[]).filter((a) => !a.item_ref || refs.has(a.item_ref)) : [],
  };
}

// ───────────────────────────── revisions ─────────────────────────────
export type RevisionListItem = RevisionRow & { headline: string; sectionKey: string | null; storyEditedSince: boolean };
export async function loadRevisionList(sb: SupabaseClient, editionId: string): Promise<{ available: boolean; items: RevisionListItem[] }> {
  const [revs, stories, secs] = await Promise.all([
    sb.from("story_revisions").select("*").eq("edition_id", editionId).order("created_at", { ascending: false }),
    sb.from("newsletter_stories").select("id,headline,section_id,updated_at").eq("edition_id", editionId),
    sb.from("newsletter_sections").select("id,section_key").eq("edition_id", editionId),
  ]);
  if (missing(revs.error)) return { available: false, items: [] };
  const sMap = new Map(((stories.data ?? []) as { id: string; headline: string; section_id: string; updated_at: string }[]).map((s) => [s.id, s]));
  const secKey = new Map(((secs.data ?? []) as { id: string; section_key: string }[]).map((s) => [s.id, s.section_key]));
  return { available: true, items: ((revs.data ?? []) as RevisionRow[]).map((r) => {
    const s = sMap.get(r.story_id);
    return { ...r, headline: s?.headline ?? "(story removed)", sectionKey: s ? secKey.get(s.section_id) ?? null : null, storyEditedSince: !!s && r.status === "proposed" && s.updated_at > r.created_at };
  }) };
}

export type RevisionDetail = {
  revision: RevisionRow; story: StoryLite; sectionKey: string | null; edition: { id: string; slug: string; status: string; year: number; title: string };
  fields: FieldView[]; explanation: ReturnType<typeof explainRevision>; current: boolean | null; siblings: { id: string; revision_no: number | null; status: string; created_at: string }[];
  audit: AdminAuditRow[]; protectedEdition: boolean; closed: boolean;
};

export async function loadRevisionDetail(sb: SupabaseClient, slug: string, revisionId: string): Promise<RevisionDetail | null> {
  if (!UUID.test(revisionId)) return null;
  const { data: ed } = await sb.from("newsletter_editions").select("id,slug,status,year,title").eq("slug", slug).maybeSingle();
  if (!ed) return null;
  const { data: rev, error } = await sb.from("story_revisions").select("*").eq("id", revisionId).eq("edition_id", ed.id).maybeSingle();
  if (error || !rev) return null;
  const revision = rev as RevisionRow;
  const [{ data: st }, resp, sibs, cur, aud] = await Promise.all([
    sb.from("newsletter_stories").select(STORY_COLS).eq("id", revision.story_id).maybeSingle(),
    revision.response_ids?.length ? sb.from("request_responses").select("id,request_id,story_id,field,value,slack_user_id,message_ts,created_at").in("id", revision.response_ids) : Promise.resolve({ data: [] }),
    sb.from("story_revisions").select("id,revision_no,status,created_at").eq("story_id", revision.story_id).order("created_at", { ascending: false }),
    revision.status === "proposed" ? sb.rpc("revision_is_current", { p_revision: revision.id }) : Promise.resolve({ data: null, error: null }),
    sb.from("admin_audit_log").select("id,admin_id,action,story_id,revision_id,detail,created_at").eq("story_id", revision.story_id).order("created_at", { ascending: false }),
  ]);
  if (!st) return null;
  const story = st as unknown as StoryLite;
  const { data: sec } = await sb.from("newsletter_sections").select("section_key").eq("id", story.section_id).maybeSingle();
  const answers = ((resp.data ?? []) as ResponseRow[]).map((r) => ({ field: r.field, value: r.value }));
  return {
    revision, story, sectionKey: (sec as { section_key: string } | null)?.section_key ?? null, edition: ed as RevisionDetail["edition"],
    fields: fieldViews(story, revision), current: typeof cur.data === "boolean" ? cur.data : null,
    explanation: explainRevision({ currentMissing: Array.isArray(story.missing_info) ? (story.missing_info as MissingItem[]) : [], proposedMissing: revision.proposed_missing ?? [], answers, warnings: revision.warnings }),
    siblings: (sibs.data ?? []) as RevisionDetail["siblings"], audit: (aud.data ?? []) as AdminAuditRow[],
    protectedEdition: PROTECTED_EDITION_SLUGS.includes(ed.slug), closed: ed.status === "published" || ed.status === "archived",
  };
}

export async function loadEditionAudit(sb: SupabaseClient, editionId: string): Promise<{ available: boolean; rows: AdminAuditRow[] }> {
  const { data, error } = await sb.from("admin_audit_log").select("id,admin_id,action,story_id,revision_id,detail,created_at").eq("edition_id", editionId).order("created_at", { ascending: false }).limit(200);
  return missing(error) ? { available: false, rows: [] } : { available: true, rows: (data ?? []) as AdminAuditRow[] };
}

// ───────────────────────────── privileged actions ─────────────────────────────
const FRIENDLY: [RegExp, string][] = [
  [/only an admin/i, "Only full admins can accept or discard revisions."],
  [/choose which fields/i, "Choose at least one field to accept."],
  [/already (accepted|discarded|superseded)/i, "This revision has already been decided."],
  [/read-only|published/i, "This edition is published or archived and cannot change."],
  [/protected seed/i, "The protected seed edition cannot be changed."],
  [/revision not found/i, "Revision not found."],
  [/would erase the current text/i, "The proposal has no text for a ticked field, so applying it would erase the current text. Untick that field."],
];
const friendly = (e: { message?: string; code?: string }) => (missing(e) ? NEEDS_3E : FRIENDLY.find(([re]) => re.test(e.message ?? ""))?.[1] ?? "That could not be completed. Nothing was changed.");

/** Server-side gate. The database checks the same thing again (accept_revision is_full_admin()), so this is defence in depth, not the only check. */
export function canDecideRevisions(admin: AdminProfile | null): Result {
  if (!admin) return { ok: false, error: "Sign in as an admin." };
  if (admin.role !== "admin") return { ok: false, error: "Only full admins can accept or discard revisions." };
  return { ok: true, message: "" };
}

export function normaliseFields(input: unknown): RevisionField[] {
  const list = Array.isArray(input) ? input : [];
  return REVISION_FIELDS.filter((f) => list.includes(f));
}

export async function acceptRevision(sb: SupabaseClient, admin: AdminProfile, revisionId: string, fields: RevisionField[]): Promise<Result> {
  const gate = canDecideRevisions(admin); if (!gate.ok) return gate;
  if (!UUID.test(revisionId)) return { ok: false, error: "Revision not found." };
  if (!fields.length) return { ok: false, error: "Choose at least one field to accept." };
  const { data, error } = await sb.rpc("accept_revision", { p_revision: revisionId, p_fields: fields });
  if (error) return { ok: false, error: friendly(error) };
  const r = data as { result?: string; reason?: string } | null;
  if (r?.result === "accepted") return { ok: true, message: `Accepted: ${fields.join(", ")}. The story changed, so any earlier approval no longer applies and approval is required again. Nothing was published.` };
  if (r?.result === "stale") return { ok: false, error: "The story was edited after this proposal was made, so it was NOT applied and your edits are untouched. The proposal is now superseded." };
  return { ok: false, error: "That could not be completed. Nothing was changed." };
}

export async function discardRevision(sb: SupabaseClient, admin: AdminProfile, revisionId: string, reason: string): Promise<Result> {
  const gate = canDecideRevisions(admin); if (!gate.ok) return gate;
  if (!UUID.test(revisionId)) return { ok: false, error: "Revision not found." };
  const { data, error } = await sb.rpc("discard_revision", { p_revision: revisionId, p_reason: reason.trim().slice(0, 200) || null });
  if (error) return { ok: false, error: friendly(error) };
  return (data as { result?: string } | null)?.result === "discarded" ? { ok: true, message: "Proposal discarded. The story was not changed, and the proposal stays in the history." } : { ok: false, error: "That could not be completed. Nothing was changed." };
}
