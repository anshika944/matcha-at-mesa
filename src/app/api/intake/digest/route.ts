import { flags } from "@/lib/flags";
import { intakeAuthorised } from "@/lib/intake/auth";
import { MAX_BODY_BYTES, validateIntakeBody } from "@/lib/slack/ingest/intake";
import { runIntake } from "@/lib/pipeline/run";
import { errorName } from "@/lib/logging/run-log";

/**
 * Hand-off from the Claude routine. POST { "messages": [rootText, itemText, ..., endText] } with `Authorization: Bearer $INTAKE_SECRET`.
 * Off unless INTAKE_ENABLED=1. It drafts only: it cannot approve, attest consent, clear a photo, publish or send anything.
 * The response holds counts, digest ids and issue CODES only: never message text, secrets or upstream errors.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const json = (body: unknown, status: number) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

export async function POST(request: Request) {
  if (!flags.intake()) return json({ ok: false, reason: "intake disabled" }, 503);
  if (!intakeAuthorised(request.headers.get("authorization"))) return new Response("Unauthorized", { status: 401 });
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return json({ ok: false, reason: "body too large" }, 413);
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return json({ ok: false, reason: "body too large" }, 413);
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return json({ ok: false, reason: "body is not valid JSON" }, 400); }
  const body = validateIntakeBody(raw);
  if (!body.ok) return json({ ok: false, reason: body.code }, 400);
  try {
    const r = await runIntake(body.messages);
    const ingest = r.ingest as { digestId: string | null; disposition: string; itemsAccepted: number; itemsQuarantined: number; itemsDuplicateSource: number; errorCodes: string[]; warningCodes: string[] };
    return json({
      ok: ingest.disposition === "would_ingest" || ingest.disposition === "duplicate_of_stored", dryRun: r.dryRun,
      digestId: ingest.digestId, disposition: ingest.disposition, items: { accepted: ingest.itemsAccepted, quarantined: ingest.itemsQuarantined, duplicateSource: ingest.itemsDuplicateSource },
      errorCodes: ingest.errorCodes, warningCodes: ingest.warningCodes,
      stored: r.digests.map((d) => ({ digestId: d.digestId, ingest: d.ingest, created: d.drafts?.created ?? 0, failed: d.ingest === "failed" })),
    }, ingest.disposition === "would_ingest" || ingest.disposition === "duplicate_of_stored" ? 200 : 422);
  } catch (e) {
    console.error("intake failed:", errorName(e));
    return json({ ok: false, reason: "intake failed; see server logs" }, 500);
  }
}
