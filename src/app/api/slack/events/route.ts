import { after } from "next/server";
import { flags } from "@/lib/flags";
import { openSetupHome } from "@/lib/pipeline/run";
import { verifySlackSignature } from "@/lib/slack/signature";

/** Slack "Event Subscriptions" request URL. Used only to draw the app's Home tab. Off (404) until SLACK_REVIEW_ENABLED=1; unsigned requests get 401. */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: Request) {
  if (!flags.slackReview()) return new Response("Not found", { status: 404 });
  const rawBody = await request.text();
  if (!verifySlackSignature({ secret: process.env.SLACK_SIGNING_SECRET, timestamp: request.headers.get("x-slack-request-timestamp"), signature: request.headers.get("x-slack-signature"), rawBody })) {
    return new Response("Unauthorized", { status: 401 });
  }
  let body: { type?: string; challenge?: string; event?: { type?: string; tab?: string; user?: string } } | null;
  try { body = JSON.parse(rawBody); } catch { return new Response("Bad request", { status: 400 }); }
  if (body?.type === "url_verification") return Response.json({ challenge: String(body.challenge ?? "") });
  const e = body?.event, user = e?.user;
  if (e?.type === "app_home_opened" && e.tab === "home" && user) after(() => openSetupHome(user).catch((x) => console.error("slack home failed:", x instanceof Error ? x.name : "error")));
  return new Response(null, { status: 200 });                    // answer at once: Slack repeats an event that takes over three seconds
}
