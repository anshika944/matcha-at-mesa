/**
 * The ONLY code that can write to Slack: one method (chat.postMessage), one channel (#newsletter-pg), thread replies only.
 *
 * NOT WIRED to anything real: no entry point constructs this with a real token, there is no SLACK_NOTIFIER_TOKEN setting,
 * and it is exercised only against a recording fake in the notify test folder. Wiring it to a real token needs the owner's
 * separate approval.
 *
 * Deliberately a single attempt: retrying a POST can duplicate a message, so retry policy lives in the outbox (which records
 * attempts and refuses to resend anything that may already have been posted).
 */
import { assertDigestChannel } from "./channels.ts";
import { scanOutbound } from "../notify/outbound-scan.ts";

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
    async postThreadReply(a: { channel: string; threadTs: string; text: string }): Promise<PostResult> {
      assertDigestChannel(a.channel);                                                   // throws BEFORE any network call
      if (!/^\d{10}\.\d{6}$/.test(a.threadTs)) throw new Error("A thread timestamp is required: this poster only replies inside a digest thread.");
      const problems = scanOutbound(a.text);
      if (problems.length) throw new Error(`Refusing to post: ${problems.join(",")}`);
      let res;
      try {
        res = await f("https://slack.com/api/chat.postMessage", {
          method: "POST",
          headers: { Authorization: `Bearer ${o.token}`, "Content-Type": "application/json; charset=utf-8" },
          body: JSON.stringify({ channel: a.channel, thread_ts: a.threadTs, text: a.text, unfurl_links: false, unfurl_media: false, link_names: false, reply_broadcast: false }),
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
