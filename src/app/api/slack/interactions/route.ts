import { flags } from "@/lib/flags";
import { verifySlackSignature } from "@/lib/slack/interactions/verify";
import { parseInteraction, safeResponseUrl } from "@/lib/slack/interactions/parse";
import { handleApprovalClick } from "@/lib/slack/interactions/approve";
import { createSupabaseServiceClient } from "@/lib/supabase/admin";
import { queueAfter } from "@/lib/workflow/workflow-messages-server";
import { errorName } from "@/lib/logging/run-log";

/**
 * Slack interactive requests (the Approve button). Order matters and is tested:
 *   1. switch  2. size  3. SIGNATURE on the raw body  4. parse  5. database decision  6. optional private reply.
 * Nothing is parsed, looked up or recorded before the signature is verified. The response never contains message text or secrets.
 * Slack needs an answer within 3 seconds: all decisions are single database calls, and a retry of the same click is idempotent (trigger id).
 */
export const dynamic = "force-dynamic";
export const maxDuration = 30;
const MAX_BYTES = 100_000;
const ack = (status = 200) => new Response(null, { status, headers: { "cache-control": "no-store" } });

export async function POST(request: Request) {
  if (!flags.slackInteractions()) return new Response("Not Found", { status: 404 });
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BYTES) return new Response("Payload Too Large", { status: 413 });
  const rawBody = await request.text();
  if (rawBody.length > MAX_BYTES) return new Response("Payload Too Large", { status: 413 });
  const sig = verifySlackSignature({ signingSecret: process.env.SLACK_SIGNING_SECRET, timestamp: request.headers.get("x-slack-request-timestamp"), signature: request.headers.get("x-slack-signature"), rawBody });
  if (!sig.ok) return new Response("Unauthorized", { status: 401 });
  const parsed = parseInteraction(rawBody, { expectedApiAppId: process.env.SLACK_APP_ID || null });
  if (!parsed.ok) return ack();                                   // a signed request we do not act on (for example another button): acknowledge and do nothing
  let text = "The approval could not be processed.";
  try {
    const outcome = await handleApprovalClick({ sb: createSupabaseServiceClient() as never, click: parsed.click, publishingEnabled: flags.publishing() });
    text = outcome.text;
    if (outcome.result === "published" && outcome.slug && !outcome.replayed) await queueAfter("publication_confirmation", outcome.slug);   // queued only; the notifier posts it
  } catch (e) { console.error("slack approval failed:", errorName(e)); }
  // A private (ephemeral) answer to the person who clicked. Best effort, single attempt, Slack's own reply URL only.
  const url = safeResponseUrl(parsed.click.responseUrl);
  if (url && request.headers.get("x-slack-retry-num") == null) {
    try { await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ response_type: "ephemeral", replace_original: false, text }), signal: AbortSignal.timeout(1500) }); } catch { /* the outcome is in the database and in the channel */ }
  }
  return ack();
}
