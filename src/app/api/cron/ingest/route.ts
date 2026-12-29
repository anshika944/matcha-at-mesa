import { cronAuthorised } from "@/lib/cron/auth";
import { flags } from "@/lib/flags";
import { runDecisionSync, runFollowUpQueue, runIngestion, runNotification, runSourceChangeCheck } from "@/lib/pipeline/run";
import { buildFailureAlert, errorName, recordRun, summariseIngest, type LogClient } from "@/lib/logging/run-log";
import { createSupabaseServiceClient } from "@/lib/supabase/admin";

/**
 * Scheduled entry point (Vercel Cron or any scheduler sending `Authorization: Bearer $CRON_SECRET`).
 * Disabled until SLACK_INGEST_ENABLED=1 AND CRON_SECRET is set. Read-only toward Slack; writes only if DB_INGEST_ENABLED=1.
 * The response contains counts only: never digest text, tokens or errors from upstream services.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(request: Request) {
  if (!cronAuthorised(request.headers.get("authorization"), process.env.CRON_SECRET)) return new Response("Unauthorized", { status: 401 });
  if (!flags.slackIngest()) return Response.json({ ok: false, reason: "ingestion disabled" }, { status: 503 });
  // M8: one automation_logs row per run, counts only. Only when the run really writes (DB_INGEST_ENABLED); a dry run touches no database.
  const logger = flags.dbIngest() ? (() => { try { return createSupabaseServiceClient(); } catch { return null; } })() : null;
  try {
    // The app reads the source channel itself only when SOURCE_COLLECT_ENABLED=1. By default the routine hands the digest over (POST /api/intake/digest).
    const ingest = flags.sourceCollect() ? (await recordRun(logger as unknown as LogClient | null, "cron_ingest", () => runIngestion(), summariseIngest)).result : null;
    // Each later step is independent: one failing never hides the others, and only its NAME is reported (never upstream text).
    const failedSteps: string[] = [];
    const step = async <T,>(name: string, on: boolean, fn: () => Promise<T>): Promise<T | null> => { if (!on) return null; try { return await fn(); } catch (e) { failedSteps.push(name); console.error(`cron step ${name} failed:`, errorName(e)); return null; } };
    const write = flags.dbIngest();
    const sendOn = write && flags.notifySend();
    const sentDraft = await step("send_drafts", sendOn, runNotification);                 // posts the draft message: it becomes the thread
    const followUps = await step("follow_ups", write && flags.notifyQueue(), runFollowUpQueue);   // then the questions can be queued
    const sentQuestions = await step("send_questions", sendOn, runNotification);
    const sourceCheck = await step("source_check", write && flags.sourceCollect(), runSourceChangeCheck);          // edits and deletions in the source channel
    const decisions = await step("decisions", write && flags.approvals() && flags.replyApproval(), runDecisionSync);   // reply approval is OFF by default: only the verified button approves
    const counts = (o: unknown) => Object.fromEntries(Object.entries((o ?? {}) as Record<string, unknown>).filter(([, v]) => typeof v === "number"));
    return Response.json({ ok: failedSteps.length === 0, dryRun: !flags.dbIngest(), ingest: ingest ? counts(ingest) : "skipped", sentDraft: sentDraft ? counts(sentDraft) : "skipped", followUps: followUps ? counts(followUps) : "skipped",
      sentQuestions: sentQuestions ? counts(sentQuestions) : "skipped", sourceCheck: sourceCheck ? counts(sourceCheck) : "skipped", decisions: decisions ? counts(decisions) : "skipped", failedSteps });
  } catch (e) {
    console.error("cron ingest failed:", errorName(e));
    // M8: the alert text is built only when FEATURE_FAILURE_ALERTS is on, and nothing sends it: no Slack writer exists in this project.
    if (flags.failureAlerts()) buildFailureAlert({ workflow: "cron_ingest", errorName: errorName(e), runId: (e as { runId?: string | null })?.runId ?? null, dashboardUrl: process.env.NEXT_PUBLIC_SITE_URL ?? null });
    return Response.json({ ok: false, reason: "run failed; see server logs" }, { status: 500 });
  }
}
