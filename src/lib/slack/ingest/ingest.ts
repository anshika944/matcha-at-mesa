/**
 * Digest ingestion (READ-ONLY, DRY-RUN). Orchestrates: history -> authorised roots -> complete threads ->
 * parser -> duplicate detection -> report. It never writes anywhere and never calls a Slack write method
 * (the reader it receives has none). The parser is injected so this module has no relative imports and can be
 * unit-tested with plain node; production wiring is in run.ts.
 */
import type { DigestMessage, DigestResult, ParsedItem, ParsedSource, ParseOptions } from "../digest/parse-digest";

import { DIGEST_CHANNEL_ID } from "../constants.ts";
export const DIGEST_CHANNEL = DIGEST_CHANNEL_ID;
export const DEFAULT_TRUSTED_POSTERS: readonly string[] = ["U0ARV4NN000"];
/** App observed on the real 1 Dec connector post (read-only inspection). Fails closed if Slack ever reports a different app. */
export const DEFAULT_TRUSTED_APP_IDS: readonly string[] = ["A08SF47R6P4"];
export const MARKER = "MATCHA_NEWSLETTER_DIGEST_V1";

export type RawMsg = { ts: string; thread_ts?: string; user?: string; bot_id?: string; app_id?: string; subtype?: string; text?: string; [k: string]: unknown };
export type ReaderLike = {
  history(range?: { oldest?: string; latest?: string }): Promise<{ items: RawMsg[]; complete: boolean }>;
  replies(ts: string): Promise<{ items: RawMsg[]; complete: boolean }>;
};
export type ParserApi = {
  parseDigestThread(thread: readonly DigestMessage[], options?: ParseOptions): DigestResult;
  sourceKey(s: ParsedSource): string;
};

export type Disposition =
  | "would_ingest" | "rejected_invalid" | "incomplete_end_missing" | "rejected_test"
  | "duplicate_digest" | "duplicate_of_stored" | "fetch_incomplete" | "untrusted_root";

export type DigestReport = {
  rootTs: string;
  digestId: string | null;
  disposition: Disposition;
  parserStatus: DigestResult["status"] | null;
  messages: number;
  repliesDroppedUntrustedApp: number;
  itemsAccepted: number;
  itemsQuarantined: number;
  itemsDuplicateSource: number;
  errorCodes: string[];
  warningCodes: string[];
  duplicateOf?: string;
};

export type IngestReport = {
  mode: "dry_run";
  channel: string;
  generatedAt: string;
  historyComplete: boolean;
  scanned: number;
  skipped: { notDigest: number; systemMessages: number; thread_replies_in_history: number };
  /** Messages that look like digest roots but come from an untrusted poster/app: a security signal, never parsed. */
  untrustedMarkerRoots: { ts: string; user: string | null; reason: string }[];
  digests: DigestReport[];
  totals: Record<Disposition, number> & { itemsWouldIngest: number };
};

/** channelId is set for app-collected digests (the newsletter channel); routine digests default to it too. */
export type AcceptedDigest = { channelId?: string; rootTs: string; posterUserId: string; posterAppId: string | null; result: DigestResult; newItems: ParsedItem[]; duplicateItems: { ref: string; of: string }[] };

export type IngestOptions = {
  reader: ReaderLike;
  parser: ParserApi;
  now?: () => Date;
  trustedPosterIds?: readonly string[];
  trustedAppIds?: readonly string[];
  /** digest ids already stored, so a re-run cannot ingest them twice. */
  knownDigestIds?: ReadonlySet<string>;
  /** source key -> digest id that already stored it (overlapping scan windows). */
  knownSourceKeys?: ReadonlyMap<string, string>;
  oldest?: string;
  parseOptions?: ParseOptions;
};

const firstLine = (t: string | undefined) => (t ?? "").replace(/\r/g, "").split("\n")[0].trim();
const SYSTEM_SUBTYPES = new Set(["channel_join", "channel_leave", "channel_topic", "channel_purpose", "channel_name", "channel_archive", "channel_unarchive", "pinned_item", "unpinned_item"]);

