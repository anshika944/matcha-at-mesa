/**
 * The automation pipeline, with every external dependency injected:
 *   Slack digest (read-only) -> parse -> ingest -> AI processing -> editable draft stories -> (later) decisions from the digest thread.
 * The same code runs against fakes in tests, against PGlite in database tests, and against Supabase in production.
 * It never posts to Slack and never approves or publishes anything.
 */
import { ingestDigests, DIGEST_CHANNEL, type ReaderLike, type AcceptedDigest, type IngestReport } from "../slack/ingest/ingest.ts";
import { acceptIntake, type IntakeReport } from "../slack/ingest/intake.ts";
import { toDigestRows } from "../slack/ingest/db-rows.ts";
import { parseDigestThread, sourceKey } from "../slack/digest/parse-digest.ts";
import type { ParsedItem, ParseOptions } from "../slack/digest/parse-digest.ts";
import { extractDecisions, type ThreadMsg } from "../slack/approvals/decisions.ts";
import { buildMissingInfoMessage, buildDraftSharedMessage, buildApprovalRequestMessage, type RequestLine, type WorkflowFacts } from "../notify/messages.ts";
import { collectSourceDigest, checkSources, type StoredSource, type SourceCheckReport } from "../slack/ingest/source-collect.ts";
import { detectDuplicates, processItem, type ItemInput, type ProcessedItem, type Provider, type SectionKey, type SourceInput } from "../ai/newsletter-ai.ts";

export type IngestPayload = ReturnType<typeof buildIngestPayload>;
export interface PipelineStore {
  /** Digests that are fully drafted. A digest that was ingested but not drafted (crash between steps) is NOT listed, so it is retried. */
  knownDigestIds(): Promise<Set<string>>;
  knownSourceKeys(): Promise<Map<string, string>>;
  ingest(p: IngestPayload): Promise<{ status: "stored" | "duplicate_digest" | "duplicate_source" }>;
  createDrafts(p: { digest_id: string; drafts: DraftPayload[] }): Promise<{ edition_id: string; slug: string; created: number; skipped: number }>;
  openDigests(): Promise<{ digest_id: string; root_ts: string }[]>;
  /** Optional (needs migration 3d). Creates one request per story that needs information; returns those not yet announced. */
  ensureRequests?(digestId: string): Promise<(RequestLine & { request_id: string })[]>;
  /** Optional (needs migration 3d). Queues ONE message row. Nothing is sent to Slack by this call. */
  /** Optional (needs migration 3h). Counts and labels a workflow message may state. */
  workflowFacts?(digestId: string): Promise<(WorkflowFacts & { thread_pending: boolean; drafted: boolean; status: string }) | null>;
  /** Optional (needs migration 3h). Slack source messages of editions still in progress, for edit and deletion checks. */
  listSourcesToCheck?(): Promise<StoredSource[]>;
  recordSourceChange?(key: string, state: "current" | "edited" | "deleted", newHash?: string): Promise<{ result: string }>;
  enqueueOutbox?(p: { kind: "missing_info_request" | "draft_shared" | "draft_revised" | "approval_request" | "publication_confirmation"; digest_id: string; dedupe_key: string; body: string; request_ids: string[] }): Promise<{ status: "queued" | "duplicate" }>;
  applyDecision(a: { channel: string; threadTs: string; messageTs: string; user: string; decision: string; comment: string; messageAt: string }): Promise<{ result: "applied" | "ignored"; reason?: string }>;
}

const STORY_TYPE: Record<SectionKey, string> = { news: "news", inside: "update", students: "student", mentors: "mentor" };

export type DraftPayload = {
  ref: string; outcome: "draft" | "excluded_privacy" | "excluded_irrelevant" | "duplicate" | "error"; note: string;
  section_key?: SectionKey; story_type?: string; headline?: string; short_description?: string; full_content?: string | null; external_url?: string | null;
  source_type?: string; ai_confidence?: number; missing_info?: { field: string; why: string; origin: string }[]; ai_original?: unknown;
};

export function buildIngestPayload(d: AcceptedDigest) {
  const rows = toDigestRows(d, d.channelId ?? DIGEST_CHANNEL, sourceKey);
  return { digest: rows.digest, items: rows.items, sources: rows.sources };
}

