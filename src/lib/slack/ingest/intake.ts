/**
 * Routine hand-off (HTTP intake). The Claude routine reads #general_mesa_squad with ITS OWN Slack connection and sends the digest to the app
 * as the same texts it would otherwise have posted in Slack: one root text, one text per item, one end text. The app never receives or needs
 * any Slack credential for this path.
 *
 * Trust comes from the authenticated request (see src/lib/intake/auth.ts), not from any field in the body. Every message is parsed by the SAME
 * strict parser used for Slack threads, so provenance (message timestamps, permalinks, author ids, verbatim text) is validated identically.
 * Nothing here approves, publishes or marks consent: the result is a draft digest, exactly like a collected one.
 *
 * The digest has no Slack message of its own, so it is stored as an app-collected digest (poster COLLECTOR). Its first outbox message
 * (draft_shared) in #newsletter-pg then becomes the thread, as for the collector (migration 3h).
 */
import { parseDigestThread, sourceKey, TRUSTED_POSTER_IDS } from "../digest/parse-digest.ts";
import type { DigestMessage, ParseOptions } from "../digest/parse-digest.ts";
import { DIGEST_CHANNEL_ID } from "../constants.ts";
import type { AcceptedDigest, Disposition } from "./ingest.ts";

export const COLLECTOR_POSTER = "COLLECTOR";
export const MAX_BODY_BYTES = 1_000_000;
export const MAX_MESSAGES = 250;
export const MAX_MESSAGE_CHARS = 20_000;

export type IntakeReport = {
  digestId: string | null; disposition: Disposition; parserStatus: string | null; messages: number;
  itemsAccepted: number; itemsQuarantined: number; itemsDuplicateSource: number; errorCodes: string[]; warningCodes: string[];
};

export type BodyCheck = { ok: true; messages: string[] } | { ok: false; code: "not_an_object" | "messages_missing" | "too_many_messages" | "message_not_text" | "message_too_long" | "too_few_messages" };

/** Shape check only. Content is judged by the parser. Never echoes any of the text. */
export function validateIntakeBody(raw: unknown): BodyCheck {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, code: "not_an_object" };
  const m = (raw as { messages?: unknown }).messages;
  if (!Array.isArray(m)) return { ok: false, code: "messages_missing" };
  if (m.length < 2) return { ok: false, code: "too_few_messages" };
  if (m.length > MAX_MESSAGES) return { ok: false, code: "too_many_messages" };
  for (const x of m) {
    if (typeof x !== "string" || !x.trim()) return { ok: false, code: "message_not_text" };
    if (x.length > MAX_MESSAGE_CHARS) return { ok: false, code: "message_too_long" };
  }
  return { ok: true, messages: m as string[] };
}

const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0); };

/**
 * Synthetic, strictly increasing timestamps for the hand-off messages (the parser needs an order). They identify NO Slack message and are
 * stored only as the thread placeholder that the draft_shared message replaces. Source message timestamps come from the items themselves.
 */
export function syntheticThread(messages: readonly string[], now: Date): DigestMessage[] {
  const sec = Math.floor(now.getTime() / 1000);
  const base = 1000 + (hash(messages[0] ?? "") % 800_000);
  const rootTs = `${sec}.${String(base).padStart(6, "0")}`;
  return messages.map((text, i) => ({ ts: i === 0 ? rootTs : `${sec}.${String(base + i).padStart(6, "0")}`, thread_ts: i === 0 ? null : rootTs, user: TRUSTED_POSTER_IDS[0], bot_id: null, subtype: null, text }));
}

export function acceptIntake(o: {
  messages: readonly string[]; now?: () => Date; parseOptions?: ParseOptions;
  knownDigestIds?: ReadonlySet<string>; knownSourceKeys?: ReadonlyMap<string, string>;
}): { report: IntakeReport; accepted: AcceptedDigest[] } {
  const thread = syntheticThread(o.messages, o.now?.() ?? new Date());
  const result = parseDigestThread(thread, o.parseOptions ?? {});
  const codes = (sev: string) => [...new Set(result.issues.filter((i) => i.severity === sev).map((i) => i.code))];
  const rep: IntakeReport = { digestId: result.digestId, disposition: "rejected_invalid", parserStatus: result.status, messages: thread.length, itemsAccepted: 0, itemsQuarantined: result.counts.quarantined, itemsDuplicateSource: 0, errorCodes: codes("error"), warningCodes: codes("warning") };
  if (result.status === "rejected_test" || result.status === "test" || result.isTest) return { report: { ...rep, disposition: "rejected_test" }, accepted: [] };
  if (result.status === "incomplete") return { report: { ...rep, disposition: "incomplete_end_missing" }, accepted: [] };
  if (result.status !== "complete" || !result.ingestable || !result.digestId) return { report: rep, accepted: [] };
  if (o.knownDigestIds?.has(result.digestId)) return { report: { ...rep, disposition: "duplicate_of_stored" }, accepted: [] };
  const seen = new Map(o.knownSourceKeys ?? []);
  const newItems = [], duplicateItems: { ref: string; of: string }[] = [];
  for (const item of result.items) {
    const clash = item.sources.map((s) => ({ k: sourceKey(s) })).map((x) => ({ ...x, of: seen.get(x.k) })).find((x) => x.of);
    if (clash) { duplicateItems.push({ ref: item.ref, of: clash.of as string }); continue; }
    for (const s of item.sources) seen.set(sourceKey(s), result.digestId);
    newItems.push(item);
  }
  rep.itemsAccepted = newItems.length; rep.itemsDuplicateSource = duplicateItems.length; rep.disposition = "would_ingest";
  return { report: rep, accepted: [{ channelId: DIGEST_CHANNEL_ID, rootTs: thread[0].ts, posterUserId: COLLECTOR_POSTER, posterAppId: null, result, newItems, duplicateItems }] };
}
