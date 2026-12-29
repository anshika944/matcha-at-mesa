/**
 * Source collection (READ-ONLY). Reads newsletter-relevant messages from the SOURCE channel #general_mesa_squad
 * (C04RK5MMX18), puts each into one of the four sections, and builds an app-collected digest in the same shape the
 * rest of the pipeline already understands. It never calls a Slack write method (the reader it receives has none),
 * never invents text (every item carries the original message, its timestamp and its permalink), and never decides
 * that anything is true: gaps are left for the missing-information step.
 *
 * Categorisation is rule based and deterministic. It is only a starting hint: the AI step may move a story, and an
 * admin can always change it. A message that matches no rule is not collected (it is counted, never stored).
 */
import { createHash } from "node:crypto";
import {
  DIGEST_MARKER, SECTION_KEY, WORKSPACE_URL, expectedPermalink, expectedReplyPermalink, normaliseSlackText, sourceKey, tsToIso,
  type DigestHeader, type DigestResult, type DigestSection, type ParsedFile, type ParsedItem, type ParsedSlackSource, type ParsedThreadReply,
} from "../digest/parse-digest.ts";
import { NEWSLETTER_CHANNEL_ID, SOURCE_CHANNEL_ID } from "../constants.ts";
import type { AcceptedDigest, DigestReport, IngestReport, RawMsg, ReaderLike } from "./ingest.ts";

export const COLLECTOR_POSTER_ID = "COLLECTOR";
const MAX_ITEMS = 60;
const MIN_TEXT = 15;
const COLLECTABLE_SUBTYPES = new Set(["file_share", "thread_broadcast"]);

type SectionKey = "news" | "inside" | "students" | "mentors";
const SECTION_OF: Record<SectionKey, DigestSection> = { news: "mesa_in_the_news", inside: "inside_mesa", students: "student_spotlight", mentors: "mentor_spotlight" };

/** Keyword rules. Each match adds one point to its section; the highest score wins, ties go to the more specific section. */
const RULES: { key: SectionKey; words: RegExp }[] = [
  { key: "mentors", words: /\b(mentor|mentors|mentorship|mentee|guest (speaker|session)|industry expert|joined (us )?as (a )?mentor)\b/gi },
  { key: "students", words: /\b(student|students|placed|placement|internship|intern|offer letter|hackathon|winner|won|cohort|batch|alumni|alumnus|graduat\w*|scholarship|achiev\w*|topper|ranked)\b/gi },
  { key: "news", words: /\b(featured in|press|media|coverage|article|interview|published|newspaper|magazine|podcast|mentioned in|times of india|economic times|yourstory|inc42)\b/gi },
  { key: "inside", words: /\b(announce\w*|workshop|event|launch\w*|welcome|webinar|masterclass|programme|program|partnership|campus|celebrat\w*|session|town ?hall|update|new (faculty|hire|team member)|office)\b/gi },
];
const PRIORITY: SectionKey[] = ["mentors", "students", "news", "inside"];