export function toItemInput(item: ParsedItem): ItemInput {
  const sources: SourceInput[] = [];
  item.sources.forEach((s, i) => {
    if (s.kind === "slack") sources.push({ id: `s${i + 1}`, kind: "slack", text: s.text_verbatim, author: s.author_user_id, files: s.files.map((f) => ({ file_id: f.file_id, name: f.name, mimetype: f.mimetype, size: f.size })) });
    else sources.push({ id: `s${i + 1}`, kind: "web_press", text: s.headline_verbatim, url: s.url, publisher: s.publisher, date: s.published_date ?? s.published_date_reported });
  });
  item.thread_replies.forEach((r, i) => sources.push({ id: `r${i + 1}`, kind: "slack", text: r.text_verbatim, author: r.author_user_id }));
  return { ref: item.ref, sectionHint: item.sectionKey, routineSummary: item.summary_ai, sources, flags: item.flags, relatedRefs: item.related_refs };
}

export function toDraftPayload(input: ItemInput, p: ProcessedItem, duplicateOf: string | null): DraftPayload {
  if (duplicateOf) return { ref: input.ref, outcome: "duplicate", note: `duplicate of ${duplicateOf}` };
  if (p.status === "excluded_privacy") return { ref: input.ref, outcome: "excluded_privacy", note: p.reasons.join(",") };
  if (p.status === "excluded_irrelevant") return { ref: input.ref, outcome: "excluded_irrelevant", note: "judged not relevant" };
  if (p.status === "ai_error" || !p.draft) return { ref: input.ref, outcome: "error", note: p.reasons.join(",").slice(0, 150) };
  const d = p.draft;
  const press = input.sources.find((s) => s.kind === "web_press");
  return {
    ref: input.ref, outcome: "draft", note: p.status,
    section_key: d.section, story_type: STORY_TYPE[d.section], headline: d.headline, short_description: d.summary, full_content: d.body, external_url: press?.url ?? null,
    source_type: input.sources.some((s) => s.kind === "slack") ? "slack" : "web_press", ai_confidence: Math.round(d.confidence * 100) / 100,
    missing_info: p.missing,
    // Provenance and review aids only. Raw source text is NOT copied here (it lives in digest_item_sources).
    ai_original: { headline: d.headline, summary: d.summary, body: d.body, claims: d.claims, attribution: d.attribution, warnings: p.warnings, provider: p.provider, media: p.media, review: p.status },
  };
}

export type PipelineReport = {
  dryRun: boolean; ingest: IngestReport | IntakeReport; ai?: { provider: string; usage?: unknown };
  digests: { digestId: string; ingest: string; drafts?: { created: number; skipped: number; slug: string }; outcomes: Record<string, number>; error?: string;
             notify?: { requests: number; queued: boolean; error?: string } }[];
};

