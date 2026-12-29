import type { SupabaseClient } from "@supabase/supabase-js";
import type { PipelineStore } from "./pipeline.ts";

const REVIEW_STATES = ["draft", "draft_generated", "content_ready", "awaiting_admin_approval", "changes_requested", "approved"];

/** Production store. Must be given a SERVICE-ROLE client: the three RPCs are executable by service_role only. */
export function createSupabaseStore(sb: SupabaseClient): PipelineStore {
  const unwrap = <T>(r: { data: T | null; error: { message: string } | null }, what: string): T => {
    if (r.error || r.data === null) throw new Error(`${what} failed`);          // message only: never echo row contents
    return r.data;
  };
  return {
    async knownDigestIds() {
      const rows = unwrap(await sb.from("slack_digests").select("digest_id").eq("ingest_status", "drafted"), "known digests");
      return new Set(rows.map((r: { digest_id: string }) => r.digest_id));
    },
    async knownSourceKeys() {
      const rows = unwrap(await sb.from("digest_item_sources").select("source_key, digest_items(slack_digests(digest_id, ingest_status))"), "known sources") as unknown as { source_key: string; digest_items: { slack_digests: { digest_id: string; ingest_status: string } } | null }[];
      // Only sources of FULLY DRAFTED digests count as known. A digest that was ingested but not yet drafted must be resumable.
      return new Map(rows.filter((r) => r.digest_items?.slack_digests?.ingest_status === "drafted").map((r) => [r.source_key, r.digest_items!.slack_digests.digest_id]));
    },
    async ingest(p) {
      const r = unwrap(await sb.rpc("ingest_digest", { p }), "ingest_digest") as { status: "stored" | "duplicate_digest" | "duplicate_source" };
      return { status: r.status };
    },
    async createDrafts(p) {
      return unwrap(await sb.rpc("create_drafts", { p }), "create_drafts") as { edition_id: string; slug: string; created: number; skipped: number };
    },
    async ensureRequests(digestId) {
      return unwrap(await sb.rpc("ensure_requests", { p_digest_id: digestId }), "ensure_requests") as { request_id: string; ref: string; section_key: string; fields: string[] }[];
    },
    async enqueueOutbox(p) {
      const r = unwrap(await sb.rpc("enqueue_outbox", { p }), "enqueue_outbox") as { status: "queued" | "duplicate" };
      return { status: r.status };
    },
    async workflowFacts(digestId) {
      const r = await sb.rpc("digest_workflow_facts", { p_digest_id: digestId });
      // Migration 3h not applied yet: no app-collected digests exist, so behave as before.
      if (r.error && (r.error.code === "PGRST202" || /could not find the function|does not exist/i.test(r.error.message))) return null;
      if (r.error) throw new Error("digest_workflow_facts failed");
      return r.data as never;
    },
    async listSourcesToCheck() {
      const rows = unwrap(await sb.from("digest_item_sources").select("source_key, message_ts, thread_ts, text_verbatim, source_state, digest_items(newsletter_stories(editorial_status, newsletter_editions(status)))").eq("source_kind", "slack").neq("source_state", "deleted"), "sources to check") as unknown as { source_key: string; message_ts: string | null; thread_ts: string | null; text_verbatim: string | null; digest_items: { newsletter_stories: { newsletter_editions: { status: string } | null } | null } | null }[];
      return rows.filter((r) => r.message_ts && r.text_verbatim !== null && r.digest_items?.newsletter_stories?.newsletter_editions && REVIEW_STATES.includes(r.digest_items.newsletter_stories.newsletter_editions.status))
        .map((r) => ({ source_key: r.source_key, message_ts: r.message_ts as string, thread_ts: r.thread_ts, text_verbatim: r.text_verbatim as string }));
    },
    async recordSourceChange(key, state, newHash) {
      const r = unwrap(await sb.rpc("record_source_change", { p_source_key: key, p_state: state, p_new_hash: newHash ?? null }), "record_source_change") as { result: string };
      return { result: r.result };
    },
    async openDigests() {
      const rows = unwrap(await sb.from("slack_digests").select("digest_id, root_ts, newsletter_editions(status)").eq("ingest_status", "drafted"), "open digests") as unknown as { digest_id: string; root_ts: string; newsletter_editions: { status: string } | null }[];
      return rows.filter((r) => r.newsletter_editions && REVIEW_STATES.includes(r.newsletter_editions.status)).map((r) => ({ digest_id: r.digest_id, root_ts: r.root_ts }));
    },
    async applyDecision(a) {
      const r = unwrap(await sb.rpc("apply_slack_decision", {
        p_channel: a.channel, p_thread_ts: a.threadTs, p_message_ts: a.messageTs, p_user: a.user, p_decision: a.decision, p_comment: a.comment, p_message_at: a.messageAt,
      }), "apply_slack_decision") as { result: "applied" | "ignored"; reason?: string };
      return r;
    },
  };
}
