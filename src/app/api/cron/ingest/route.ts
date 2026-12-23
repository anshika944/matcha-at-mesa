import { cronAuthorised } from "@/lib/cron/auth";
import { flags } from "@/lib/flags";
import { runDecisionSync, runIngestion } from "@/lib/pipeline/run";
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
    const { result: ingest } = await recordRun(logger as unknown as LogClient | null, "cron_ingest", () => runIngestion(), summariseIngest);
    const decisions = flags.dbIngest() && flags.approvals() ? await runDecisionSync() : null;
    const counts = (o: unknown) => Object.fromEntries(Object.entries((o ?? {}) as Record<string, unknown>).filter(([, v]) => typeof v === "number"));
    return Response.json({ ok: true, dryRun: !flags.dbIngest(), ingest: counts(ingest), decisions: decisions ? counts(decisions) : "skipped" });
  } catch (e) {
    console.error("cron ingest failed:", errorName(e));
    // M8: the alert text is built only when FEATURE_FAILURE_ALERTS is on, and nothing sends it: no Slack writer exists in this project.
    if (flags.failureAlerts()) buildFailureAlert({ workflow: "cron_ingest", errorName: errorName(e), runId: (e as { runId?: string | null })?.runId ?? null, dashboardUrl: process.env.NEXT_PUBLIC_SITE_URL ?? null });
    return Response.json({ ok: false, reason: "run failed; see server logs" }, { status: 500 });
  }
}
