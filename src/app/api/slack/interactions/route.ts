import { after } from "next/server";
import { flags } from "@/lib/flags";
import { handleReviewPayload } from "@/lib/pipeline/run";
import { verifySlackSignature } from "@/lib/slack/signature";

/** Slack "Interactivity" request URL: button clicks and the reason pop-up. Off (404) until SLACK_REVIEW_ENABLED=1; unsigned requests get 401. */
export const dynamic = "force-dynamic";
export const maxDuration = 300;                         // "Needs changes" also rewrites the story, after Slack has been answered

export async function POST(request: Request) {
  if (!flags.slackReview()) return new Response("Not found", { status: 404 });
  const rawBody = await request.text();                         // the signature covers the exact bytes, so verify before parsing
  if (!verifySlackSignature({ secret: process.env.SLACK_SIGNING_SECRET, timestamp: request.headers.get("x-slack-request-timestamp"), signature: request.headers.get("x-slack-signature"), rawBody })) {
    return new Response("Unauthorized", { status: 401 });
  }
  let payload: unknown;
  try { payload = JSON.parse(new URLSearchParams(rawBody).get("payload") ?? ""); } catch { return new Response("Bad request", { status: 400 }); }
  const fail = (e: unknown) => console.error("slack interaction failed:", e instanceof Error ? e.name : "error");
  try {
    const { work } = await handleReviewPayload(payload);
    if (work) after(() => work().catch(fail));
    return new Response(null, { status: 200 });
  } catch (e) { fail(e); return new Response(null, { status: 500 }); }   // Slack then shows the person an error
}
