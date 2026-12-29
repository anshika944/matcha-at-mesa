import type { SupabaseClient } from "@supabase/supabase-js";
import type { OutboxRow, OutboxStore } from "../notify/notifier.ts";

/** Production outbox store. Needs a SERVICE-ROLE client: the outbox functions are executable by service_role only. */
export function createSupabaseOutboxStore(sb: SupabaseClient): OutboxStore {
  const ok = <T,>(r: { data: T | null; error: { message: string } | null }, what: string): T => { if (r.error || r.data === null) throw new Error(`${what} failed`); return r.data; };
  return {
    async peekQueued() {
      return ok(await sb.from("slack_outbox").select("id, kind, digest_id, channel_id, thread_ts, body, attempts").eq("status", "queued").order("created_at"), "peek outbox") as OutboxRow[];
    },
    async claim(limit) { return ok(await sb.rpc("claim_outbox", { p_limit: limit }), "claim_outbox") as OutboxRow[]; },
    async markSent(id, ts) { ok(await sb.rpc("mark_outbox_sent", { p_id: id, p_slack_ts: ts }), "mark_outbox_sent"); },
    async markFailed(id, code, retry, retryAfterSeconds = 60) { ok(await sb.rpc("mark_outbox_failed", { p_id: id, p_code: code, p_retry: retry, p_retry_after_seconds: retryAfterSeconds }), "mark_outbox_failed"); },
  };
}
