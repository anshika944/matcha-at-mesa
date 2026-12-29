/**
 * The ONLY code that can write to Slack: one method (chat.postMessage), one channel (#newsletter-pg). It posts a new
 * message, or a reply inside a thread when a thread timestamp is given. #general_mesa_squad can never be written to.
 *
 * Uses the NOTIFIER credential only (SLACK_NOTIFIER_TOKEN, chat:write). The reader credential is a different token.
 * It is exercised only against a recording fake in the notify test folder. Wiring it to a real token needs the owner's
 * separate approval (Gate C).
 *
 * Deliberately a single attempt: retrying a POST can duplicate a message, so retry policy lives in the outbox (which records
 * attempts and refuses to resend anything that may already have been posted).
 */
import { assertWriteChannel } from "./channels.ts";
import { scanOutbound } from "../notify/outbound-scan.ts";

/** The only blocks the app ever posts: one text section and one approve button whose value is an outbox id. Anything else is refused. */
export type ApprovalBlocks = unknown[];
export function assertApprovalBlocks(blocks: unknown): void {
  type B = { type?: string; text?: { type?: string; text?: string }; elements?: { type?: string; action_id?: string; value?: string }[] };
  const b = blocks as B[];
  const btn = Array.isArray(b) && b.length === 2 ? b[1]?.elements : undefined;
  const ok = Array.isArray(b) && b.length === 2 && b[0]?.type === "section" && b[0]?.text?.type === "mrkdwn" && b[1]?.type === "actions"
    && Array.isArray(btn) && btn.length === 1 && btn[0]?.type === "button" && btn[0]?.action_id === "approve_edition" && /^v1:[0-9a-f-]{36}$/.test(btn[0]?.value ?? "");
  if (!ok) throw new Error("Refusing to post: unexpected blocks.");
  const problems = scanOutbound(String(b[0].text?.text ?? "")); if (problems.length) throw new Error(`Refusing to post: ${problems.join(",")}`);
}

export type PostFetch = (url: string, init: { method: "POST"; headers: Record<string, string>; body: string }) => Promise<{
  status: number; headers: { get(name: string): string | null }; json(): Promise<unknown>;
}>;
export type PostResult =
  | { ok: true; ts: string }
  | { ok: false; code: string; retryable: boolean; retryAfterSeconds?: number; ambiguous?: boolean };

export function createSlackPoster(o: { token: string; fetchImpl?: PostFetch }) {
  if (!/^xox[bp]-/.test(o.token ?? "")) throw new Error("A Slack bot token (xoxb-…) is required.");
  const f = (o.fetchImpl ?? ((u, i) => fetch(u, i))) as PostFetch;
  return {
    /** A reply inside a thread. The thread timestamp is required. */
    async postThreadReply(a: { channel: string; threadTs: string; text: string }): Promise<PostResult> {
      if (!/^\d{10}\.\d{6}$/.test(a.threadTs)) throw new Error("A thread timestamp is required: use postMessage for a new message.");
      return this.postMessage(a);
    },
    /** A new message in #newsletter-pg, or a thread reply when threadTs is given. */
    async postMessage(a: { channel: string; threadTs?: string | null; text: string; blocks?: ApprovalBlocks }): Promise<PostResult> {
      assertWriteChannel(a.channel);
      if (a.blocks !== undefined) assertApprovalBlocks(a.blocks);                                                    // throws BEFORE any network call
      if (a.threadTs != null && !/^\d{10}\.\d{6}$/.test(a.threadTs)) throw new Error("Invalid thread timestamp.");
      const problems = scanOutbound(a.text);
      if (problems.length) throw new Error(`Refusing to post: ${problems.join(",")}`);
      let res;
      try {
        res = await f("https://slack.com/api/chat.postMessage", {
          method: "POST",
          headers: { Authorization: `Bearer ${o.token}`, "Content-Type": "application/json; charset=utf-8" },
          body: JSON.stringify({ channel: a.channel, ...(a.threadTs ? { thread_ts: a.threadTs } : {}), text: a.text, ...(a.blocks ? { blocks: a.blocks } : {}), unfurl_links: false, unfurl_media: false, link_names: false, reply_broadcast: false }),
        });
      } catch { return { ok: false, code: "network_error", retryable: false, ambiguous: true }; }   // may or may not have been delivered
      if (res.status === 429) {
        const w = Number(res.headers.get("retry-after"));
        return { ok: false, code: "ratelimited", retryable: true, retryAfterSeconds: Number.isFinite(w) && w > 0 ? Math.min(w, 3600) : 60 };
      }
      let body: { ok?: boolean; error?: string; ts?: string };
      try { body = (await res.json()) as typeof body; } catch { return { ok: false, code: "invalid_response", retryable: false, ambiguous: true }; }
      if (res.status >= 500) return { ok: false, code: "server_error", retryable: false, ambiguous: true };
      if (body.ok === true && typeof body.ts === "string" && /^\d{10}\.\d{6}$/.test(body.ts)) return { ok: true, ts: body.ts };
      const code = typeof body.error === "string" && /^[a-z0-9_]{1,40}$/.test(body.error) ? body.error : "unknown_error";   // never echo free text
      return { ok: false, code, retryable: false };
    },
  };
}
export type SlackPoster = ReturnType<typeof createSlackPoster>;
