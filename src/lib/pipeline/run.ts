import "server-only";
import { flags } from "../flags.ts";
import { createSlackReader, createSourceReader } from "../slack/client.ts";
import { createReviewSlack } from "../slack/review-client.ts";
import { handleInteraction } from "../review/review.ts";
import { runAutomationWith, type RunSummary } from "./automation.ts";
import { createSupabaseServiceClient } from "../supabase/admin.ts";
import { providerFromEnv } from "../ai/newsletter-ai.ts";
import { createSupabaseStore } from "./supabase-store.ts";
import { runPipeline, syncDecisions, type DecisionSyncReport, type PipelineReport, type PipelineStore } from "./pipeline.ts";

/** Dry-run store: knows nothing, stores nothing, and any write attempt throws. */
const dryStore: PipelineStore = {
  knownDigestIds: async () => new Set(),
  knownSourceKeys: async () => new Map(),
  ingest: async () => { throw new Error("dry run: no writes"); },
  createDrafts: async () => { throw new Error("dry run: no writes"); },
  openDigests: async () => [],
  applyDecision: async () => { throw new Error("dry run: no writes"); },
};

/**
 * Production entry points, every one behind a feature flag. Only the review cards (SLACK_REVIEW_ENABLED) write to Slack.
 *  - runAutomation: the whole run, used by the cron route and the dashboard button.
 *  - runIngestion: needs SLACK_INGEST_ENABLED=1 (dry run) and additionally DB_INGEST_ENABLED=1 to write.
 *  - runDecisionSync: needs SLACK_INGEST_ENABLED=1 and DB_INGEST_ENABLED=1 and FEATURE_APPROVALS=1.
 * Real AI only runs when AI_PROVIDER=anthropic and ANTHROPIC_API_KEY is set; otherwise the mock provider is used.
 */
function botToken() {
  const token = process.env.SLACK_BOT_TOKEN;
  if (!token) throw new Error("SLACK_BOT_TOKEN is not set.");
  return token;
}
function reader() {
  if (!flags.slackIngest()) throw new Error("Slack reading is disabled (SLACK_INGEST_ENABLED is not 1).");
  return createSlackReader({ token: botToken() });
}

export async function runIngestion(): Promise<PipelineReport> {
  const write = flags.dbIngest();
  return runPipeline({ reader: reader(), store: write ? createSupabaseStore(createSupabaseServiceClient()) : dryStore, provider: providerFromEnv(), dryRun: !write,
    // Queues rows only (needs migration 3d). Nothing is posted: no code path here builds a Slack poster.
    notifications: write && flags.notifyQueue() ? { dashboardBase: process.env.NEXT_PUBLIC_SITE_URL ?? null, repliesEnabled: flags.clarifyReplies() } : undefined });
}

export async function runDecisionSync(): Promise<DecisionSyncReport> {
  if (!flags.dbIngest() || !flags.approvals()) throw new Error("Decision sync needs DB_INGEST_ENABLED=1 and FEATURE_APPROVALS=1.");
  return syncDecisions({ reader: reader(), store: createSupabaseStore(createSupabaseServiceClient()) });
}

export async function runAutomation(): Promise<RunSummary> {
  if (!flags.slackIngest()) throw new Error("Slack reading is disabled (SLACK_INGEST_ENABLED is not 1).");
  const token = botToken();                                      // a missing setting stops the run before anything starts
  const write = flags.dbIngest(), review = write && flags.slackReview(), started = new Date();
  const sb = write ? createSupabaseServiceClient() : null;
  const out = await runAutomationWith({
    dryRun: !write, store: sb && createSupabaseStore(sb), provider: providerFromEnv,
    ...(flags.slackCollect() ? { source: createSourceReader({ token }) } : { digests: runIngestion }),
    decisions: write && flags.approvals() && !review ? runDecisionSync : undefined,          // with buttons on, only a click decides
    slack: review ? createReviewSlack({ token }) : undefined, baseUrl: process.env.NEXT_PUBLIC_SITE_URL ?? null,
  });
  if (sb) {
    const log = await sb.from("automation_logs").insert({
      workflow_type: "newsletter_run", status: out.ok ? "succeeded" : "failed", execution_started_at: started.toISOString(), execution_completed_at: new Date().toISOString(),
      error_message: out.failures.join(", ") || null, metadata: { collect: out.failures.includes("collect") ? "failed" : out.collect?.status ?? null, drafted: out.drafted, retrying: out.retrying },
    });
    if (log.error) return { ...out, ok: false, failures: [...out.failures, "run_log"] };
  }
  return out;
}

/** A Slack payload whose signature was already verified by the route. */
export async function handleReviewPayload(payload: unknown) {
  if (!flags.slackReview() || !flags.dbIngest()) throw new Error("Slack review is disabled.");
  return handleInteraction(payload, { store: createSupabaseStore(createSupabaseServiceClient()), slack: createReviewSlack({ token: botToken() }), baseUrl: process.env.NEXT_PUBLIC_SITE_URL ?? null });
}
