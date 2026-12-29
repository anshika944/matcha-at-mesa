/** One automation run, with every dependency injected: collect (or read digests) -> draft -> rewrite what approvers sent back -> post cards. Each step can fail alone. */
import { collectStories, type CollectReport, type CollectStore, type SourceReader } from "../collect/collect.ts";
import type { Provider } from "../ai/newsletter-ai.ts";
import type { ReviewSlack } from "../slack/review-client.ts";
import { syncReview, type ReviewReport, type ReviewStore } from "../review/review.ts";
import { rewriteStories, type RewriteReport, type RewriteStore } from "../review/rewrite.ts";
import { draftItems, type DecisionSyncReport, type PipelineReport, type PipelineStore } from "./pipeline.ts";

export type RunSummary = {
  /** False when ANY part failed. A failed part never hides behind a successful one. */
  ok: boolean; dryRun: boolean; failures: string[];
  collect?: CollectReport; digests?: { accepted: number; rejected: number }; drafted: number; retrying: number; decisions?: DecisionSyncReport; rewrites?: RewriteReport; review?: ReviewReport;
};
type Store = PipelineStore & CollectStore & ReviewStore & RewriteStore;

/** The host stops a run after 300 s (maxDuration). Stop drafting well before that, so the review messages still go out. */
const DRAFTING_MS = 180_000;

export async function runAutomationWith(o: {
  dryRun: boolean; now?: Date; draftingMs?: number; sleep?: (ms: number) => Promise<void>;
  store: Store | null; provider: () => Provider;
  /** Set exactly one: direct collection, or the older routine digests. */
  sources?: SourceReader[]; digests?: () => Promise<PipelineReport>;
  decisions?: () => Promise<DecisionSyncReport>; slack?: ReviewSlack; baseUrl?: string | null;
}): Promise<RunSummary> {
  const stopAt = Date.now() + (o.draftingMs ?? DRAFTING_MS);
  const out: RunSummary = { ok: true, dryRun: o.dryRun, failures: [], drafted: 0, retrying: 0 };
  // Only the step and the error's name or Slack code are logged: never message text or an upstream response.
  const step = async (name: string, fn: () => Promise<void>) => { try { await fn(); } catch (e) { console.error(`newsletter run: ${name} failed:`, e instanceof Error ? `${e.name}${"code" in e ? ` ${String(e.code)}` : ""}` : "error"); out.failures.push(name); } };

  if (o.sources) {
    const readers = o.sources;
    await step("collect", async () => { out.collect = await collectStories({ readers, store: o.store as Store, provider: o.provider(), dryRun: o.dryRun, now: o.now }); });
    if (out.collect?.status === "paused_after_failures") out.failures.push("collect_paused");
    if (out.collect?.status === "edition_locked") out.failures.push("edition_locked");           // due, but the owner has not unlocked it yet
    if (!o.dryRun) await step("draft", async () => {
      const store = o.store as Store & { pendingDigests: NonNullable<PipelineStore["pendingDigests"]> };
      const provider = o.provider();
      for (const d of await store.pendingDigests()) {
        const { res, outcomes } = await draftItems(store, provider, d.digest_id, d.items, stopAt);
        out.drafted += res.created; out.retrying += res.retrying;                  // items still to do on the next run
        if (outcomes.error) out.failures.push("items_waiting_for_retry");
      }
    });
  } else if (o.digests) {
    const read = o.digests;
    await step("digests", async () => {
      const r = await read();
      const t = r.ingest.totals;
      out.digests = { accepted: r.digests.length, rejected: t.rejected_invalid + t.incomplete_end_missing + t.fetch_incomplete + t.untrusted_root };
      for (const d of r.digests) {
        out.drafted += d.drafts?.created ?? 0; out.retrying += d.outcomes.error ?? 0;
        if (d.error) out.failures.push("digest_failed");
        if (d.outcomes.error) out.failures.push("items_waiting_for_retry");
      }
      if (!r.ingest.historyComplete || out.digests.rejected) out.failures.push("digest_rejected");
    });
  }
  if (!o.dryRun && o.decisions) { const sync = o.decisions; await step("decisions", async () => { out.decisions = await sync(); }); }
  if (!o.dryRun && o.slack) await step("rewrite", async () => {
    out.rewrites = await rewriteStories({ store: o.store as Store, provider: o.provider(), stopAt });
    if (out.rewrites.failed) out.failures.push("rewrites_waiting_for_retry");
  });
  if (!o.dryRun && o.slack) { const slack = o.slack; await step("review", async () => { out.review = await syncReview({ store: o.store as Store, slack, baseUrl: o.baseUrl ?? null, sleep: o.sleep }); }); }
  out.failures = [...new Set(out.failures)];
  out.ok = out.failures.length === 0;
  return out;
}
