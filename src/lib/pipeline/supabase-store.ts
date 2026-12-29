import type { SupabaseClient } from "@supabase/supabase-js";
import type { PipelineStore } from "./pipeline.ts";
import type { CollectStore } from "../collect/collect.ts";
import type { ReviewStore } from "../review/review.ts";
import type { ChannelState, ChannelStore } from "../review/setup-home.ts";
import type { RewriteStore, RewriteWork } from "../review/rewrite.ts";
import type { ParsedItem } from "../slack/digest/parse-digest.ts";

const REVIEW_STATES = ["draft", "draft_generated", "content_ready", "awaiting_admin_approval", "changes_requested", "approved"];

/** Production store. Must be given a SERVICE-ROLE client: the three RPCs are executable by service_role only. */
export function createSupabaseStore(sb: SupabaseClient): PipelineStore & CollectStore & ReviewStore & RewriteStore & ChannelStore {
  const rpc = async (name: string, args?: Record<string, unknown>) => {
    const r = await sb.rpc(name, args);
    if (r.error) throw new Error(`${name} failed`);
    return r.data;
  };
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
    async pendingDigests() { return (await rpc("pending_digests")) as { digest_id: string; items: ParsedItem[] }[]; },
    async collectState() { return (await rpc("collect_state")) as Awaited<ReturnType<CollectStore["collectState"]>>; },
    async knownSources(keys) { return (await rpc("known_sources", { p_keys: keys })) as string[]; },
    async reviewState() { return (await rpc("review_state")) as Awaited<ReturnType<ReviewStore["reviewState"]>>; },
    async recordCard(c) { await rpc("record_card", { p: c }); },
    async applyClick(c) { return (await rpc("apply_review_click", { p: c })) as Awaited<ReturnType<ReviewStore["applyClick"]>>; },
    async channels() { return (await rpc("channel_settings")) as ChannelState; },
    async saveChannels(p) { return (await rpc("save_channels", { p })) as Awaited<ReturnType<ChannelStore["saveChannels"]>>; },
    async rewriteWork(storyId) { return (await rpc("refine_work", { p_story: storyId ?? null })) as RewriteWork[]; },
    async applyRewrite(p) { return (await rpc("apply_rewrite", { p })) as { result: string; reason?: string }; },
    async rewriteFailed(approvalId, code) { await rpc("record_rewrite_failure", { p_approval: approvalId, p_code: code }); },
    async ensureRequests(digestId) {
      return unwrap(await sb.rpc("ensure_requests", { p_digest_id: digestId }), "ensure_requests") as { request_id: string; ref: string; section_key: string; fields: string[] }[];
    },
    async enqueueOutbox(p) {
      const r = unwrap(await sb.rpc("enqueue_outbox", { p }), "enqueue_outbox") as { status: "queued" | "duplicate" };
      return { status: r.status };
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
