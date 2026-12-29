import "server-only";
import { flags } from "../flags.ts";
import { createSlackReader } from "../slack/client.ts";
import { createSlackPoster } from "../slack/poster.ts";
import { NEWSLETTER_CHANNEL_ID, SOURCE_CHANNEL_ID } from "../slack/constants.ts";
import { assertSeparateCredentials, notifierToken, readerToken } from "../slack/credentials.ts";
import { runNotifier, type NotifierReport } from "../notify/notifier.ts";
import { createSupabaseOutboxStore } from "./supabase-outbox-store.ts";
import { createSupabaseServiceClient } from "../supabase/admin.ts";
import { providerFromEnv } from "../ai/newsletter-ai.ts";
import { createSupabaseStore } from "./supabase-store.ts";
import { runFollowUps, runPipeline, runSourceCheck, syncDecisions, type DecisionSyncReport, type FollowUpReport, type PipelineReport, type PipelineStore, type SourceCheckRun } from "./pipeline.ts";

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
 * Production entry points. Every one is behind a feature flag.
 *  - runIngestion: needs SLACK_INGEST_ENABLED=1 (dry run) and additionally DB_INGEST_ENABLED=1 to write. READS the source channel
 *    #general_mesa_squad with the READER credential.
 *  - runFollowUps / runSourceCheck: need DB_INGEST_ENABLED=1 (and, for follow-ups, NOTIFY_QUEUE_ENABLED=1). They only read and queue.
 *  - runDecisionSync: needs SLACK_INGEST_ENABLED=1, DB_INGEST_ENABLED=1 and FEATURE_APPROVALS=1. READS replies in #newsletter-pg.
 *  - runNotification: needs NOTIFY_SEND_ENABLED=1 and DB_INGEST_ENABLED=1. The only code that POSTS, with the NOTIFIER credential,
 *    to #newsletter-pg only.
 * Real AI only runs when AI_PROVIDER=anthropic and ANTHROPIC_API_KEY is set; otherwise the mock provider is used.
 */
function readerFor(channelId: string) {
  if (!flags.slackIngest()) throw new Error("Slack reading is disabled (SLACK_INGEST_ENABLED is not 1).");
  assertSeparateCredentials();
  return createSlackReader({ token: readerToken(), channelId });
}
const sourceReader = () => readerFor(SOURCE_CHANNEL_ID);
const newsletterReader = () => readerFor(NEWSLETTER_CHANNEL_ID);
const notifications = () => ({ dashboardBase: process.env.NEXT_PUBLIC_SITE_URL ?? null, repliesEnabled: flags.clarifyReplies(), requestApproval: flags.approvals() && flags.slackInteractions() });

export async function runIngestion(): Promise<PipelineReport> {
  const write = flags.dbIngest();
  return runPipeline({ reader: sourceReader(), source: {}, store: write ? createSupabaseStore(createSupabaseServiceClient()) : dryStore, provider: providerFromEnv(), dryRun: !write,
    // Queues rows only (needs migrations 3d and 3h). Nothing is posted here.
    notifications: write && flags.notifyQueue() ? notifications() : undefined });
}

/**
 * The routine hand-off. Needs INTAKE_ENABLED=1 (checked by the route). Uses NO Slack credential. Without DB_INGEST_ENABLED it only parses
 * and reports (nothing is stored). It drafts only: no approval, consent or publication can result from it.
 */
export async function runIntake(messages: readonly string[]): Promise<PipelineReport> {
  const write = flags.dbIngest();
  return runPipeline({ intake: { messages }, store: write ? createSupabaseStore(createSupabaseServiceClient()) : dryStore, provider: providerFromEnv(), dryRun: !write,
    notifications: write && flags.notifyQueue() ? notifications() : undefined });
}

export async function runFollowUpQueue(): Promise<FollowUpReport> {
  if (!flags.dbIngest() || !flags.notifyQueue()) throw new Error("Follow-ups need DB_INGEST_ENABLED=1 and NOTIFY_QUEUE_ENABLED=1.");
  return runFollowUps({ store: createSupabaseStore(createSupabaseServiceClient()), notifications: notifications() });
}

export async function runSourceChangeCheck(): Promise<SourceCheckRun> {
  if (!flags.dbIngest()) throw new Error("The source check needs DB_INGEST_ENABLED=1.");
  return runSourceCheck({ reader: sourceReader(), store: createSupabaseStore(createSupabaseServiceClient()) });
}

export async function runDecisionSync(): Promise<DecisionSyncReport> {
  if (!flags.dbIngest() || !flags.approvals()) throw new Error("Decision sync needs DB_INGEST_ENABLED=1 and FEATURE_APPROVALS=1.");
  return syncDecisions({ reader: newsletterReader(), store: createSupabaseStore(createSupabaseServiceClient()) });
}

/** Sends queued messages to #newsletter-pg. An unknown outcome is never retried: it waits for an admin to reconcile it. */
export async function runNotification(): Promise<NotifierReport> {
  if (!flags.notifySend() || !flags.dbIngest()) throw new Error("Sending needs NOTIFY_SEND_ENABLED=1 and DB_INGEST_ENABLED=1.");
  assertSeparateCredentials();
  return runNotifier({ store: createSupabaseOutboxStore(createSupabaseServiceClient()), poster: createSlackPoster({ token: notifierToken() }), dryRun: false });
}