export function categorise(text: string, hasFiles: boolean): { key: SectionKey; section: DigestSection; score: number } | null {
  const t = normaliseSlackText(text);
  const scores = new Map<SectionKey, number>();
  for (const r of RULES) { const m = t.match(r.words); if (m) scores.set(r.key, new Set(m.map((x) => x.toLowerCase())).size); }
  if (/https?:\/\//i.test(t) && (scores.has("news") || /\b(article|press|featured)\b/i.test(t))) scores.set("news", (scores.get("news") ?? 0) + 1);
  if (hasFiles && scores.size === 0) return null;                      // a bare attachment says nothing about its topic
  if (!scores.size) return null;
  const best = PRIORITY.reduce<SectionKey | null>((acc, k) => (scores.has(k) && (acc === null || (scores.get(k) as number) > (scores.get(acc) as number)) ? k : acc), null) as SectionKey;
  return { key: best, section: SECTION_OF[best], score: scores.get(best) as number };
}

const isTs = (v: unknown): v is string => typeof v === "string" && /^\d{10}\.\d{6}$/.test(v);
const filesOf = (m: RawMsg): ParsedFile[] => (Array.isArray(m.files) ? (m.files as Record<string, unknown>[]) : [])
  .filter((f) => typeof f?.id === "string")
  .map((f) => ({ file_id: String(f.id), name: typeof f.name === "string" ? f.name : null, mimetype: typeof f.mimetype === "string" ? f.mimetype : null, size: typeof f.size === "number" ? f.size : null }));

/** The date used in the digest id: today in India (the project's timezone). */
export function istDate(now: Date): string {
  return new Date(now.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10).replace(/-/g, "");
}
/** The newsletter the run is for. A run on the 20th prepares NEXT month's edition. */
export function nextEditionKey(now: Date): string {
  const d = new Date(now.getTime() + 5.5 * 3600_000);
  const y = d.getUTCMonth() === 11 ? d.getUTCFullYear() + 1 : d.getUTCFullYear();
  const m = (d.getUTCMonth() + 1) % 12 + 1;
  return `${y}-${String(m).padStart(2, "0")}`;
}

export type CollectOptions = {
  /** Must be bound to the SOURCE channel. */
  reader: ReaderLike & { channelId?: string };
  now?: () => Date;
  /** Slack ts to start from (inclusive). Default: 35 days before now. */
  oldest?: string;
  editionKey?: string;
  workspaceUrl?: string;
  knownDigestIds?: ReadonlySet<string>;
  knownSourceKeys?: ReadonlyMap<string, string>;
};

export async function collectSourceDigest(opts: CollectOptions): Promise<{ report: IngestReport; accepted: AcceptedDigest[] }> {
  if (opts.reader.channelId !== undefined && opts.reader.channelId !== SOURCE_CHANNEL_ID) throw new Error("The collector needs a reader bound to the source channel.");
  const now = (opts.now ?? (() => new Date()))();
  const ws = opts.workspaceUrl ?? WORKSPACE_URL;
  const editionKey = opts.editionKey ?? nextEditionKey(now);
  const digestId = `MBD-${editionKey}-${istDate(now)}`;
  const known = opts.knownSourceKeys ?? new Map<string, string>();
  const oldest = opts.oldest ?? `${Math.floor(now.getTime() / 1000) - 35 * 86400}.000000`;
  const skipped = { notDigest: 0, systemMessages: 0, thread_replies_in_history: 0 };
  const base: IngestReport = {
    mode: "dry_run", channel: SOURCE_CHANNEL_ID, generatedAt: now.toISOString(), historyComplete: false, scanned: 0, skipped, untrustedMarkerRoots: [], digests: [],
    totals: { would_ingest: 0, rejected_invalid: 0, incomplete_end_missing: 0, rejected_test: 0, duplicate_digest: 0, duplicate_of_stored: 0, fetch_incomplete: 0, untrusted_root: 0, itemsWouldIngest: 0 },
  };
  const dr = (over: Partial<DigestReport>): DigestReport => ({ rootTs: "", digestId, disposition: "would_ingest", parserStatus: null, messages: 0, repliesDroppedUntrustedApp: 0, itemsAccepted: 0,
    itemsQuarantined: 0, itemsDuplicateSource: 0, errorCodes: [], warningCodes: [], ...over });

  const h = await opts.reader.history({ oldest });
  base.historyComplete = h.complete;
  base.scanned = h.items.length;
  if (!h.complete) {                                                       // fail closed: a partial scan could drop messages
    base.digests.push(dr({ disposition: "fetch_incomplete", errorCodes: ["history_incomplete"] })); base.totals.fetch_incomplete++;
    return { report: base, accepted: [] };
  }
  if (opts.knownDigestIds?.has(digestId)) {
    base.digests.push(dr({ disposition: "duplicate_digest" })); base.totals.duplicate_digest++;
    return { report: base, accepted: [] };
  }

  type Cand = { m: RawMsg; cat: NonNullable<ReturnType<typeof categorise>>; files: ParsedFile[]; text: string };
  const cands: Cand[] = [];
  const seen = new Set<string>();
  let duplicateSource = 0;
  for (const m of [...h.items].sort((a, b) => Number(a.ts) - Number(b.ts))) {
    if (!isTs(m.ts) || seen.has(m.ts)) continue;
    seen.add(m.ts);
    if (m.thread_ts && m.thread_ts !== m.ts && m.subtype !== "thread_broadcast") { skipped.thread_replies_in_history++; continue; }
    if (m.subtype && !COLLECTABLE_SUBTYPES.has(m.subtype)) { skipped.systemMessages++; continue; }
    if (m.bot_id || !m.user) { skipped.systemMessages++; continue; }          // only people's messages are newsletter content
    const text = normaliseSlackText(m.text ?? "").trim();
    const files = filesOf(m);
    if (text.length < MIN_TEXT && files.length === 0) { skipped.notDigest++; continue; }
    const cat = categorise(text, files.length > 0);
    if (!cat) { skipped.notDigest++; continue; }
    if (known.has(`slack:${SOURCE_CHANNEL_ID}:${m.ts}`)) { duplicateSource++; continue; }
    cands.push({ m, cat, files, text });
  }
  const chosen = cands.slice(0, MAX_ITEMS);
  if (!chosen.length) {
    base.digests.push(dr({ disposition: duplicateSource ? "duplicate_of_stored" : "would_ingest", itemsDuplicateSource: duplicateSource }));
    if (duplicateSource) base.totals.duplicate_of_stored++;
    return { report: base, accepted: [] };
  }

  const items: ParsedItem[] = [];
  let replyCount = 0;
  for (let i = 0; i < chosen.length; i++) {
    const { m, cat, files, text } = chosen[i];
    const ref = `${editionKey}-${String(i + 1).padStart(3, "0")}`;
    const permalink = expectedPermalink(SOURCE_CHANNEL_ID, m.ts, ws);
    const src: ParsedSlackSource = {
      kind: "slack", channel_id: SOURCE_CHANNEL_ID, message_ts: m.ts, thread_ts: null, author_user_id: typeof m.user === "string" ? m.user : null, author_display_name: null,
      permalink, permalink_reported: permalink, permalink_corrected: false, permalink_method: "constructed", slack_existence_verified: false, posted_at: tsToIso(m.ts),
      text_verbatim: text, files, files_status: files.length ? "listed" : "none",
    };
    let replies: ParsedThreadReply[] = []; let status: ParsedItem["thread_replies_status"] = "none";
    if (Number(m.reply_count ?? 0) > 0) {
      const t = await opts.reader.replies(m.ts);
      status = t.complete ? "complete" : "truncated";
      replies = t.items.filter((r) => isTs(r.ts) && r.ts !== m.ts && !r.bot_id && r.user && (!r.subtype || COLLECTABLE_SUBTYPES.has(r.subtype))).map((r) => ({
        message_ts: r.ts, thread_ts: m.ts, author_user_id: typeof r.user === "string" ? r.user : null, permalink: expectedReplyPermalink(SOURCE_CHANNEL_ID, r.ts, m.ts, ws),
        permalink_reported: expectedReplyPermalink(SOURCE_CHANNEL_ID, r.ts, m.ts, ws), permalink_corrected: false, text_verbatim: normaliseSlackText(r.text ?? "").trim(),
      })).filter((r) => r.text_verbatim.length > 0);
      replyCount += replies.length;
    }
    items.push({
      ref, section: cat.section, sectionKey: SECTION_KEY[cat.section], summary_ai: text.length > 400 ? `${text.slice(0, 397)}...` : text, sources: [src],
      thread_replies: replies, thread_replies_status: status, related_refs: [], flags: ["collected_by_rules"], unavailable: [], replyTs: replies.map((r) => r.message_ts),
    });
  }

  const lastTs = chosen[chosen.length - 1].m.ts;
  const header: DigestHeader = {
    schema: DIGEST_MARKER, digest_id: digestId, edition: { id: editionKey, number: Number(editionKey.replace("-", "")), release_date: `${editionKey}-01` },
    scan: { channel_id: SOURCE_CHANNEL_ID, from: tsToIso(oldest), to: now.toISOString() }, item_count: items.length, excluded_count: skipped.notDigest, generated_by: "collector",
  };
  const result: DigestResult = {
    status: "complete", ingestable: true, digestId, isTest: false, header, items, quarantined: [], issues: [],
    counts: { expectedItems: items.length, itemReplies: replyCount, distinctItems: items.length, accepted: items.length, quarantined: 0 },
  };
  const accepted: AcceptedDigest = {
    rootTs: lastTs, posterUserId: COLLECTOR_POSTER_ID, posterAppId: null, result, newItems: items, duplicateItems: [], channelId: NEWSLETTER_CHANNEL_ID,
  };
  base.digests.push(dr({ rootTs: lastTs, messages: chosen.length, itemsAccepted: items.length, itemsDuplicateSource: duplicateSource, parserStatus: "complete" }));
  base.totals.would_ingest++; base.totals.itemsWouldIngest += items.length;
  return { report: base, accepted: [accepted] };
}

// ───────────────────────────── edits and deletions ─────────────────────────────

export type StoredSource = { source_key: string; message_ts: string; thread_ts: string | null; text_verbatim: string };
export type SourceFinding = { source_key: string; state: "current" | "edited" | "deleted"; new_hash?: string };
export type SourceCheckReport = { checked: number; unchanged: number; edited: number; deleted: number; lookupFailures: number; findings: SourceFinding[] };

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const norm = (s: string) => normaliseSlackText(s).trim();

/**
 * Looks each stored source message up again. A lookup that FAILS (rate limit, network) is never treated as a deletion:
 * it is counted and left for the next run. Only "Slack answered and the message is not there" means deleted.
 */
export async function checkSources(o: { reader: { messageAt(ts: string, threadTs?: string | null): Promise<{ found: true; message: RawMsg } | { found: false }> }; sources: readonly StoredSource[] }): Promise<SourceCheckReport> {
  const rep: SourceCheckReport = { checked: 0, unchanged: 0, edited: 0, deleted: 0, lookupFailures: 0, findings: [] };
  for (const s of o.sources) {
    if (!s.source_key.startsWith(`slack:${SOURCE_CHANNEL_ID}:`)) continue;       // only the source channel is ever looked up
    rep.checked++;
    let r;
    try { r = await o.reader.messageAt(s.message_ts, s.thread_ts); } catch { rep.lookupFailures++; continue; }
    if (!r.found) { rep.deleted++; rep.findings.push({ source_key: s.source_key, state: "deleted" }); continue; }
    if (norm(r.message.text ?? "") !== norm(s.text_verbatim)) { rep.edited++; rep.findings.push({ source_key: s.source_key, state: "edited", new_hash: sha256(norm(r.message.text ?? "")) }); continue; }
    rep.unchanged++; rep.findings.push({ source_key: s.source_key, state: "current" });
  }
  return rep;
}

export { sourceKey };
