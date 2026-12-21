/**
 * Feature flags. Every unfinished or externally-dependent integration is OFF unless explicitly enabled
 * in the server environment. Flags are read at call time so tests can change them.
 *
 *   SLACK_INGEST_ENABLED   "1" lets server code read #newsletter-pg (read-only). Default off.
 *   DB_INGEST_ENABLED      "1" lets ingestion WRITE digest rows to Supabase. Requires migration 3 to be applied. Default off.
 *   AI_PROVIDER            "mock" (default) or "anthropic". "anthropic" also needs ANTHROPIC_API_KEY.
 *   FEATURE_APPROVALS      "1" shows approval controls in the dashboard. Default off.
 *   FEATURE_PUBLISHING     "1" enables the manual publish / rollback actions. Default off.
 *   SLACK_NOTIFICATIONS    Never read: posting to Slack is not implemented. There is deliberately no flag for it.
 */
type Env = Record<string, string | undefined>;
const on = (v: string | undefined) => v === "1" || v?.toLowerCase() === "true";

export const flags = {
  slackIngest: (env: Env = process.env) => on(env.SLACK_INGEST_ENABLED),
  dbIngest: (env: Env = process.env) => on(env.DB_INGEST_ENABLED),
  approvals: (env: Env = process.env) => on(env.FEATURE_APPROVALS),
  publishing: (env: Env = process.env) => on(env.FEATURE_PUBLISHING),
  aiProvider: (env: Env = process.env): "mock" | "anthropic" => (env.AI_PROVIDER === "anthropic" ? "anthropic" : "mock"),
};
