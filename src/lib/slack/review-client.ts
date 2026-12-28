/**
 * Slack writes for the review thread: post or update a card, tell one person something, open the reason pop-up.
 * Only #newsletter-pg can be addressed, and every text passes scanOutbound() before it leaves. Used only when SLACK_REVIEW_ENABLED=1.
 * A POST is never retried here: cards are redrawn from the database on the next run, so a lost call repairs itself.
 */
import { assertDigestChannel, DIGEST_CHANNEL_ID } from "./channels.ts";
import { SlackApiError } from "./client.ts";
import { scanOutbound } from "../notify/outbound-scan.ts";
import type { PostFetch } from "./poster.ts";

export type Block = { type: string; [k: string]: unknown };
export type Card = { text: string; blocks: Block[] };

/** Every human-readable string inside the blocks (Block Kit keeps them all under a `text` key). */
function texts(v: unknown): string[] {
  if (Array.isArray(v)) return v.flatMap(texts);
  if (!v || typeof v !== "object") return [];
  return Object.entries(v).flatMap(([k, x]) => (k === "text" && typeof x === "string" ? [x] : texts(x)));
}
export const cardProblems = (c: Card) => scanOutbound([c.text, ...texts(c.blocks)].join("\n"));

export function createReviewSlack(o: { token: string; fetchImpl?: PostFetch }) {
  if (!/^xoxb-/.test(o.token ?? "")) throw new Error("A Slack bot token (xoxb-…) is required.");
  const f = (o.fetchImpl ?? ((u, i) => fetch(u, i))) as PostFetch;
  async function call(method: "chat.postMessage" | "chat.update" | "chat.postEphemeral" | "views.open", body: Record<string, unknown>) {
    let res, json: { ok?: boolean; error?: string; ts?: string };
    try {
      res = await f(`https://slack.com/api/${method}`, { method: "POST", headers: { Authorization: `Bearer ${o.token}`, "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify(body) });
      json = (await res.json()) as typeof json;
    } catch { throw new SlackApiError("network_error", method); }
    if (json.ok !== true) throw new SlackApiError(typeof json.error === "string" && /^[a-z0-9_]{1,40}$/.test(json.error) ? json.error : "unknown_error", method, res.status);
    return json;
  }
  const checked = (channel: string, c: Card) => {
    assertDigestChannel(channel);
    const p = cardProblems(c);
    if (p.length) throw new Error(`Refusing to post: ${p.join(",")}`);
    return { channel, text: c.text, blocks: c.blocks, unfurl_links: false, unfurl_media: false };
  };
  return {
    async post(c: Card, threadTs?: string, channel = DIGEST_CHANNEL_ID): Promise<string> {
      const r = await call("chat.postMessage", { ...checked(channel, c), ...(threadTs ? { thread_ts: threadTs } : {}) });
      if (typeof r.ts !== "string") throw new SlackApiError("invalid_response", "chat.postMessage");
      return r.ts;
    },
    async update(c: Card, ts: string, channel = DIGEST_CHANNEL_ID): Promise<void> { await call("chat.update", { ...checked(channel, c), ts }); },
    /** Visible only to `user`. */
    async tell(user: string, text: string, threadTs?: string, channel = DIGEST_CHANNEL_ID): Promise<void> {
      await call("chat.postEphemeral", { ...checked(channel, { text, blocks: [] }), blocks: undefined, user, ...(threadTs ? { thread_ts: threadTs } : {}) });
    },
    /** The trigger id expires three seconds after the click. */
    async openModal(triggerId: string, view: Record<string, unknown>): Promise<void> { await call("views.open", { trigger_id: triggerId, view }); },
  };
}
export type ReviewSlack = ReturnType<typeof createReviewSlack>;
