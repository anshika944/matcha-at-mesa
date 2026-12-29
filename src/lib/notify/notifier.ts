/** Drains the outbox through an injected poster. Pure orchestration: the store and poster are dependencies. */
import type { PostResult } from "../slack/poster.ts";
import { assertWriteChannel } from "../slack/channels.ts";
import { scanOutbound } from "./outbound-scan.ts";
import { buildApprovalBlocks } from "./messages.ts";

export type OutboxRow = { id: string; kind: string; digest_id: string; channel_id: string; thread_ts: string | null; body: string; attempts: number };
export interface OutboxStore {
  /** Read-only: rows that WOULD be sent. Used by dry runs. Claims nothing. */
  peekQueued(): Promise<OutboxRow[]>;
  claim(limit: number): Promise<OutboxRow[]>;
  markSent(id: string, slackTs: string): Promise<void>;
  markFailed(id: string, code: string, retry: boolean, retryAfterSeconds?: number): Promise<void>;
}
export type NotifierReport = { dryRun: boolean; wouldSend?: number; claimed: number; sent: number; retried: number; failed: number };

export async function runNotifier(o: {
  store: OutboxStore; poster: { postMessage(a: { channel: string; threadTs?: string | null; text: string; blocks?: unknown[] }): Promise<PostResult> } | null;
  dryRun: boolean; limit?: number; sleep?: (ms: number) => Promise<void>;
}): Promise<NotifierReport> {
  if (o.dryRun) return { dryRun: true, wouldSend: (await o.store.peekQueued()).length, claimed: 0, sent: 0, retried: 0, failed: 0 };
  if (!o.poster) throw new Error("a poster is required for a real run");
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const rows = await o.store.claim(o.limit ?? 5);
  const rep: NotifierReport = { dryRun: false, claimed: rows.length, sent: 0, retried: 0, failed: 0 };
  let first = true;
  for (const r of rows) {
    if (!first) await sleep(1100);                                                       // Slack: about one message per second per channel
    first = false;
    try { assertWriteChannel(r.channel_id); } catch { await o.store.markFailed(r.id, "wrong_channel", false); rep.failed++; continue; }
    if (scanOutbound(r.body).length) { await o.store.markFailed(r.id, "outbound_scan", false); rep.failed++; continue; }
    let res: PostResult;
    try { res = await o.poster.postMessage({ channel: r.channel_id, threadTs: r.thread_ts, text: r.body, ...(r.kind === "approval_request" ? { blocks: buildApprovalBlocks(r.id, r.body) } : {}) }); }
    catch { await o.store.markFailed(r.id, "refused", false); rep.failed++; continue; }
    if (res.ok) { await o.store.markSent(r.id, res.ts); rep.sent++; continue; }
    // An ambiguous result (timeout, 5xx) may have been delivered: never retry it. Leave it for a person to check.
    const retry = res.retryable && !res.ambiguous;
    await o.store.markFailed(r.id, res.code, retry, res.retryAfterSeconds);
    if (retry) rep.retried++; else rep.failed++;
  }
  return rep;
}
