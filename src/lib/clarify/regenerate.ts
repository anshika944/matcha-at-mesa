/**
 * Proposal-first regeneration. For each story that has newly accepted clarification answers, build a REVISED DRAFT PROPOSAL and store it
 * beside the story. This module never edits a story, never approves anything and never publishes. Only a signed-in admin can turn a
 * proposal into the live draft (accept_revision), field by field.
 *
 * The proposal is generated from the ORIGINAL sources plus the approver's answers, through the same processItem() as the first draft, so
 * the same privacy exclusions and traceability checks apply to every word. It is never generated from the admin's edited text, which is
 * why an admin's own edits cannot be "learned over" or lost: they stay in the story until the admin chooses to accept a field.
 */
import { processItem, type Provider, type SourceInput } from "../ai/newsletter-ai.ts";
import { toDraftPayload, toItemInput } from "../pipeline/pipeline.ts";
import { FIELD_LABEL } from "../notify/messages.ts";

export type RegenWork = {
  story_id: string; input_key: string; response_ids: string[]; base_hash: string; revision_count: number; item_ref: string | null;
  parsed: unknown; answers: { field: string; value: string }[];
};
export type ProposalPayload = {
  story_id: string; base_hash: string; response_ids: string[]; provider: string; headline: string; short_description: string; full_content: string | null;
  external_url: string | null; missing: unknown[]; warnings: string[];
};
export interface RegenStore {
  listWork(limit: number): Promise<RegenWork[]>;
  createProposal(p: ProposalPayload): Promise<{ result: string; reason?: string; revision_no?: number }>;
  recordFailure(storyId: string, responseIds: string[], code: string): Promise<{ result: string }>;
}
export type RegenReport = { dryRun: boolean; candidates: number; proposed: number; failed: Record<string, number>; skipped: Record<string, number> };

/** The approver's answers become one extra, clearly labelled source so the usual traceability checks can verify the new wording. */
export function clarificationSource(answers: readonly { field: string; value: string }[]): SourceInput {
  const get = (f: string) => answers.find((a) => a.field === f)?.value ?? null;
  const text = "Details supplied by an authorised approver. " + answers.map((a) => `${FIELD_LABEL[a.field] ?? "detail"}: ${a.value}.`).join(" ");
  // kind "web_press" is the only source kind that carries publisher / link / date metadata into the missing-information rules.
  return { id: "c1", kind: "web_press", text, url: get("link"), publisher: get("publisher"), date: get("publication_date") };
}

export const safeCode = (s: string) => s.toLowerCase().replace(/[^a-z0-9_:,.-]+/g, "_").slice(0, 80) || "unknown";

export async function runRegeneration(o: { store: RegenStore; provider: Provider; dryRun: boolean; limit?: number }): Promise<RegenReport> {
  const work = await o.store.listWork(o.limit ?? 5);
  const rep: RegenReport = { dryRun: o.dryRun, candidates: work.length, proposed: 0, failed: {}, skipped: {} };
  const bump = (m: Record<string, number>, k: string) => { m[k] = (m[k] ?? 0) + 1; };
  if (o.dryRun) return rep;                                                           // a dry run reads the work list and calls no model
  for (const w of work) {
    const fail = async (code: string) => { bump(rep.failed, code); await o.store.recordFailure(w.story_id, w.response_ids, safeCode(code)).catch(() => undefined); };
    if (!w.parsed || typeof w.parsed !== "object") { await fail("no_source_item"); continue; }
    const base = toItemInput(w.parsed as Parameters<typeof toItemInput>[0]);
    const input = { ...base, sources: [...base.sources, clarificationSource(w.answers)] };
    let processed;
    try { processed = await processItem(o.provider, input); } catch { await fail("provider_error"); continue; }
    if (processed.status === "excluded_privacy") { await fail(`excluded_privacy:${processed.reasons.join(",")}`); continue; }
    if (processed.status === "excluded_irrelevant") { await fail("excluded_irrelevant"); continue; }
    if (processed.status === "ai_error" || !processed.draft) { await fail(processed.reasons.join(",") || "ai_error"); continue; }
    const d = toDraftPayload(input, processed, null);
    const r = await o.store.createProposal({
      story_id: w.story_id, base_hash: w.base_hash, response_ids: w.response_ids, provider: processed.provider,
      headline: d.headline ?? "", short_description: d.short_description ?? "", full_content: d.full_content ?? null, external_url: d.external_url ?? null,
      missing: d.missing_info ?? [], warnings: processed.warnings.slice(0, 20),
    });
    if (r.result === "proposed") rep.proposed++; else bump(rep.skipped, r.reason ?? r.result);
  }
  return rep;
}
