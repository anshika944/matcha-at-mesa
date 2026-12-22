/**
 * Reads the replies in #newsletter-pg digest threads (READ-ONLY, through the injected reader) and records valid clarification answers.
 * It never posts, reacts, edits or deletes anything. The reader it receives has no write methods, and every thread's channel is checked
 * against the guard before it is read, so #general_mesa_squad can never be read here.
 */
import { assertDigestChannel } from "../slack/channels.ts";
import { APPROVER_IDS, tsToIso } from "../slack/approvals/decisions.ts";
import type { ReaderLike } from "../slack/ingest/ingest.ts";
import { parseClarificationText } from "./reply.ts";

export type ClarifyThread = { digest_id: string; channel_id: string; root_ts: string; outbox_ts: string };
export type ClarifyAnswer = { channel: string; thread_ts: string; message_ts: string; user: string; ref: string; field: string; value: string | null; local_reason: string | null; message_at: string };
export interface ClarifyStore {
  /** Digests in an open edition that have at least one SENT missing-information message (outbox_ts = the earliest sent message). */
  openThreads(): Promise<ClarifyThread[]>;
  applyClarification(a: ClarifyAnswer): Promise<{ result: "accepted" | "ignored"; reason?: string }>;
}
export type ClarifySyncReport = {
  dryRun: boolean; threads: number; threadsIncomplete: number; refusedThreads: number; messages: number; answerLines: number;
  accepted: number; wouldApply: number; ignored: Record<string, number>;
};

export async function syncClarifications(o: { reader: ReaderLike; store: ClarifyStore; dryRun?: boolean; approvers?: readonly string[]; today?: Date }): Promise<ClarifySyncReport> {
  const approvers = o.approvers ?? APPROVER_IDS;
  const rep: ClarifySyncReport = { dryRun: !!o.dryRun, threads: 0, threadsIncomplete: 0, refusedThreads: 0, messages: 0, answerLines: 0, accepted: 0, wouldApply: 0, ignored: {} };
  const bump = (k: string) => { rep.ignored[k] = (rep.ignored[k] ?? 0) + 1; };

  for (const th of await o.store.openThreads()) {
    try { assertDigestChannel(th.channel_id); } catch { rep.refusedThreads++; continue; }     // never read any other channel
    rep.threads++;
    const t = await o.reader.replies(th.root_ts);
    if (!t.complete) { rep.threadsIncomplete++; continue; }
    const sorted = [...t.items].sort((a, b) => Number(a.ts) - Number(b.ts));
    for (const m of sorted) {
      if (m.ts === th.root_ts || Number(m.ts) <= Number(th.outbox_ts)) continue;       // only replies written AFTER our request message
      if (m.thread_ts !== th.root_ts) { bump("not_in_digest_thread"); continue; }
      if (m.bot_id || m.app_id) { bump("bot_message"); continue; }
      if (m.subtype) { bump(`subtype:${m.subtype}`); continue; }
      if (m.edited) { bump("edited_message"); continue; }                              // taken as first read; edits are never re-evaluated
      const text = typeof m.text === "string" ? m.text : "";
      const parsed = parseClarificationText(text, o.today);
      if (parsed.kind === "not_an_answer") continue;                                   // ordinary chat, including approve / reject replies
      rep.messages++;
      const user = m.user ?? "";
      if (parsed.kind === "malformed") { bump(`malformed:${parsed.reason}`); continue; }
      for (const a of parsed.answers) {
        rep.answerLines++;
        // The VALUE of a message from anyone but an approver is never sent anywhere; only the fact of the attempt is recorded.
        const authorised = approvers.includes(user);
        if (o.dryRun) {
          if (!authorised) bump("unauthorised_user"); else if (a.localReason) bump(a.localReason); else rep.wouldApply++;
          continue;
        }
        const r = await o.store.applyClarification({
          channel: th.channel_id, thread_ts: th.root_ts, message_ts: m.ts, user, ref: a.ref, field: a.field,
          value: authorised && !a.localReason ? a.value : null, local_reason: a.localReason, message_at: tsToIso(m.ts),
        });
        if (r.result === "accepted") rep.accepted++; else bump(r.reason ?? "ignored");
      }
    }
  }
  return rep;
}
