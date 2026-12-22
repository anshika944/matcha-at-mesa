import "server-only";
import { flags } from "../flags.ts";
import { createSlackReader } from "../slack/client.ts";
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
 * Production entry points. Every one is behind a feature flag and is READ-ONLY with respect to Slack.
 *  - runIngestion: needs SLACK_INGEST_ENABLED=1 (dry run) and additionally DB_INGEST_ENABLED=1 to write.
 *  - runDecisionSync: needs SLACK_INGEST_ENABLED=1 and DB_INGEST_ENABLED=1 and FEATURE_APPROVALS=1.
 * Real AI only runs when AI_PROVIDER=anthropic and ANTHROPIC_API_KEY is set; otherwise the mock provider is used.
 */
function reader() {
  if (!flags.slackIngest()) throw new Error("Slack reading is disabled (SLACK_INGEST_ENABLED is not 1).");
  const token = process.env.SLACK_BOT_TOKEN;
  if (!token) throw new Error("SLACK_BOT_TOKEN is not set.");
  return createSlackReader({ token });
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
