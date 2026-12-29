/**
 * Carries out an approver's "Needs changes" note. The new text is made from the original messages, the current draft and the note, through
 * the same processItem() as the first draft, so the same privacy and traceability checks apply. The result needs a new approval; the
 * database keeps the old text and refuses the change if somebody edited the story in the meantime.
 */
import { detectMissingInfo, processItem, type ItemInput, type Provider, type SectionKey } from "../ai/newsletter-ai.ts";
import { safeCode } from "../clarify/regenerate.ts";
import { toItemInput } from "../pipeline/pipeline.ts";

export type RewriteWork = { story_id: string; approval_id: string; request: string; requested_at: string; section: SectionKey; headline: string; summary: string | null; body: string | null; parsed: Parameters<typeof toItemInput>[0] };
export interface RewriteStore {
  /** Open change requests, for one story or for all. */
  rewriteWork(storyId?: string): Promise<RewriteWork[]>;
  applyRewrite(p: { approval_id: string; provider: string; headline: string; summary: string; body: string | null; missing: unknown[]; warnings: string[] }): Promise<{ result: string; reason?: string }>;
  rewriteFailed(approvalId: string, code: string): Promise<void>;
}
export type RewriteReport = { rewritten: number; failed: number };

export async function rewriteStories(o: { store: RewriteStore; provider: Provider; storyId?: string; stopAt?: number }): Promise<RewriteReport> {
  const rep: RewriteReport = { rewritten: 0, failed: 0 };
  if (o.provider.name === "mock") return rep;                                // the mock cannot follow a request: it would only undo the text
  for (const w of await o.store.rewriteWork(o.storyId)) {
    if (Date.now() >= (o.stopAt ?? Infinity)) break;
    const base = toItemInput(w.parsed);
    const input: ItemInput = { ...base, sectionHint: w.section, rewrite: true, sources: [...base.sources,
      { id: "draft", kind: "slack", text: [w.headline, w.summary, w.body].filter(Boolean).join("\n") },
      { id: "request", kind: "slack", text: w.request, sent: new Date(Date.parse(w.requested_at) + 330 * 60_000).toISOString().slice(0, 10) }] };
    const p = await processItem(o.provider, input);
    let problem = p.status === "excluded_privacy" ? `excluded_privacy:${p.reasons.join(",")}` : p.status === "excluded_irrelevant" ? p.status : p.status === "ai_error" || !p.draft ? p.reasons.join(",") || "ai_error" : null;
    if (!problem && p.draft) {
      const r = await o.store.applyRewrite({ approval_id: w.approval_id, provider: p.provider, headline: p.draft.headline, summary: p.draft.summary, body: p.draft.body,
        missing: detectMissingInfo({ ...p.draft, section: w.section }, input.sources), warnings: p.warnings });
      if (r.result === "applied") rep.rewritten++;
      else if (r.result === "refused") problem = r.reason ?? "refused";       // "stale" needs nothing: a person or another run got there first
    }
    if (problem) { rep.failed++; await o.store.rewriteFailed(w.approval_id, safeCode(problem)); }
  }
  return rep;
}