export async function runPipeline(o: { reader?: ReaderLike;
  /** When set, the digest arrived through the authenticated routine hand-off (no Slack reader is used at all). */
  intake?: { messages: readonly string[] };
  /** When set, the reader is the SOURCE reader (#general_mesa_squad) and the digest is built by the collector instead of read from a routine post. */
  source?: { editionKey?: string; oldest?: string; workspaceUrl?: string }; store: PipelineStore; provider: Provider; dryRun: boolean; now?: () => Date; parseOptions?: ParseOptions;
  /** When set (and the store supports it), missing-information requests are created and ONE message per digest is QUEUED. Nothing is posted. */
  notifications?: { dashboardBase?: string | null; repliesEnabled?: boolean } }): Promise<PipelineReport> {
  const [knownDigestIds, knownSourceKeys] = await Promise.all([o.store.knownDigestIds(), o.store.knownSourceKeys()]);
  const { report, accepted } = o.intake
    ? acceptIntake({ messages: o.intake.messages, now: o.now, knownDigestIds, knownSourceKeys, parseOptions: o.parseOptions })
    : !o.reader ? (() => { throw new Error("a Slack reader or an intake digest is required"); })()
    : o.source
    ? await collectSourceDigest({ reader: o.reader, knownDigestIds, knownSourceKeys, now: o.now, ...o.source })
    : await ingestDigests({ reader: o.reader, parser: { parseDigestThread, sourceKey }, knownDigestIds, knownSourceKeys, now: o.now, parseOptions: o.parseOptions });
  const out: PipelineReport = { dryRun: o.dryRun, ingest: report, digests: [] };

  for (const d of accepted) {
    const digestId = d.result.digestId as string;
    if (o.dryRun) { out.digests.push({ digestId, ingest: "dry_run_not_stored", outcomes: {} }); continue; }
    try {
      const ing = await o.store.ingest(buildIngestPayload(d));
      if (ing.status === "duplicate_source") { out.digests.push({ digestId, ingest: ing.status, outcomes: {}, error: "a source in this digest is already stored" }); continue; }

      const inputs = d.newItems.map(toItemInput);
      const dupOf = new Map<string, string>();
      for (const f of detectDuplicates(inputs)) if (f.kind === "duplicate" && !dupOf.has(f.b)) dupOf.set(f.b, f.a);
      const drafts: DraftPayload[] = [];
      for (const input of inputs) {
        const dup = dupOf.get(input.ref) ?? null;
        const processed = dup ? null : await processItem(o.provider, input).catch(() => ({ ref: input.ref, status: "ai_error" as const, reasons: ["provider_error"], draft: null, missing: [], media: [], warnings: [], provider: o.provider.name }));
        drafts.push(toDraftPayload(input, processed as ProcessedItem, dup));
      }
      const res = await o.store.createDrafts({ digest_id: digestId, drafts });
      const outcomes: Record<string, number> = {};
      for (const x of drafts) outcomes[x.outcome] = (outcomes[x.outcome] ?? 0) + 1;
      const row: PipelineReport["digests"][number] = { digestId, ingest: ing.status, drafts: { created: res.created, skipped: res.skipped, slug: res.slug }, outcomes };
      if (o.notifications && o.store.ensureRequests && o.store.enqueueOutbox) {
        // Queueing is best-effort and separate from drafting: a failure here never undoes or fails the drafts.
        try {
          const reqs = await o.store.ensureRequests(digestId);
          row.notify = { requests: reqs.length, queued: false };
          const facts = o.store.workflowFacts ? await o.store.workflowFacts(digestId) : null;
          if (facts?.thread_pending) {
            // App-collected digest: the draft is shared first. It becomes the thread, and the questions are queued by runFollowUps once it exists.
            const m = buildDraftSharedMessage(facts, o.notifications.dashboardBase);
            const q = await o.store.enqueueOutbox({ kind: "draft_shared", digest_id: digestId, dedupe_key: m.dedupeKey, body: m.body, request_ids: [] });
            row.notify.queued = q.status === "queued";
          } else if (reqs.length) {
            row.notify.queued = await queueMissingInfo(o.store, digestId, reqs, res.slug, o.notifications);
          }
        } catch (e) { row.notify = { requests: row.notify?.requests ?? 0, queued: false, error: (e instanceof Error ? e.message : "unknown").slice(0, 120) }; }
      }
      out.digests.push(row);
    } catch (e) {
      // Only a short, non-private message: never source text.
      out.digests.push({ digestId, ingest: "failed", outcomes: {}, error: (e instanceof Error ? e.message : "unknown").slice(0, 160) });
    }
  }
  out.ai = { provider: o.provider.name, usage: o.provider.usage?.() };   // token counts only; never any source text
  return out;
}

async function queueMissingInfo(store: PipelineStore, digestId: string, reqs: (RequestLine & { request_id: string })[], slug: string, n: { dashboardBase?: string | null; repliesEnabled?: boolean }): Promise<boolean> {
  if (!store.enqueueOutbox || !reqs.length) return false;
  const base = n.dashboardBase?.replace(/\/+$/, "");
  const m = buildMissingInfoMessage({ digestId, requests: reqs, dashboardUrl: base ? `${base}/admin/editions/${slug}` : null, repliesEnabled: n.repliesEnabled });
  const q = await store.enqueueOutbox({ kind: "missing_info_request", digest_id: digestId, dedupe_key: m.dedupeKey, body: m.body, request_ids: reqs.map((r) => r.request_id) });
  return q.status === "queued";
}

