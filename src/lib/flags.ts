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
 *                          database (needs migration 3d). Default off. It sends NOTHING: that outbox has no real Slack poster.
 *   SLACK_COLLECT_ENABLED  "1" collects stories straight from #general_mesa_squad (read-only) with the Claude API, instead of reading a
 *                          routine's digest. Needs migration 3f and automation_settings.enabled. Default off.
 *   SLACK_REVIEW_ENABLED   "1" POSTS review cards with approval buttons in #newsletter-pg and accepts clicks. Needs migration 3f,
 *                          SLACK_SIGNING_SECRET and automation_settings.notifications_enabled. Typed decisions are then not read. Default off.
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
  slackCollect: (env: Env = process.env) => on(env.SLACK_COLLECT_ENABLED),
  slackReview: (env: Env = process.env) => on(env.SLACK_REVIEW_ENABLED),
  approvals: (env: Env = process.env) => on(env.FEATURE_APPROVALS),
  publishing: (env: Env = process.env) => on(env.FEATURE_PUBLISHING),
  aiProvider: (env: Env = process.env): "mock" | "anthropic" => (env.AI_PROVIDER === "anthropic" ? "anthropic" : "mock"),
};
