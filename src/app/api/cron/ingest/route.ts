import { cronAuthorised } from "@/lib/cron/auth";
import { flags } from "@/lib/flags";
import { runDecisionSync, runIngestion } from "@/lib/pipeline/run";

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
  try {
    const ingest = await runIngestion();
    const decisions = flags.dbIngest() && flags.approvals() ? await runDecisionSync() : null;
    const counts = (o: unknown) => Object.fromEntries(Object.entries((o ?? {}) as Record<string, unknown>).filter(([, v]) => typeof v === "number"));
    return Response.json({ ok: true, dryRun: !flags.dbIngest(), ingest: counts(ingest), decisions: decisions ? counts(decisions) : "skipped" });
  } catch (e) {
    console.error("cron ingest failed:", e instanceof Error ? e.name : "error");
    return Response.json({ ok: false, reason: "run failed; see server logs" }, { status: 500 });
  }
}
