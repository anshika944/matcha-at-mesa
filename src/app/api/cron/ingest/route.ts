import { cronAuthorised } from "@/lib/cron/auth";
import { flags } from "@/lib/flags";
import { runAutomation } from "@/lib/pipeline/run";
import { buildFailureAlert, errorName, finishRun, startRun, type LogClient } from "@/lib/logging/run-log";
import { createSupabaseServiceClient } from "@/lib/supabase/admin";

/**
 * Scheduled entry point (Vercel Cron or any scheduler sending `Authorization: Bearer $CRON_SECRET`).
 * Disabled until SLACK_INGEST_ENABLED=1 AND CRON_SECRET is set. Writes to the database only if DB_INGEST_ENABLED=1.
 * Safe to call hourly: collection starts by itself on the configured day, and every other call only retries and redraws.
 * The response contains counts and step names only. Status 500 means at least one step failed, so the scheduler shows it.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(request: Request) {
  if (!cronAuthorised(request.headers.get("authorization"), process.env.CRON_SECRET)) return new Response("Unauthorized", { status: 401 });
  if (!flags.slackIngest()) return Response.json({ ok: false, reason: "ingestion disabled" }, { status: 503 });
  try {
    const run = await runAutomation();
    return Response.json(run, { status: run.ok ? 200 : 500 });
  } catch (e) {
    console.error("cron ingest failed:", errorName(e));
    // M8: runAutomation() writes one automation_logs row per run. A run that stopped before it got that far is recorded here (error name only).
    let runId: string | null = null;
    if (flags.dbIngest()) try {
      const logger = createSupabaseServiceClient() as unknown as LogClient;
      runId = await startRun(logger, "cron_ingest");
      await finishRun(logger, runId, { status: "failed", outcome: "failed", errorName: errorName(e) });
    } catch { /* logging must never hide the real error */ }
    // The alert text is built only when FEATURE_FAILURE_ALERTS is on, and nothing sends it yet.
    if (flags.failureAlerts()) buildFailureAlert({ workflow: "cron_ingest", errorName: errorName(e), runId, dashboardUrl: process.env.NEXT_PUBLIC_SITE_URL ?? null });
    return Response.json({ ok: false, reason: "run failed; see server logs" }, { status: 500 });
  }
}
