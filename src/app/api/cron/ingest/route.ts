import { cronAuthorised } from "@/lib/cron/auth";
import { flags } from "@/lib/flags";
import { runAutomation } from "@/lib/pipeline/run";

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
    console.error("cron ingest failed:", e instanceof Error ? e.name : "error");
    return Response.json({ ok: false, reason: "run failed; see server logs" }, { status: 500 });
  }
}
