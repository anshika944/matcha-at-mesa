/**
 * The automation pipeline, with every external dependency injected:
 *   Slack digest (read-only) -> parse -> ingest -> AI processing -> editable draft stories -> (later) decisions from the digest thread.
 * The same code runs against fakes in tests, against PGlite in database tests, and against Supabase in production.
 * It never posts to Slack and never approves or publishes anything.
 */
import { ingestDigests, DIGEST_CHANNEL, type ReaderLike, type AcceptedDigest, type IngestReport } from "../slack/ingest/ingest.ts";
import { toDigestRows } from "../slack/ingest/db-rows.ts";
import { parseDigestThread, sourceKey } from "../slack/digest/parse-digest.ts";
import type { ParsedItem, ParseOptions } from "../slack/digest/parse-digest.ts";
import { extractDecisions, type ThreadMsg } from "../slack/approvals/decisions.ts";
import { buildMissingInfoMessage, type RequestLine } from "../notify/messages.ts";
import { detectDuplicates, processItem, type ItemInput, type ProcessedItem, type Provider, type SectionKey, type SourceInput } from "../ai/newsletter-ai.ts";

export type IngestPayload = ReturnType<typeof buildIngestPayload>;
export interface PipelineStore {
  /** Digests that are fully drafted. A digest that was ingested but not drafted (crash between steps) is NOT listed, so it is retried. */
  knownDigestIds(): Promise<Set<string>>;
  knownSourceKeys(): Promise<Map<string, string>>;
  ingest(p: IngestPayload): Promise<{ status: "stored" | "duplicate_digest" | "duplicate_source" }>;
  createDrafts(p: { digest_id: string; drafts: DraftPayload[] }): Promise<{ edition_id: string; slug: string; created: number; skipped: number; retrying?: number }>;
  openDigests(): Promise<{ digest_id: string; root_ts: string }[]>;
  /** Optional (needs migration 3f). Stored digests with unfinished items: new ones, and failed ones with tries left. */
  pendingDigests?(): Promise<{ digest_id: string; items: ParsedItem[] }[]>;
  /** Optional (needs migration 3d). Creates one request per story that needs information; returns those not yet announced. */
  ensureRequests?(digestId: string): Promise<(RequestLine & { request_id: string })[]>;
  /** Optional (needs migration 3d). Queues ONE message row. Nothing is sent to Slack by this call. */
  enqueueOutbox?(p: { kind: "missing_info_request"; digest_id: string; dedupe_key: string; body: string; request_ids: string[] }): Promise<{ status: "queued" | "duplicate" }>;
  applyDecision(a: { channel: string; threadTs: string; messageTs: string; user: string; decision: string; comment: string; messageAt: string }): Promise<{ result: "applied" | "ignored"; reason?: string }>;
}

const STORY_TYPE: Record<SectionKey, string> = { news: "news", inside: "update", students: "student", mentors: "mentor" };

export type DraftPayload = {
  ref: string; outcome: "draft" | "excluded_privacy" | "excluded_irrelevant" | "duplicate" | "error"; note: string;
  section_key?: SectionKey; story_type?: string; headline?: string; short_description?: string; full_content?: string | null; external_url?: string | null;
  source_type?: string; ai_confidence?: number; missing_info?: { field: string; why: string; origin: string }[]; ai_original?: unknown;
};

export function buildIngestPayload(d: AcceptedDigest) {
  const rows = toDigestRows(d, DIGEST_CHANNEL, sourceKey);
  return { digest: rows.digest, items: rows.items, sources: rows.sources };
}

/** The India-time day a Slack message was sent. */
const sentOn = (ts: string) => new Date((Number(ts) + 330 * 60) * 1000).toISOString().slice(0, 10);

export function toItemInput(item: ParsedItem): ItemInput {
  const sources: SourceInput[] = [];
  item.sources.forEach((s, i) => {
    if (s.kind === "slack") sources.push({ id: `s${i + 1}`, kind: "slack", text: s.text_verbatim, sent: sentOn(s.message_ts), author: s.author_display_name, files: s.files.map((f) => ({ file_id: f.file_id, name: f.name, mimetype: f.mimetype, size: f.size })) });
    else sources.push({ id: `s${i + 1}`, kind: "web_press", text: s.headline_verbatim, url: s.url, publisher: s.publisher, date: s.published_date ?? s.published_date_reported });
  });
  item.thread_replies.forEach((r, i) => sources.push({ id: `r${i + 1}`, kind: "slack", text: r.text_verbatim, sent: sentOn(r.message_ts), author: r.author_display_name }));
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
  dryRun: boolean; ingest: IngestReport; ai?: { provider: string; usage?: unknown };
  digests: { digestId: string; ingest: string; drafts?: { created: number; skipped: number; slug: string }; outcomes: Record<string, number>; error?: string;
             notify?: { requests: number; queued: boolean; error?: string } }[];
};

