/**
 * Feature flags. Every unfinished or externally-dependent integration is OFF unless explicitly enabled
 * in the server environment. Flags are read at call time so tests can change them.
 *
 *   SLACK_INGEST_ENABLED   "1" lets server code read #newsletter-pg (read-only). Default off.
 *   DB_INGEST_ENABLED      "1" lets ingestion WRITE digest rows to Supabase. Requires migration 3 to be applied. Default off.
 *   AI_PROVIDER            "mock" (default) or "anthropic". "anthropic" also needs ANTHROPIC_API_KEY.
 *   FEATURE_APPROVALS      "1" shows approval controls in the dashboard. Default off.
 *   FEATURE_PUBLISHING     "1" enables the manual publish / rollback actions. Default off.
 *   NOTIFY_QUEUE_ENABLED   "1" lets ingestion create missing-information requests and QUEUE one message row per digest in the
 *                          database (needs migration 3d). Default off. It sends NOTHING: no real Slack poster is wired anywhere,
 *                          and there is deliberately no flag or token setting that would post. That needs the owner's approval.
 *   FEATURE_FAILURE_ALERTS "1" would let a failed run build an alert message for #newsletter-pg. Default off. No sender is wired, so even when on
 *                          it posts nothing; it exists so the owner can approve the wiring as its own step.
 *   CLARIFY_REPLIES_ENABLED "1" only changes the wording of the queued message (it explains how to answer in the thread). Reading replies and
 *                          regenerating drafts have NO entry point yet (no route, no cron): they are library code, tested on fakes. Default off.
 */
type Env = Record<string, string | undefined>;
const on = (v: string | undefined) => v === "1" || v?.toLowerCase() === "true";

export const flags = {
  slackIngest: (env: Env = process.env) => on(env.SLACK_INGEST_ENABLED),
  dbIngest: (env: Env = process.env) => on(env.DB_INGEST_ENABLED),
  notifyQueue: (env: Env = process.env) => on(env.NOTIFY_QUEUE_ENABLED),
  clarifyReplies: (env: Env = process.env) => on(env.CLARIFY_REPLIES_ENABLED),
  approvals: (env: Env = process.env) => on(env.FEATURE_APPROVALS),
  failureAlerts: (env: Env = process.env) => on(env.FEATURE_FAILURE_ALERTS),
  publishing: (env: Env = process.env) => on(env.FEATURE_PUBLISHING),
  aiProvider: (env: Env = process.env): "mock" | "anthropic" => (env.AI_PROVIDER === "anthropic" ? "anthropic" : "mock"),
};
