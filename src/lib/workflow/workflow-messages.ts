/**
 * Queues the workflow messages that follow the first draft message (revised draft, approval request, publication confirmation).
 * It only QUEUES a row in the outbox: nothing is posted here. The store is injected so this runs against fakes and PGlite in tests.
 */
import { buildApprovalRequestMessage, buildDraftRevisedMessage, buildPublicationMessage } from "../notify/messages.ts";
import type { PipelineStore } from "../pipeline/pipeline.ts";

export type WorkflowKind = "draft_revised" | "approval_request" | "publication_confirmation";
export type MessageStore = Pick<PipelineStore, "workflowFacts" | "enqueueOutbox"> & { digestIdForEdition(slug: string): Promise<string | null> };
export type QueueResult = { queued: boolean; reason?: "no_digest" | "not_ready" | "duplicate" | "thread_not_ready" | "refused" };

export async function queueWorkflowMessage(o: { store: MessageStore; kind: WorkflowKind; slug: string; dashboardBase?: string | null; siteBase?: string | null }): Promise<QueueResult> {
  if (!o.store.workflowFacts || !o.store.enqueueOutbox) return { queued: false, reason: "not_ready" };
  const digestId = await o.store.digestIdForEdition(o.slug);
  if (!digestId) return { queued: false, reason: "no_digest" };           // an edition without an app-collected digest has no #newsletter-pg thread
  const facts = await o.store.workflowFacts(digestId);
  if (!facts || !facts.drafted) return { queued: false, reason: "not_ready" };
  if (facts.thread_pending) return { queued: false, reason: "thread_not_ready" };   // the first draft message has not been delivered yet
  const m = o.kind === "draft_revised" ? buildDraftRevisedMessage(facts, o.dashboardBase)
    : o.kind === "approval_request" ? buildApprovalRequestMessage(facts, o.dashboardBase)
    : buildPublicationMessage(facts, o.siteBase ?? o.dashboardBase);
  try {
    const q = await o.store.enqueueOutbox({ kind: o.kind, digest_id: digestId, dedupe_key: m.dedupeKey, body: m.body, request_ids: [] });
    return q.status === "queued" ? { queued: true } : { queued: false, reason: "duplicate" };
  } catch { return { queued: false, reason: "refused" }; }
}