/**
 * Drafts the given items of a STORED digest and saves them. With migration 3f every item is saved as soon as it is drafted, so a run that
 * is cut off never pays for the same item twice, and failed or unreached items (`stopAt`, epoch ms) are left for the next run.
 */
export async function draftItems(store: PipelineStore, provider: Provider, digestId: string, items: readonly ParsedItem[], stopAt = Infinity) {
  const resumable = !!store.pendingDigests;
  const inputs = items.map(toItemInput);
  const dupOf = new Map<string, string>();
  for (const f of detectDuplicates(inputs)) if (f.kind === "duplicate" && !dupOf.has(f.b)) dupOf.set(f.b, f.a);
  const outcomes: Record<string, number> = {};
  const res = { slug: "", created: 0, skipped: 0, retrying: 0 };
  let batch: DraftPayload[] = [];
  const save = async () => {
    const r = await store.createDrafts({ digest_id: digestId, drafts: batch });
    res.slug = r.slug; res.created += r.created; res.skipped += r.skipped; res.retrying = r.retrying ?? 0;
    batch = [];
  };
  if (!inputs.length) await save();                              // an empty collection still gets its edition
  for (const input of inputs) {
    if (resumable && Date.now() >= stopAt) break;
    const dup = dupOf.get(input.ref) ?? null;
    const processed = dup ? null : await processItem(provider, input).catch(() => ({ ref: input.ref, status: "ai_error" as const, reasons: ["provider_error"], draft: null, missing: [], media: [], warnings: [], provider: provider.name }));
    const d = toDraftPayload(input, processed as ProcessedItem, dup);
    outcomes[d.outcome] = (outcomes[d.outcome] ?? 0) + 1;
    batch.push(d);
    if (resumable) await save();
  }
  if (batch.length) await save();
  return { res, outcomes };
}

export async function runPipeline(o: { reader: ReaderLike; store: PipelineStore; provider: Provider; dryRun: boolean; now?: () => Date; parseOptions?: ParseOptions;
  /** When set (and the store supports it), missing-information requests are created and ONE message per digest is QUEUED. Nothing is posted. */
  notifications?: { dashboardBase?: string | null; repliesEnabled?: boolean } }): Promise<PipelineReport> {
  const [knownDigestIds, knownSourceKeys] = await Promise.all([o.store.knownDigestIds(), o.store.knownSourceKeys()]);
  const { report, accepted } = await ingestDigests({ reader: o.reader, parser: { parseDigestThread, sourceKey }, knownDigestIds, knownSourceKeys, now: o.now, parseOptions: o.parseOptions });
  const out: PipelineReport = { dryRun: o.dryRun, ingest: report, digests: [] };

  for (const d of accepted) {
    const digestId = d.result.digestId as string;
    if (o.dryRun) { out.digests.push({ digestId, ingest: "dry_run_not_stored", outcomes: {} }); continue; }
    try {
      const ing = await o.store.ingest(buildIngestPayload(d));
      if (ing.status === "duplicate_source") { out.digests.push({ digestId, ingest: ing.status, outcomes: {}, error: "a source in this digest is already stored" }); continue; }

      const pending = o.store.pendingDigests ? (await o.store.pendingDigests()).find((x) => x.digest_id === digestId) : { items: d.newItems };
      if (!pending) { out.digests.push({ digestId, ingest: ing.status, outcomes: {}, error: "its edition no longer accepts drafts" }); continue; }   // checked BEFORE paying for AI
      const { res, outcomes } = await draftItems(o.store, o.provider, digestId, pending.items);
      const row: PipelineReport["digests"][number] = { digestId, ingest: ing.status, drafts: { created: res.created, skipped: res.skipped, slug: res.slug }, outcomes };
      if (o.notifications && o.store.ensureRequests && o.store.enqueueOutbox) {
        // Queueing is best-effort and separate from drafting: a failure here never undoes or fails the drafts.
        try {
          const reqs = await o.store.ensureRequests(digestId);
          row.notify = { requests: reqs.length, queued: false };
          if (reqs.length) {
            const base = o.notifications.dashboardBase?.replace(/\/+$/, "");
            const m = buildMissingInfoMessage({ digestId, requests: reqs, dashboardUrl: base ? `${base}/admin/editions/${res.slug}` : null, repliesEnabled: o.notifications.repliesEnabled });
            const q = await o.store.enqueueOutbox({ kind: "missing_info_request", digest_id: digestId, dedupe_key: m.dedupeKey, body: m.body, request_ids: reqs.map((r) => r.request_id) });
            row.notify.queued = q.status === "queued";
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