export async function ingestDigests(opts: IngestOptions): Promise<{ report: IngestReport; accepted: AcceptedDigest[] }> {
  const trustedPosters = opts.trustedPosterIds ?? DEFAULT_TRUSTED_POSTERS;
  const trustedApps = opts.trustedAppIds ?? DEFAULT_TRUSTED_APP_IDS;
  const knownDigests = opts.knownDigestIds ?? new Set<string>();
  const knownSources = opts.knownSourceKeys ?? new Map<string, string>();

  const hist = await opts.reader.history(opts.oldest ? { oldest: opts.oldest } : {});
  const skipped = { notDigest: 0, systemMessages: 0, thread_replies_in_history: 0 };
  const untrustedMarkerRoots: IngestReport["untrustedMarkerRoots"] = [];
  const roots: RawMsg[] = [];

  for (const m of hist.items) {
    if (m.subtype && SYSTEM_SUBTYPES.has(m.subtype)) { skipped.systemMessages++; continue; }
    if (m.thread_ts && m.thread_ts !== m.ts) { skipped.thread_replies_in_history++; continue; }   // replies are fetched with their root
    if (firstLine(m.text) !== MARKER) { skipped.notDigest++; continue; }
    const reason =
      !m.user || !trustedPosters.includes(m.user) ? "untrusted_user"
      : m.bot_id ? "bot_id_present"
      : m.subtype ? "subtype_present"
      : trustedApps.length > 0 && (!m.app_id || !trustedApps.includes(m.app_id)) ? "untrusted_app"
      : null;
    if (reason) { untrustedMarkerRoots.push({ ts: m.ts, user: m.user ?? null, reason }); continue; }
    roots.push(m);
  }
  roots.sort((a, b) => Number(a.ts) - Number(b.ts));   // oldest first: the earliest copy of a digest wins

  const digests: DigestReport[] = [];
  const accepted: AcceptedDigest[] = [];
  const seenDigestIds = new Map<string, string>();       // digest id -> root ts
  const seenSources = new Map<string, string>(knownSources);

  for (const root of roots) {
    const base = { rootTs: root.ts, digestId: null as string | null, parserStatus: null as DigestResult["status"] | null, messages: 0, repliesDroppedUntrustedApp: 0, itemsAccepted: 0, itemsQuarantined: 0, itemsDuplicateSource: 0, errorCodes: [] as string[], warningCodes: [] as string[] };
    let thread;
    try { thread = await opts.reader.replies(root.ts); }
    catch { digests.push({ ...base, disposition: "fetch_incomplete", errorCodes: ["THREAD_FETCH_FAILED"] }); continue; }
    if (!thread.complete) { digests.push({ ...base, messages: thread.items.length, disposition: "fetch_incomplete", errorCodes: ["THREAD_PAGINATION_INCOMPLETE"] }); continue; }

    // Replies from another app are dropped before parsing (the parser also ignores untrusted users).
    let dropped = 0;
    const messages: DigestMessage[] = [];
    for (const m of thread.items) {
      if (m.ts !== root.ts && trustedApps.length > 0 && (!m.app_id || !trustedApps.includes(m.app_id))) { dropped++; continue; }
      messages.push({ ts: m.ts, thread_ts: m.thread_ts ?? null, user: m.user ?? null, bot_id: m.bot_id ?? null, subtype: m.subtype ?? null, text: m.text ?? "" });
    }
    const result = opts.parser.parseDigestThread(messages, opts.parseOptions ?? {});
    const errorCodes = [...new Set(result.issues.filter((i) => i.severity === "error").map((i) => i.code))];
    const warningCodes = [...new Set(result.issues.filter((i) => i.severity === "warning").map((i) => i.code))];
    const rep: DigestReport = { ...base, digestId: result.digestId, parserStatus: result.status, messages: messages.length, repliesDroppedUntrustedApp: dropped, itemsQuarantined: result.counts.quarantined, errorCodes, warningCodes, disposition: "rejected_invalid" };

    if (result.status === "rejected_test" || result.status === "test" || result.isTest) { rep.disposition = "rejected_test"; digests.push(rep); continue; }
    if (result.status === "incomplete") { rep.disposition = "incomplete_end_missing"; digests.push(rep); continue; }
    if (result.status !== "complete" || !result.ingestable || !result.digestId) { digests.push(rep); continue; }

    if (knownDigests.has(result.digestId)) { rep.disposition = "duplicate_of_stored"; rep.duplicateOf = result.digestId; digests.push(rep); continue; }
    const prior = seenDigestIds.get(result.digestId);
    if (prior) { rep.disposition = "duplicate_digest"; rep.duplicateOf = prior; digests.push(rep); continue; }
    seenDigestIds.set(result.digestId, root.ts);

    const newItems: ParsedItem[] = [];
    const duplicateItems: { ref: string; of: string }[] = [];
    for (const item of result.items) {
      const clash = item.sources.map((s) => opts.parser.sourceKey(s)).map((k) => ({ k, of: seenSources.get(k) })).find((x) => x.of);
      if (clash) { duplicateItems.push({ ref: item.ref, of: clash.of as string }); continue; }
      for (const s of item.sources) seenSources.set(opts.parser.sourceKey(s), result.digestId);
      newItems.push(item);
    }
    rep.itemsAccepted = newItems.length;
    rep.itemsDuplicateSource = duplicateItems.length;
    rep.disposition = "would_ingest";
    digests.push(rep);
    accepted.push({ rootTs: root.ts, posterUserId: root.user as string, posterAppId: root.app_id ?? null, result, newItems, duplicateItems });
  }

  const totals = { would_ingest: 0, rejected_invalid: 0, incomplete_end_missing: 0, rejected_test: 0, duplicate_digest: 0, duplicate_of_stored: 0, fetch_incomplete: 0, untrusted_root: untrustedMarkerRoots.length, itemsWouldIngest: 0 };
  for (const d of digests) { totals[d.disposition]++; if (d.disposition === "would_ingest") totals.itemsWouldIngest += d.itemsAccepted; }

  return {
    report: {
      mode: "dry_run", channel: DIGEST_CHANNEL, generatedAt: (opts.now?.() ?? new Date()).toISOString(),
      historyComplete: hist.complete, scanned: hist.items.length, skipped, untrustedMarkerRoots, digests, totals,
    },
    accepted,
  };
}