export type FollowUpReport = { digests: number; waitingForDraft: number; queued: number; approvalRequested: number; errors: number };
/**
 * For app-collected digests: once the draft message has been delivered (it is the thread), queue the missing-information questions.
 * Idempotent: the dedupe key means a repeat run queues nothing new. Nothing is posted here.
 */
export async function runFollowUps(o: { store: PipelineStore; notifications: { dashboardBase?: string | null; repliesEnabled?: boolean; requestApproval?: boolean } }): Promise<FollowUpReport> {
  const rep: FollowUpReport = { digests: 0, waitingForDraft: 0, queued: 0, approvalRequested: 0, errors: 0 };
  if (!o.store.workflowFacts || !o.store.ensureRequests) return rep;
  for (const dg of await o.store.openDigests()) {
    rep.digests++;
    try {
      const facts = await o.store.workflowFacts(dg.digest_id);
      if (!facts || !facts.drafted) continue;
      if (facts.thread_pending) { rep.waitingForDraft++; continue; }
      const reqs = await o.store.ensureRequests(dg.digest_id);
      if (await queueMissingInfo(o.store, dg.digest_id, reqs, facts.slug, o.notifications)) rep.queued++;
      // Final approval is requested once per draft version, and only when nothing blocks it. The dedupe key makes a repeat run queue nothing.
      if (o.notifications.requestApproval && o.store.enqueueOutbox && facts.blockers === 0 && !["approved", "published", "archived"].includes(facts.status)) {
        const m = buildApprovalRequestMessage(facts, o.notifications.dashboardBase);
        const q = await o.store.enqueueOutbox({ kind: "approval_request", digest_id: dg.digest_id, dedupe_key: m.dedupeKey, body: m.body, request_ids: [] });
        if (q.status === "queued") rep.approvalRequested++;
      }
    } catch { rep.errors++; }
  }
  return rep;
}

export type SourceCheckRun = SourceCheckReport & { recorded: number };
/** Re-reads the stored source messages (source channel only) and records edits and deletions. A failed lookup is never a deletion. */
export async function runSourceCheck(o: { reader: Parameters<typeof checkSources>[0]["reader"]; store: PipelineStore }): Promise<SourceCheckRun> {
  if (!o.store.listSourcesToCheck || !o.store.recordSourceChange) throw new Error("this store cannot track source changes");
  const rep = await checkSources({ reader: o.reader, sources: await o.store.listSourcesToCheck() });
  let recorded = 0;
  for (const f of rep.findings) { const r = await o.store.recordSourceChange(f.source_key, f.state, f.new_hash); if (r.result === "recorded") recorded++; }
  return { ...rep, recorded };
}

export type DecisionSyncReport = { digests: number; candidates: number; applied: number; ignored: Record<string, number>; threadsIncomplete: number };

/** Reads open digest threads (read-only) and records approver decisions. The database makes the final call. */
export async function syncDecisions(o: { reader: ReaderLike; store: PipelineStore }): Promise<DecisionSyncReport> {
  const rep: DecisionSyncReport = { digests: 0, candidates: 0, applied: 0, ignored: {}, threadsIncomplete: 0 };
  const bump = (k: string) => { rep.ignored[k] = (rep.ignored[k] ?? 0) + 1; };
  for (const dg of await o.store.openDigests()) {
    rep.digests++;
    const t = await o.reader.replies(dg.root_ts);
    if (!t.complete) { rep.threadsIncomplete++; continue; }
    const { candidates, ignored } = extractDecisions(t.items as ThreadMsg[], { rootTs: dg.root_ts });
    for (const i of ignored) if (i.reason !== "not_a_decision") bump(i.reason);
    for (const c of candidates) {
      rep.candidates++;
      const r = await o.store.applyDecision({ channel: DIGEST_CHANNEL, threadTs: dg.root_ts, messageTs: c.messageTs, user: c.user, decision: c.decision, comment: c.comment, messageAt: c.messageAt });
      if (r.result === "applied") rep.applied++; else bump(r.reason ?? "ignored");
    }
  }
  return rep;
}
