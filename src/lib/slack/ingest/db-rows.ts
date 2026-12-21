/**
 * Pure mapping from an accepted digest to the rows PROPOSED in migration 3a (slack_digests, digest_items,
 * digest_item_sources). No I/O. The tables do not exist in the live database until migration 3a is approved
 * and applied, so persist.ts is feature-flagged off.
 */
import type { ParsedItem, ParsedSource } from "../digest/parse-digest";
import type { AcceptedDigest } from "./ingest";

export type DigestRow = {
  digest_id: string; edition_key: string; channel_id: string; root_ts: string; poster_user_id: string; poster_app_id: string | null;
  header: unknown; ingest_status: "ingested"; items_accepted: number; items_quarantined: number; parser_warnings: unknown; is_test: false;
};
export type ItemRow = { ref: string; section_key: string; summary_ai: string; flags: string[]; related_refs: string[]; reply_ts: string[]; parsed: unknown; processing_status: "received" };
export type SourceRow = {
  item_ref: string; source_key: string; source_kind: "slack" | "web_press";
  slack_channel_id: string | null; message_ts: string | null; thread_ts: string | null; author_user_id: string | null; author_display_name: string | null;
  permalink: string | null; permalink_reported: string | null; permalink_corrected: boolean | null; slack_existence_verified: false; posted_at: string | null;
  text_verbatim: string | null; files: unknown; url: string | null; publisher: string | null; published_date: string | null; published_date_reported: string | null;
};
export type DigestRows = { digest: DigestRow; items: ItemRow[]; sources: SourceRow[] };

export function toDigestRows(d: AcceptedDigest, digestChannelId: string, sourceKey: (s: ParsedSource) => string): DigestRows {
  const r = d.result;
  if (!r.ingestable || r.isTest || !r.header || !r.digestId) throw new Error("Refusing to map a digest that is not ingestable.");
  const items = d.newItems;
  const sources: SourceRow[] = [];
  for (const it of items) for (const s of it.sources) sources.push(sourceRow(it, s, sourceKey));
  return {
    digest: {
      digest_id: r.digestId, edition_key: r.header.edition.id, channel_id: digestChannelId, root_ts: d.rootTs,
      poster_user_id: d.posterUserId, poster_app_id: d.posterAppId, header: r.header, ingest_status: "ingested",
      items_accepted: items.length, items_quarantined: r.counts.quarantined,
      parser_warnings: r.issues.filter((i) => i.severity === "warning").map((i) => ({ code: i.code, ref: i.ref ?? null })), is_test: false,
    },
    items: items.map((it) => ({ ref: it.ref, section_key: it.sectionKey, summary_ai: it.summary_ai, flags: it.flags, related_refs: it.related_refs, reply_ts: it.replyTs, parsed: it, processing_status: "received" as const })),
    sources,
  };
}

function sourceRow(it: ParsedItem, s: ParsedSource, sourceKey: (s: ParsedSource) => string): SourceRow {
  const common = { item_ref: it.ref, source_key: sourceKey(s), slack_existence_verified: false as const };
  if (s.kind === "slack") {
    return { ...common, source_kind: "slack", slack_channel_id: s.channel_id, message_ts: s.message_ts, thread_ts: s.thread_ts, author_user_id: s.author_user_id, author_display_name: s.author_display_name,
      permalink: s.permalink, permalink_reported: s.permalink_reported, permalink_corrected: s.permalink_corrected, posted_at: s.posted_at, text_verbatim: s.text_verbatim, files: s.files,
      url: null, publisher: null, published_date: null, published_date_reported: null };
  }
  return { ...common, source_kind: "web_press", slack_channel_id: null, message_ts: null, thread_ts: null, author_user_id: null, author_display_name: null, permalink: null, permalink_reported: null,
    permalink_corrected: null, posted_at: null, text_verbatim: s.headline_verbatim, files: [], url: s.url, publisher: s.publisher, published_date: s.published_date, published_date_reported: s.published_date_reported };
}
