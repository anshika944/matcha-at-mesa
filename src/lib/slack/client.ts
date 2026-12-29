/**
 * READ-ONLY Slack Web API client for the digest channel.
 *
 * Safety properties (all enforced here and tested):
 *  - Only five read methods exist. There is no function that can post, edit, delete, react, invite or join.
 *  - Every reader is locked to ONE channel. createSlackReader only accepts the digest channel C0CN3CL9Y1Z;
 *    createSourceReader reads one channel an approver chose (default #general_mesa_squad). Neither can write.
 *  - The token is passed in by the caller and never logged, returned or placed in an error message.
 *  - Only imports the dependency-free constants module: usable from Next server code and from plain node scripts.
 */
import { DIGEST_CHANNEL_ID, SOURCE_CHANNEL_ID } from "./constants.ts";
export { DIGEST_CHANNEL_ID };

const READ_METHODS = ["auth.test", "conversations.history", "conversations.replies", "conversations.info", "users.info"] as const;
type ReadMethod = (typeof READ_METHODS)[number];

export type SlackRawMessage = {
  ts: string;
  thread_ts?: string;
  user?: string;
  bot_id?: string;
  app_id?: string;
  subtype?: string;
  text?: string;
  reply_count?: number;
  [key: string]: unknown;
};

export class SlackApiError extends Error {
  readonly code: string;
  readonly method: string;
  readonly status?: number;
  constructor(code: string, method: string, status?: number) {
    super(`Slack ${method} failed: ${code}`);
    this.name = "SlackApiError";
    this.code = code;
    this.method = method;
    this.status = status;
  }
}

export type FetchLike = (url: string, init: { method: "GET"; headers: Record<string, string> }) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}>;

export type ReaderOptions = {
  token: string;
  channelId?: string;
  fetchImpl?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  maxRetries?: number;
  maxPages?: number;
  pageSize?: number;
};

export type Page<T> = { items: T[]; complete: boolean; pages: number };

export function createSlackReader(opts: ReaderOptions) {
  if ((opts.channelId ?? DIGEST_CHANNEL_ID) !== DIGEST_CHANNEL_ID) throw new Error("This reader is locked to the digest channel.");
  return makeReader(opts, DIGEST_CHANNEL_ID).reader;
}
export function createSourceReader(opts: Omit<ReaderOptions, "channelId"> & { channelId?: string }) {
  const { reader, userName } = makeReader(opts, opts.channelId ?? SOURCE_CHANNEL_ID);
  return { ...reader, userName };                               // only stories from the source channel need people's names
}

function makeReader(opts: ReaderOptions, channel: string) {
  if (!opts.token || !/^xox[bp]-/.test(opts.token)) throw new Error("A Slack bot token (xoxb-…) is required.");
  const fetchImpl = (opts.fetchImpl ?? ((url, init) => fetch(url, init))) as FetchLike;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const maxRetries = opts.maxRetries ?? 4;
  const maxPages = opts.maxPages ?? 50;
  const pageSize = Math.min(Math.max(opts.pageSize ?? 200, 1), 999);

  async function call(method: ReadMethod, params: Record<string, string | number | undefined> = {}) {
    if (!(READ_METHODS as readonly string[]).includes(method)) throw new Error(`Method not allowed: ${method}`);
    if (typeof params.channel === "string" && params.channel !== channel) {
      throw new Error("Refusing to call Slack for a channel other than the one this reader is locked to.");
    }
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") qs.set(k, String(v));
    const url = `https://slack.com/api/${method}${qs.size ? `?${qs}` : ""}`;

    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await fetchImpl(url, { method: "GET", headers: { Authorization: `Bearer ${opts.token}` } });
      } catch {
        if (attempt >= maxRetries) throw new SlackApiError("network_error", method);
        await sleep(Math.min(30_000, 500 * 2 ** attempt));
        continue;
      }
      if (res.status === 429) {
        if (attempt >= maxRetries) throw new SlackApiError("ratelimited", method, 429);
        const wait = Number(res.headers.get("retry-after"));
        await sleep(Math.min(60_000, (Number.isFinite(wait) && wait > 0 ? wait : 2 ** attempt) * 1000));
        continue;
      }
      if (res.status >= 500) {
        if (attempt >= maxRetries) throw new SlackApiError("server_error", method, res.status);
        await sleep(Math.min(30_000, 500 * 2 ** attempt));
        continue;
      }
      let body: Record<string, unknown>;
      try { body = (await res.json()) as Record<string, unknown>; } catch { throw new SlackApiError("invalid_response", method, res.status); }
      if (body.ok !== true) {
        const code = typeof body.error === "string" ? body.error : "unknown_error";
        if (code === "ratelimited" && attempt < maxRetries) { await sleep(2 ** attempt * 1000); continue; }
        throw new SlackApiError(code, method, res.status);
      }
      return body;
    }
  }

  async function paged(method: "conversations.history" | "conversations.replies", extra: Record<string, string | number | undefined>): Promise<Page<SlackRawMessage>> {
    const items: SlackRawMessage[] = [];
    let cursor: string | undefined;
    let pages = 0;
    for (;;) {
      const body = await call(method, { channel, limit: pageSize, cursor, ...extra });
      pages++;
      const msgs = Array.isArray(body.messages) ? (body.messages as SlackRawMessage[]) : [];
      items.push(...msgs);
      const next = (body.response_metadata as { next_cursor?: string } | undefined)?.next_cursor;
      if (body.has_more === true && !next) return { items, complete: false, pages };   // Slack said more exists but gave no cursor
      if (!next) return { items, complete: true, pages };
      if (pages >= maxPages) return { items, complete: false, pages };                 // refuse to loop forever
      cursor = next;
    }
  }

  /** The person's name, or null when Slack does not know them. Needs the users:read scope; without it this throws. */
  async function userName(id: string): Promise<string | null> {
    try {
      const u = ((await call("users.info", { user: id })).user ?? {}) as { real_name?: string; name?: string; profile?: { real_name?: string; display_name?: string } };
      return u.profile?.real_name || u.real_name || u.profile?.display_name || u.name || null;
    } catch (e) {
      if (e instanceof SlackApiError && ["user_not_found", "user_not_visible"].includes(e.code)) return null;
      throw e;
    }
  }

  const reader = {
    channelId: channel,
    /** Verifies the token. Returns ids only (no token, no team secrets). */
    async authTest() {
      const b = await call("auth.test");
      return { ok: true as const, user_id: String(b.user_id ?? ""), bot_id: b.bot_id ? String(b.bot_id) : null, team_id: String(b.team_id ?? ""), url: String(b.url ?? "") };
    },
    async channelInfo() {
      const b = await call("conversations.info", { channel });
      const c = (b.channel ?? {}) as Record<string, unknown>;
      return { id: String(c.id ?? ""), name: String(c.name ?? ""), is_private: c.is_private === true, is_member: c.is_member === true };
    },
    /** Newest-first channel history (root messages and thread broadcasts only). */
    history(range: { oldest?: string; latest?: string } = {}) { return paged("conversations.history", range); },
    /** Complete thread (root first). `complete:false` means pagination did not finish: do not trust the thread. */
    replies(threadTs: string) {
      if (!/^\d{10}\.\d{6}$/.test(threadTs)) throw new Error("Invalid thread timestamp.");
      return paged("conversations.replies", { ts: threadTs });
    },
  };
  return { reader, userName };
}
export type SlackReader = ReturnType<typeof createSlackReader>;
