// Parser for the MATCHA_NEWSLETTER_DIGEST_V1 handoff format (see docs/digest-format.md).
//
// PURE: no Slack API, no network, no environment variables, no Supabase, no I/O of any kind.
// It receives plain message objects and returns a result. Its only import is `zod`, and it has no
// relative imports, so it also runs under plain `node` (type stripping) for `npm run test:digest`.
//
// Policy:
//  - DIGEST-LEVEL failures (root, trusted poster, header, END marker, digest id, item counts, test data)
//    reject the WHOLE digest: no items are returned.
//  - ITEM-LEVEL failures quarantine only that item; valid items are kept.
//  - A reconstructed permalink is a FORMAT check only. It never proves the Slack message exists.
import { z } from "zod";

// ───────────────────────────── constants ─────────────────────────────

export const DIGEST_MARKER = "MATCHA_NEWSLETTER_DIGEST_V1";
export const DIGEST_END_MARKER = "MATCHA_NEWSLETTER_DIGEST_V1_END";
/** The saved routine prompt says "BEGIN_ITEM"/"END_ITEM"; the marker-prefixed form is also accepted. */
const ITEM_BEGIN_LINES: readonly string[] = ["BEGIN_ITEM", `${DIGEST_MARKER} BEGIN_ITEM`];
const ITEM_END_LINES: readonly string[] = ["END_ITEM", `${DIGEST_MARKER} END_ITEM`];
/** The connector appends "*Sent using* <@U...|Claude>" to every message it posts. */
const CLAUDE_FOOTER_RE = /^[>\s]*\*?Sent using\*?\s+(?:<@[UW][A-Z0-9]+(?:\|[^>]*)?>|Claude)\s*$/i;

/** The only Slack channel a digest may quote (#general_mesa_squad). */
export const SOURCE_CHANNEL_ID = "C04RK5MMX18";
export const WORKSPACE_URL = "https://mesa-school.slack.com";
/** Slack user IDs allowed to post a digest (the account the routine posts as). */
export const TRUSTED_POSTER_IDS: readonly string[] = ["U0ARV4NN000"];

export const DIGEST_SECTIONS = ["mesa_in_the_news", "inside_mesa", "student_spotlight", "mentor_spotlight"] as const;
export type DigestSection = (typeof DIGEST_SECTIONS)[number];
/** Maps digest sections to the existing site section keys (see src/lib/validation/newsletter.ts). */
export const SECTION_KEY: Record<DigestSection, "news" | "inside" | "students" | "mentors"> = {
  mesa_in_the_news: "news",
  inside_mesa: "inside",
  student_spotlight: "students",
  mentor_spotlight: "mentors",
};

export const KNOWN_FLAGS: readonly string[] = [
  "contains_figures_needs_clearance",
  "student_named",
  "mentor_named",
  "has_image",
  "needs_photo_clearance",
  "internal_only_possible",
  "truncated_text",
  "test_data",
];

// ───────────────────────────── public types ─────────────────────────────

export type DigestMessage = {
  ts: string;
  thread_ts?: string | null;
  user?: string | null;
  bot_id?: string | null;
  subtype?: string | null;
  text: string;
};

export type ParseOptions = {
  trustedPosterIds?: readonly string[];
  sourceChannelId?: string;
  workspaceUrl?: string;
  /** Default false: any digest carrying a test marker is rejected. Tests set it to true. */
  allowTestData?: boolean;
};

export type Severity = "error" | "warning";
export type Issue = { code: string; severity: Severity; message: string; ref?: string | null; replyTs?: string; path?: string };

export type DigestStatus = "complete" | "incomplete" | "invalid" | "rejected_test" | "test";

export type ParsedFile = { file_id: string; name: string | null; mimetype: string | null; size: number | null };
export type ParsedSlackSource = {
  kind: "slack";
  channel_id: string;
  message_ts: string;
  thread_ts: string | null;
  author_user_id: string | null;
  author_display_name: string | null;
  /** Rebuilt from channel + ts. Format only: it does NOT prove the Slack message exists. */
  permalink: string;
  permalink_reported: string;
  permalink_corrected: boolean;
  permalink_method: "constructed" | "tool";
  slack_existence_verified: false;
  posted_at: string;
  text_verbatim: string;
  files: ParsedFile[];
  files_status: "listed" | "none" | "unavailable";
};
export type ParsedPressSource = {
  kind: "web_press";
  url: string;
  publisher: string;
  /** ISO YYYY-MM-DD when the reported date could be parsed reliably, otherwise null. */
  published_date: string | null;
  /** Exactly what the routine reported (null when absent or blank). */
  published_date_reported: string | null;
  published_date_normalised: boolean;
  headline_verbatim: string;
};
export type ParsedSource = ParsedSlackSource | ParsedPressSource;
export type ParsedThreadReply = { message_ts: string; thread_ts: string | null; author_user_id: string | null; author_display_name?: string | null; permalink: string; permalink_reported: string; permalink_corrected: boolean; text_verbatim: string };

export type ParsedItem = {
  ref: string;
  section: DigestSection;
  sectionKey: "news" | "inside" | "students" | "mentors";
  summary_ai: string;
  sources: ParsedSource[];
  thread_replies: ParsedThreadReply[];
  thread_replies_status: "complete" | "truncated" | "none";
  related_refs: string[];
  flags: string[];
  unavailable: string[];
  replyTs: string[];
};
export type QuarantinedItem = { ref: string | null; replyTs: string[]; issues: Issue[] };

export type DigestHeader = {
  schema: typeof DIGEST_MARKER;
  digest_id: string;
  edition: { id: string; number: number; release_date: string };
  scan: { channel_id: string; from: string; to: string };
  item_count: number;
  excluded_count: number;
  generated_by: "routine" | "app";          // "app" = collected directly by this project; the parser itself only accepts "routine"
  test?: boolean;
};

export type DigestResult = {
  status: DigestStatus;
  /** True only for a complete, unmarked (non-test) digest whose digest-level checks all passed. */
  ingestable: boolean;
  digestId: string | null;
  isTest: boolean;
  header: DigestHeader | null;
  items: ParsedItem[];
  quarantined: QuarantinedItem[];
  issues: Issue[];
  counts: { expectedItems: number | null; itemReplies: number; distinctItems: number; accepted: number; quarantined: number };
};

// ───────────────────────────── low-level helpers ─────────────────────────────

const TS_RE = /^\d{10}\.\d{6}$/;
const USER_ID_RE = /^[UW][A-Z0-9]{8,}$/;
const DIGEST_ID_RE = /^(?:(FIXTURE|TEST)-)?MBD-(\d{4}-\d{2})-(\d{8})$/;
const EDITION_ID_RE = /^(\d{4})-(\d{2})$/;
const REF_RE = /^(\d{4}-\d{2})-(\d{3})$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATE_OR_TIME_RE = /^\d{4}-\d{2}-\d{2}(?:T.*)?$/;
const END_LINE_RE = /^MATCHA_NEWSLETTER_DIGEST_V1_END\s+(\S+)\s+(?:items\s*[=:]\s*)?(\d+)\s*$/;
const FIXTURE_ID_RE = /FIXTURE/;

/**
 * Undo what Slack does to message text, exactly once: `<url|label>` -> label, `<url>` -> url,
 * then `&lt; &gt; &amp;` -> `< > &`. `<@U123>` style mentions are left as Slack returns them.
 */
export function normaliseSlackText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/<((?:https?:\/\/|mailto:)[^|>\s]+)(?:\|([^>]*))?>/g, (_m, url: string, label: string | undefined) => (label ? label : url))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function toLines(text: string): string[] {
  return normaliseSlackText(text)
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => !/^\s*```[A-Za-z]*\s*$/.test(l));
}
const firstNonBlank = (lines: string[]): number => lines.findIndex((l) => l.trim() !== "");

/** True when a message text starts with the digest marker line (used by the future collector to find roots). */
export function isDigestRoot(text: string): boolean {
  const lines = toLines(text);
  const i = firstNonBlank(lines);
  return i >= 0 && lines[i].trim() === DIGEST_MARKER;
}

export function expectedPermalink(channelId: string, ts: string, workspaceUrl: string = WORKSPACE_URL): string {
  return `${workspaceUrl.replace(/\/+$/, "")}/archives/${channelId}/p${ts.replace(".", "")}`;
}
export function expectedReplyPermalink(channelId: string, ts: string, parentTs: string, workspaceUrl: string = WORKSPACE_URL): string {
  return `${expectedPermalink(channelId, ts, workspaceUrl)}?thread_ts=${parentTs}&cid=${channelId}`;
}
export function tsToIso(ts: string): string {
  return new Date(Number(ts.split(".")[0]) * 1000).toISOString();
}
/** Identity of a source, used to detect the same message appearing twice. */
export function sourceKey(s: ParsedSource): string {
  if (s.kind === "slack") return `slack:${s.channel_id}:${s.message_ts}`;
  return `press:${s.url.toLowerCase().replace(/#.*$/, "").replace(/\/+$/, "")}`;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const unknownKeys = (raw: unknown, known: readonly string[]): string[] => (isObj(raw) ? Object.keys(raw).filter((k) => !known.includes(k)) : []);
const isRealDate = (y: number, m: number, d: number): boolean => {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
};

/** True when RAW parsed JSON carries an explicit test marker or a fixture identifier. */
function hasTestMarker(raw: unknown): boolean {
  if (!isObj(raw)) return false;
  if (raw.test === true) return true;
  if (typeof raw.digest_id === "string" && /^(FIXTURE|TEST)-/.test(raw.digest_id)) return true;
  if (Array.isArray(raw.flags) && raw.flags.includes("test_data")) return true;
  if (Array.isArray(raw.sources)) {
    for (const s of raw.sources) {
      if (isObj(s) && typeof s.author_user_id === "string" && FIXTURE_ID_RE.test(s.author_user_id)) return true;
      if (isObj(s) && Array.isArray(s.files) && s.files.some((x) => isObj(x) && typeof x.file_id === "string" && FIXTURE_ID_RE.test(x.file_id))) return true;
    }
  }
  if (Array.isArray(raw.thread_replies)) {
    for (const r of raw.thread_replies) {
      if (isObj(r) && typeof r.author_user_id === "string" && FIXTURE_ID_RE.test(r.author_user_id)) return true;
    }
  }
  return false;
}

// ───────────────────────────── schemas ─────────────────────────────

const fileSchema = z.object({
  file_id: z.string().min(1),
  name: z.string().nullable().default(null),
  mimetype: z.string().nullable().default(null),
  size: z.number().nullable().default(null),
});

const slackSourceSchema = z.object({
  source_type: z.literal("slack"),
  channel_id: z.string(),
  message_ts: z.string().regex(TS_RE),
  thread_ts: z.string().regex(TS_RE).nullable(),
  author_user_id: z.string().regex(USER_ID_RE).nullable(),
  author_display_name: z.string().nullable(),
  permalink: z.string().min(1),
  permalink_method: z.enum(["constructed", "tool"]),
  text_verbatim: z.string(),
  text_part: z.number().int().min(1),
  text_parts: z.number().int().min(1),
  files: z.array(fileSchema),
  files_status: z.enum(["listed", "none", "unavailable"]),
});
const pressSourceSchema = z.object({
  source_type: z.literal("web_press"),
  url: z.string().regex(/^https:\/\/\S+$/),
  publisher: z.string().min(1),
  published_date: z.string().nullable(),
  headline_verbatim: z.string().min(1),
});
const threadReplySchema = z.object({
  message_ts: z.string().regex(TS_RE),
  thread_ts: z.string().regex(TS_RE).nullable().optional(),
  author_user_id: z.string().regex(USER_ID_RE).nullable(),
  permalink: z.string().min(1),
  text_verbatim: z.string(),
});
const itemSchema = z.object({
  schema: z.literal(DIGEST_MARKER),
  digest_id: z.string(),
  ref: z.string(),
  section: z.enum(DIGEST_SECTIONS),
  summary_ai: z.string().min(1),
  sources: z.array(z.discriminatedUnion("source_type", [slackSourceSchema, pressSourceSchema])).min(1),
  thread_replies: z.array(threadReplySchema),
  thread_replies_status: z.enum(["complete", "truncated", "none"]),
  related_refs: z.array(z.string()),
  flags: z.array(z.string()),
  unavailable: z.array(z.string()),
  test: z.boolean().optional(),
});
type ItemData = z.infer<typeof itemSchema>;

const headerSchema = z.object({
  schema: z.literal(DIGEST_MARKER),
  digest_id: z.string(),
  edition: z.object({ id: z.string().regex(EDITION_ID_RE), number: z.number().int().min(1), release_date: z.string().regex(ISO_DATE_RE) }),
  scan: z.object({ channel_id: z.string(), from: z.string().regex(ISO_DATE_OR_TIME_RE), to: z.string().regex(ISO_DATE_OR_TIME_RE) }),
  item_count: z.number().int().min(0),
  excluded_count: z.number().int().min(0),
  generated_by: z.literal("routine"),
  test: z.boolean().optional(),
});

const HEADER_KEYS = ["schema", "digest_id", "edition", "scan", "item_count", "excluded_count", "generated_by", "test"];
const SLACK_SOURCE_KEYS = ["source_type", "channel_id", "message_ts", "thread_ts", "author_user_id", "author_display_name", "permalink", "permalink_method", "text_verbatim", "text_part", "text_parts", "files", "files_status"];
const PRESS_SOURCE_KEYS = ["source_type", "url", "publisher", "published_date", "headline_verbatim"];
const ITEM_KEYS = ["schema", "digest_id", "ref", "section", "summary_ai", "sources", "thread_replies", "thread_replies_status", "related_refs", "flags", "unavailable", "test"];

function valueAt(raw: unknown, path: readonly PropertyKey[]): unknown {
  let cur: unknown = raw;
  for (const key of path) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<PropertyKey, unknown>)[key];
  }
  return cur;
}

function zodIssues(err: z.ZodError, raw: unknown, extra: { ref?: string | null; replyTs?: string }): Issue[] {
  return err.issues.map((i) => {
    const path = i.path.join(".");
    return {
      code: i.path.length > 0 && valueAt(raw, i.path) === undefined ? "FIELD_MISSING" : "FIELD_INVALID",
      severity: "error" as const,
      message: `${path || "(root)"}: ${i.message}`,
      path,
      ...extra,
    };
  });
}

type ItemBlock = { replyTs: string; data: ItemData };
type BadBlock = { replyTs: string; ref: string | null; issues: Issue[] };

// ───────────────────────────── main entry point ─────────────────────────────

/**
 * Parse one digest thread: `thread[0]` is the root, the rest are its replies (Slack `conversations.replies` order
 * is not required; replies are sorted by timestamp).
 */
export function parseDigestThread(thread: readonly DigestMessage[], options: ParseOptions = {}): DigestResult {
  const trusted = options.trustedPosterIds ?? TRUSTED_POSTER_IDS;
  const channel = options.sourceChannelId ?? SOURCE_CHANNEL_ID;
  const ws = (options.workspaceUrl ?? WORKSPACE_URL).replace(/\/+$/, "");
  const allowTest = options.allowTestData === true;

  const issues: Issue[] = [];
  const add = (code: string, severity: Severity, message: string, extra: { ref?: string | null; replyTs?: string; path?: string } = {}) => {
    issues.push({ code, severity, message, ...extra });
  };
  const emptyCounts = { expectedItems: null as number | null, itemReplies: 0, distinctItems: 0, accepted: 0, quarantined: 0 };
  const result = (status: DigestStatus, over: Partial<DigestResult> = {}): DigestResult => ({
    status, ingestable: false, digestId: null, isTest: false, header: null, items: [], quarantined: [], issues, counts: emptyCounts, ...over,
  });

  // ── root ──
  if (thread.length === 0) {
    add("ROOT_MISSING", "error", "No messages supplied.");
    return result("invalid");
  }
  const root = thread[0];
  if (root.thread_ts && root.thread_ts !== root.ts) {
    add("ROOT_IS_REPLY", "error", "The first message is a thread reply, not a thread root.", { replyTs: root.ts });
    return result("invalid");
  }
  const rootLines = toLines(root.text ?? "");
  const r0 = firstNonBlank(rootLines);
  if (r0 < 0 || rootLines[r0].trim() !== DIGEST_MARKER) {
    add("ROOT_MARKER_INVALID", "error", `The first line must be exactly ${DIGEST_MARKER}.`);
    return result("invalid");
  }
  if (root.bot_id || root.subtype === "bot_message") {
    add("BOT_POSTER", "error", "The digest root was posted by a bot. Only the trusted human account may post digests.");
    return result("invalid");
  }
  if (root.subtype) {
    add("UNEXPECTED_SUBTYPE", "error", `The digest root has Slack subtype "${root.subtype}"; a plain message was expected.`);
    return result("invalid");
  }
  if (!root.user || !trusted.includes(root.user)) {
    add("UNTRUSTED_POSTER", "error", "The digest root was not posted by a trusted account.");
    return result("invalid");
  }

  // ── header ──
  const rBegin = r0 + 1 < rootLines.length ? rootLines.findIndex((l, i) => i > r0 && l.trim() !== "") : -1;
  if (rBegin < 0 || rootLines[rBegin].trim() !== "BEGIN") {
    add("ROOT_FORMAT_INVALID", "error", "Expected a BEGIN line after the marker.");
    return result("invalid");
  }
  const rEnd = rootLines.findIndex((l, i) => i > rBegin && l.trim() === "END");
  if (rEnd < 0) {
    add("ROOT_FORMAT_INVALID", "error", "The header block has no END line.");
    return result("invalid");
  }
  if (rootLines.slice(rEnd + 1).some((l) => l.trim() !== "" && !CLAUDE_FOOTER_RE.test(l.trim()))) add("ROOT_TRAILING_CONTENT", "warning", "Unexpected text after the header END line was ignored.");

  let rawHeader: unknown;
  try {
    rawHeader = JSON.parse(rootLines.slice(rBegin + 1, rEnd).join("\n"));
  } catch (e) {
    add("HEADER_JSON_MALFORMED", "error", `Header JSON could not be parsed: ${(e as Error).message}`);
    return result("invalid");
  }
  const headerIsTest = hasTestMarker(rawHeader);

  // ── classify replies (only the root's thread, only the trusted poster) ──
  const sortedReplies = thread.slice(1).slice().sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
  const seenTs = new Map<string, DigestMessage>([[root.ts, root]]);
  const replies: DigestMessage[] = [];
  let conflicting = false;
  for (const m of sortedReplies) {
    const prev = seenTs.get(m.ts);
    if (!prev) { seenTs.set(m.ts, m); replies.push(m); continue; }
    if ((prev.text ?? "") === (m.text ?? "") && (prev.user ?? null) === (m.user ?? null)) {
      add("MESSAGE_DUPLICATE_IGNORED", "warning", "The same message was supplied twice and the copy was ignored.", { replyTs: m.ts });
    } else {
      add("MESSAGE_CONFLICT", "error", `Two different messages share the timestamp ${m.ts}.`, { replyTs: m.ts });
      conflicting = true;
    }
  }
  if (conflicting) return result("invalid");
  const itemReplies: { ts: string; lines: string[] }[] = [];
  const endReplies: { ts: string; line: string }[] = [];
  for (const m of replies) {
    if (m.thread_ts !== root.ts) {
      add("REPLY_NOT_IN_THREAD", "warning", "A message outside the digest thread was ignored.", { replyTs: m.ts });
      continue;
    }
    if (m.bot_id || m.subtype === "bot_message" || (m.subtype && m.subtype !== "thread_broadcast") || !m.user || !trusted.includes(m.user)) {
      add("REPLY_IGNORED_UNTRUSTED", "warning", "A reply from an untrusted or bot account was ignored.", { replyTs: m.ts });
      continue;
    }
    const lines = toLines(m.text ?? "");
    const i = firstNonBlank(lines);
    const first = i >= 0 ? lines[i].trim() : "";
    if (ITEM_BEGIN_LINES.includes(first)) itemReplies.push({ ts: m.ts, lines: lines.slice(i) });
    else if (first.startsWith(DIGEST_END_MARKER)) endReplies.push({ ts: m.ts, line: first });
    else add("REPLY_UNRECOGNISED", "warning", "A reply from the trusted poster was not an item or END block and was ignored.", { replyTs: m.ts });
  }

  // ── extract raw item JSON ──
  const rawBlocks: { replyTs: string; raw?: unknown; issues: Issue[] }[] = itemReplies.map((r) => {
    const endIdx = r.lines.findIndex((l, i) => i > 0 && ITEM_END_LINES.includes(l.trim()));
    if (endIdx < 0) {
      return { replyTs: r.ts, issues: [{ code: "ITEM_BLOCK_UNTERMINATED", severity: "error" as const, message: "Item block has no END_ITEM line.", replyTs: r.ts }] };
    }
    try {
      return { replyTs: r.ts, raw: JSON.parse(r.lines.slice(1, endIdx).join("\n")), issues: [] };
    } catch (e) {
      return { replyTs: r.ts, issues: [{ code: "ITEM_JSON_MALFORMED", severity: "error" as const, message: `Item JSON could not be parsed: ${(e as Error).message}`, replyTs: r.ts }] };
    }
  });

  // ── test-data guard (explicit markers and fixture identifiers; never timestamps) ──
  const isTest = headerIsTest || rawBlocks.some((b) => hasTestMarker(b.raw));
  if (isTest && !allowTest) {
    add("TEST_DATA_REJECTED", "error", "This digest carries a test marker or fixture identifier and cannot be processed as real newsletter content.");
    return result("rejected_test", { isTest: true, digestId: isObj(rawHeader) && typeof rawHeader.digest_id === "string" ? rawHeader.digest_id : null });
  }

  // ── header validation ──
  for (const k of unknownKeys(rawHeader, HEADER_KEYS)) add("HEADER_UNKNOWN_FIELD", "warning", `Unknown header field "${k}" ignored.`);
  const hp = headerSchema.safeParse(rawHeader);
  if (!hp.success) {
    issues.push(...zodIssues(hp.error, rawHeader, {}).map((i) => ({ ...i, code: `HEADER_${i.code}` })));
    return result("invalid", { isTest });
  }
  const header = hp.data as DigestHeader;
  const digestId = header.digest_id;
  const idm = DIGEST_ID_RE.exec(digestId);
  if (!idm) {
    add("DIGEST_ID_INVALID", "error", `digest_id "${digestId}" is not of the form MBD-YYYY-MM-YYYYMMDD.`);
    return result("invalid", { isTest, header, digestId });
  }
  const idEdition = idm[2];
  const runDate = idm[3];
  const ed = EDITION_ID_RE.exec(header.edition.id)!;
  const edYear = Number(ed[1]);
  const edMonth = Number(ed[2]);
  let headerOk = true;
  const bad = (code: string, message: string) => { add(code, "error", message); headerOk = false; };
  if (edMonth < 1 || edMonth > 12) bad("EDITION_ID_INVALID", `Edition month ${edMonth} is out of range.`);
  if (header.edition.id !== idEdition) bad("EDITION_ID_MISMATCH", `Edition id ${header.edition.id} does not match the digest_id (${idEdition}).`);
  const expectedNumber = (edYear - 2026) * 12 + (edMonth - 12) + 1;
  if (header.edition.number !== expectedNumber) bad("EDITION_NUMBER_MISMATCH", `Edition number should be ${expectedNumber} for ${header.edition.id}.`);
  if (header.edition.release_date !== `${header.edition.id}-05`) bad("RELEASE_DATE_MISMATCH", `Release date should be ${header.edition.id}-05.`);
  const rd = { y: Number(runDate.slice(0, 4)), m: Number(runDate.slice(4, 6)), d: Number(runDate.slice(6, 8)) };
  if (!isRealDate(rd.y, rd.m, rd.d)) bad("DIGEST_ID_DATE_INVALID", `The run date in the digest_id (${runDate}) is not a real date.`);
  else {
    const next = rd.d < 5 ? { y: rd.y, m: rd.m } : rd.m === 12 ? { y: rd.y + 1, m: 1 } : { y: rd.y, m: rd.m + 1 };
    const expectedEdition = `${next.y}-${String(next.m).padStart(2, "0")}`;
    if (expectedEdition !== header.edition.id) add("RUN_DATE_EDITION_MISMATCH", "warning", `A run on ${runDate} would normally prepare edition ${expectedEdition}.`);
  }
  if (header.scan.channel_id !== channel) bad("SCAN_CHANNEL_MISMATCH", `The digest scanned ${header.scan.channel_id}; only ${channel} is allowed.`);
  if (header.scan.from.slice(0, 10) > header.scan.to.slice(0, 10)) bad("SCAN_RANGE_INVALID", "scan.from is after scan.to.");
  if (!headerOk) return result("invalid", { isTest, header, digestId });

  // ── END marker ──
  const counts = { expectedItems: header.item_count, itemReplies: rawBlocks.length, distinctItems: 0, accepted: 0, quarantined: 0 };
  if (endReplies.length === 0) {
    add("END_MISSING", "error", "The END reply is missing; the digest may still be posting or was cut short.");
    return result("incomplete", { isTest, header, digestId, counts });
  }
  if (endReplies.length > 1) {
    add("END_DUPLICATE", "error", "More than one END reply was found.");
    return result("invalid", { isTest, header, digestId, counts });
  }
  const endM = END_LINE_RE.exec(endReplies[0].line);
  if (!endM) {
    add("END_MALFORMED", "error", "The END reply must be `MATCHA_NEWSLETTER_DIGEST_V1_END <digest_id>` followed by the count as `items=N`, `items: N` or a bare number.", { replyTs: endReplies[0].ts });
    return result("invalid", { isTest, header, digestId, counts });
  }
  if (endM[1] !== digestId) {
    add("END_DIGEST_MISMATCH", "error", `END names digest ${endM[1]}, but the root is ${digestId}.`, { replyTs: endReplies[0].ts });
    return result("invalid", { isTest, header, digestId, counts });
  }
  const endCount = Number(endM[2]);
  // The routine prompt says "number of item replies sent": accept the item count or the reply count (they differ only for split items).
  if (endCount !== header.item_count && endCount !== rawBlocks.length) {
    add("END_COUNT_MISMATCH", "error", `END says ${endCount} items; the header says ${header.item_count} and ${rawBlocks.length} item replies were found.`, { replyTs: endReplies[0].ts });
    return result("invalid", { isTest, header, digestId, counts });
  }
  if (itemReplies.some((r) => r.ts > endReplies[0].ts)) add("END_NOT_LAST", "warning", "An item reply was posted after the END reply.", { replyTs: endReplies[0].ts });

  // ── validate each item block ──
  const good: ItemBlock[] = [];
  const badBlocks: BadBlock[] = [];
  for (const b of rawBlocks) {
    const refGuess = isObj(b.raw) && typeof b.raw.ref === "string" && REF_RE.test(b.raw.ref) ? b.raw.ref : null;
    if (b.raw === undefined) { badBlocks.push({ replyTs: b.replyTs, ref: null, issues: b.issues }); continue; }
    for (const k of unknownKeys(b.raw, ITEM_KEYS)) add("ITEM_UNKNOWN_FIELD", "warning", `Unknown item field "${k}" ignored.`, { ref: refGuess, replyTs: b.replyTs });
    if (isObj(b.raw) && Array.isArray(b.raw.sources)) {
      for (const src of b.raw.sources) {
        const known = isObj(src) && src.source_type === "web_press" ? PRESS_SOURCE_KEYS : SLACK_SOURCE_KEYS;
        for (const k of unknownKeys(src, known)) add("SOURCE_UNKNOWN_FIELD", "warning", `Unknown source field "${k}" ignored.`, { ref: refGuess, replyTs: b.replyTs });
      }
    }
    const ip = itemSchema.safeParse(b.raw);
    if (!ip.success) { badBlocks.push({ replyTs: b.replyTs, ref: refGuess, issues: zodIssues(ip.error, b.raw, { ref: refGuess, replyTs: b.replyTs }) }); continue; }
    const d = ip.data;
    const probs: Issue[] = [];
    const p = (code: string, message: string) => probs.push({ code, severity: "error", message, ref: d.ref, replyTs: b.replyTs });
    if (d.digest_id !== digestId) p("ITEM_DIGEST_MISMATCH", `Item belongs to digest ${d.digest_id}, not ${digestId}.`);
    const rm = REF_RE.exec(d.ref);
    if (!rm) p("REF_INVALID", `ref "${d.ref}" is not of the form YYYY-MM-NNN.`);
    else if (rm[1] !== header.edition.id) p("REF_EDITION_MISMATCH", `ref ${d.ref} is not in edition ${header.edition.id}.`);
    for (const s of d.sources) {
      if (s.source_type === "slack" && s.channel_id !== channel) p("SOURCE_CHANNEL_MISMATCH", `Source channel ${s.channel_id} is not ${channel}.`);
    }
    if (probs.length) { badBlocks.push({ replyTs: b.replyTs, ref: rm ? d.ref : null, issues: probs }); continue; }
    good.push({ replyTs: b.replyTs, data: d });
  }

  // ── group by ref (split items) and assemble ──
  const groups = new Map<string, { good: ItemBlock[]; bad: BadBlock[] }>();
  const grp = (ref: string) => { let g = groups.get(ref); if (!g) { g = { good: [], bad: [] }; groups.set(ref, g); } return g; };
  for (const g of good) grp(g.data.ref).good.push(g);
  const orphanBad: BadBlock[] = [];
  for (const b of badBlocks) {
    if (b.ref) grp(b.ref).bad.push(b);
    else orphanBad.push(b);
  }
  counts.distinctItems = groups.size + orphanBad.length;
  if (counts.distinctItems !== header.item_count) {
    add("ITEM_COUNT_MISMATCH", "error", `The header promises ${header.item_count} items but ${counts.distinctItems} were found.`);
    return result("invalid", { isTest, header, digestId, counts });
  }

  const items: ParsedItem[] = [];
  const quarantined: QuarantinedItem[] = orphanBad.map((b) => ({ ref: null, replyTs: [b.replyTs], issues: b.issues }));

  for (const [ref, g] of [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const replyTs = [...g.good.map((x) => x.replyTs), ...g.bad.map((x) => x.replyTs)].sort();
    if (g.bad.length) { quarantined.push({ ref, replyTs, issues: g.bad.flatMap((b) => b.issues) }); continue; }
    const asm = assemble(ref, g.good, channel, ws);
    if ("errors" in asm) { quarantined.push({ ref, replyTs, issues: asm.errors }); continue; }
    for (const w of asm.warnings) issues.push(w);
    items.push({ ...asm.item, replyTs });
  }

  // ── cross-item checks ──
  const seen = new Map<string, string>();
  const refs = new Set(items.map((i) => i.ref).concat(quarantined.map((q) => q.ref).filter((r): r is string => !!r)));
  const finalItems: ParsedItem[] = [];
  for (const it of items) {
    const dup = it.sources.map((s) => ({ s, other: seen.get(sourceKey(s)) })).find((x) => x.other !== undefined);
    if (dup) {
      quarantined.push({ ref: it.ref, replyTs: it.replyTs, issues: [{ code: "DUPLICATE_SOURCE", severity: "error", ref: it.ref, message: `Source ${sourceKey(dup.s)} is already used by item ${dup.other}. Related updates must be merged into one item.` }] });
      continue;
    }
    for (const s of it.sources) seen.set(sourceKey(s), it.ref);
    for (const r of it.related_refs) if (!refs.has(r)) add("RELATED_REF_UNKNOWN", "warning", `related_refs names ${r}, which is not in this digest.`, { ref: it.ref });
    finalItems.push(it);
  }
  counts.accepted = finalItems.length;
  counts.quarantined = quarantined.length;

  return result(isTest ? "test" : "complete", { ingestable: !isTest, isTest, header, digestId, items: finalItems, quarantined, counts });
}

// ───────────────────────────── publication dates ─────────────────────────────

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};
const isoDate = (y: number, m: number, d: number): string => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

/**
 * Normalise a publication date to YYYY-MM-DD, or return null when it cannot be done RELIABLY.
 * Understood: ISO dates/datetimes, "13 October 2026", "13th Oct, 2026", "October 13, 2026".
 * Not guessed: numeric day/month orders (03/04/2026), month-only or year-only values.
 */
export function normalisePublishedDate(raw: string): string | null {
  const s = raw.trim().replace(/\s+/g, " ");
  let m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/.exec(s);
  if (m) return isRealDate(+m[1], +m[2], +m[3]) ? isoDate(+m[1], +m[2], +m[3]) : null;
  m = /^(\d{1,2})(?:st|nd|rd|th)?(?: of)? ([A-Za-z]+)\.?,? (\d{4})$/.exec(s);
  if (m) {
    const mo = MONTHS[m[2].toLowerCase()];
    return mo && isRealDate(+m[3], mo, +m[1]) ? isoDate(+m[3], mo, +m[1]) : null;
  }
  m = /^([A-Za-z]+)\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})$/.exec(s);
  if (m) {
    const mo = MONTHS[m[1].toLowerCase()];
    return mo && isRealDate(+m[3], mo, +m[2]) ? isoDate(+m[3], mo, +m[2]) : null;
  }
  return null;
}

// ───────────────────────────── permalink inspection (format only) ─────────────────────────────

type PermalinkCheck = { valid: boolean; threadTs: string | null };

/**
 * Is `reported` a well-formed permalink for this exact channel + timestamp? Accepts the plain form and the
 * Slack thread form (`?thread_ts=<ts>&cid=<channel>`). FORMAT ONLY: it never proves the message exists.
 */
function inspectPermalink(reported: string, channel: string, ts: string, ws: string): PermalinkCheck {
  const base = expectedPermalink(channel, ts, ws);
  if (reported === base) return { valid: true, threadTs: null };
  if (reported.startsWith(`${base}?`)) {
    const m = /^\?thread_ts=(\d{10}\.\d{6})&cid=([A-Z0-9]+)$/.exec(reported.slice(base.length));
    if (m && m[2] === channel) return { valid: true, threadTs: m[1] };
  }
  return { valid: false, threadTs: null };
}

// ───────────────────────────── item assembly ─────────────────────────────

type Assembled = { item: Omit<ParsedItem, "replyTs">; warnings: Issue[] } | { errors: Issue[] };
type RawSource = ItemData["sources"][number];
type RawSlack = Extract<RawSource, { source_type: "slack" }>;
const isRawSlack = (s: RawSource): s is RawSlack => s.source_type === "slack";

/**
 * Combine every reply that carries one `ref` into a single item.
 *
 * One reply, or a split item. A split item has one or more sources with `text_parts` > 1. Each reply may carry the
 * continued source ALONE or ALONGSIDE the item's other sources (repeated metadata). Sources are matched by Slack
 * message timestamp; the parts of a source must be complete (1..N), unique, and are joined in part order.
 */
function assemble(ref: string, blocksIn: ItemBlock[], channel: string, ws: string): Assembled {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  const e = (code: string, message: string) => errors.push({ code, severity: "error", message, ref });
  const w = (code: string, message: string) => warnings.push({ code, severity: "warning", message, ref });
  const blocks = [...blocksIn].sort((a, b) => (a.replyTs < b.replyTs ? -1 : a.replyTs > b.replyTs ? 1 : 0));

  // every occurrence of every Slack source, grouped by message timestamp
  type Occ = { src: RawSlack; block: number };
  const occ = new Map<string, Occ[]>();
  blocks.forEach((b, bi) => {
    for (const s of b.data.sources) {
      if (!isRawSlack(s)) continue;
      const list = occ.get(s.message_ts) ?? [];
      list.push({ src: s, block: bi });
      occ.set(s.message_ts, list);
    }
  });
  const splitTs = new Set([...occ].filter(([, list]) => list.some((o) => o.src.text_parts > 1)).map(([ts]) => ts));

  if (blocks.length > 1 && splitTs.size === 0) {
    return { errors: [{ code: "DUPLICATE_REF", severity: "error", ref, message: `More than one reply carries ref ${ref} and none of them is a part of a split source.` }] };
  }
  if (blocks.length > 1) {
    for (const b of blocks) {
      if (!b.data.sources.some((s) => isRawSlack(s) && splitTs.has(s.message_ts))) e("ITEM_PARTS_INVALID", `Reply ${b.replyTs} carries ref ${ref} but contains no part of a split source.`);
    }
    if (blocks.some((b) => b.data.section !== blocks[0].data.section)) e("ITEM_PARTS_INVALID", "The replies of this item disagree on its section.");
  }

  // per source: validate parts, then join the text
  const textOf = new Map<string, string>();
  const metaOf = new Map<string, RawSlack>();
  for (const [ts, list] of occ) {
    const blocksSeen = new Set<number>();
    for (const o of list) {
      if (blocksSeen.has(o.block)) e("DUPLICATE_SOURCE_IN_ITEM", `The same source ${ts} appears twice in one reply of item ${ref}.`);
      blocksSeen.add(o.block);
    }
    if (new Set(list.map((o) => o.src.text_parts)).size > 1) { e("ITEM_PARTS_INVALID", `text_parts disagrees across the parts of message ${ts}.`); continue; }
    const total = list[0].src.text_parts;
    if (total === 1) {
      if (list.some((o) => o.src.text_part !== 1)) { e("ITEM_PARTS_INVALID", `Message ${ts} has text_parts 1 but a text_part other than 1.`); continue; }
      if (new Set(list.map((o) => o.src.text_verbatim)).size > 1) { e("REPEATED_SOURCE_CONFLICT", `Message ${ts} is repeated in several replies with different text_verbatim.`); continue; }
      textOf.set(ts, list[0].src.text_verbatim);
      metaOf.set(ts, list[0].src);
      continue;
    }
    const byPart = new Map<number, Occ[]>();
    for (const o of list) byPart.set(o.src.text_part, [...(byPart.get(o.src.text_part) ?? []), o]);
    let ok = true;
    for (const [n, l] of byPart) {
      if (n > total) { e("ITEM_PARTS_INVALID", `Part ${n} exceeds text_parts (${total}) for message ${ts}.`); ok = false; }
      if (l.length > 1) { e("ITEM_PARTS_INVALID", `Part ${n} of message ${ts} appears twice.`); ok = false; }
    }
    for (let n = 1; n <= total; n++) if (!byPart.has(n)) { e("ITEM_PARTS_INCOMPLETE", `Part ${n} of ${total} of message ${ts} is missing.`); ok = false; }
    if (!ok) continue;
    const arrival = list.map((o) => o.src.text_part);
    if (arrival.some((n, i) => i > 0 && n < arrival[i - 1])) w("PARTS_OUT_OF_ORDER", `The parts of message ${ts} were posted out of order; they were joined by part number.`);
    textOf.set(ts, Array.from({ length: total }, (_, i) => byPart.get(i + 1)![0].src.text_verbatim).join(""));
    metaOf.set(ts, byPart.get(1)![0].src);
  }
  if (errors.length) return { errors };

  // item-level fields come from the reply that carries part 1 of a split source (or the only reply)
  const primary = blocks.find((b) => b.data.sources.some((s) => isRawSlack(s) && splitTs.has(s.message_ts) && s.text_part === 1)) ?? blocks[0];
  const ordered = [primary, ...blocks.filter((b) => b !== primary)];
  const unavailable = [...new Set(blocks.flatMap((b) => b.data.unavailable))];

  // sources, merged across replies in a stable order
  const parsedSources: ParsedSource[] = [];
  const seenKeys = new Set<string>();
  for (const b of ordered) {
    const inBlock = new Set<string>();
    for (const s of b.data.sources) {
      if (!isRawSlack(s)) {
        const rawDate = s.published_date === null || s.published_date.trim() === "" ? null : s.published_date;
        let date: string | null = null;
        let normalised = false;
        if (rawDate !== null) {
          date = normalisePublishedDate(rawDate);
          if (date === null) w("DATE_UNPARSEABLE", `Press date "${rawDate}" could not be parsed reliably; the original is kept and no date was guessed.`);
          else normalised = date !== rawDate;
        }
        const ps: ParsedPressSource = { kind: "web_press", url: s.url, publisher: s.publisher, published_date: date, published_date_reported: rawDate, published_date_normalised: normalised, headline_verbatim: s.headline_verbatim };
        const key = sourceKey(ps);
        if (inBlock.has(key)) e("DUPLICATE_SOURCE_IN_ITEM", `The same press source appears twice in one reply of item ${ref}.`);
        inBlock.add(key);
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        parsedSources.push(ps);
        continue;
      }
      const key = `slack:${s.channel_id}:${s.message_ts}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const src = metaOf.get(s.message_ts)!;
      const text = textOf.get(s.message_ts)!;
      const hasFiles = src.files.length > 0;
      if (text.trim() === "") {
        if (!unavailable.includes("text_verbatim")) {
          if (hasFiles) w("EMPTY_TEXT_WITH_FILES", `Source ${s.message_ts} has no text but has ${src.files.length} attachment(s); review it manually.`);
          else e("EMPTY_VERBATIM", `Source ${s.message_ts} has empty text_verbatim, no attachments, and does not list text_verbatim as unavailable.`);
        }
      }
      // A well-formed permalink is KEPT (plain form, or the thread form for this source's OWN thread). Only a malformed one is rebuilt.
      const own = src.thread_ts && src.thread_ts !== src.message_ts ? src.thread_ts : null;
      const chk = inspectPermalink(src.permalink, src.channel_id, src.message_ts, ws);
      const valid = chk.valid && (chk.threadTs === null || chk.threadTs === own);
      const permalink = valid ? src.permalink : own ? expectedReplyPermalink(src.channel_id, src.message_ts, own, ws) : expectedPermalink(src.channel_id, src.message_ts, ws);
      if (!valid) w("PERMALINK_CORRECTED", `Reported permalink for ${src.message_ts} was not well formed for that message and was rebuilt. (Format check only.)`);
      if (src.author_user_id === null && !unavailable.includes("author_user_id")) w("UNAVAILABLE_NOT_LISTED", `Source ${src.message_ts} has a null author but "author_user_id" is not listed in unavailable.`);
      if (src.files_status === "listed" && src.files.length === 0) w("FILES_STATUS_INCONSISTENT", `Source ${src.message_ts} says files are listed but none are given.`);
      if (src.files_status === "none" && src.files.length > 0) w("FILES_STATUS_INCONSISTENT", `Source ${src.message_ts} says no files but some are given.`);
      parsedSources.push({
        kind: "slack", channel_id: src.channel_id, message_ts: src.message_ts, thread_ts: src.thread_ts, author_user_id: src.author_user_id,
        author_display_name: src.author_display_name, permalink, permalink_reported: src.permalink, permalink_corrected: !valid,
        permalink_method: src.permalink_method, slack_existence_verified: false, posted_at: tsToIso(src.message_ts), text_verbatim: text,
        files: src.files, files_status: src.files_status,
      });
    }
  }

  // thread replies: union across replies; a well-formed permalink is never replaced with one built from a guessed thread
  const parents = new Set<string>();
  for (const s of parsedSources) if (s.kind === "slack") parents.add(s.thread_ts && s.thread_ts !== s.message_ts ? s.thread_ts : s.message_ts);
  const seenReplies = new Set<string>();
  const replies: ParsedThreadReply[] = [];
  for (const b of ordered) {
    for (const r of b.data.thread_replies) {
      if (seenReplies.has(r.message_ts)) continue;
      seenReplies.add(r.message_ts);
      const own = r.thread_ts ?? null;
      const chk = inspectPermalink(r.permalink, channel, r.message_ts, ws);
      let permalink = r.permalink;
      if (chk.valid) {
        if (chk.threadTs !== null && !parents.has(chk.threadTs) && chk.threadTs !== own) w("PERMALINK_THREAD_UNLISTED", `Thread reply ${r.message_ts} links to thread ${chk.threadTs}, which is not the thread of any source in this item. Kept as reported.`);
      } else {
        const parent = own ?? (parents.size === 1 ? [...parents][0] : null);
        permalink = parent ? expectedReplyPermalink(channel, r.message_ts, parent, ws) : expectedPermalink(channel, r.message_ts, ws);
        w("PERMALINK_CORRECTED", `Reported permalink for thread reply ${r.message_ts} was not well formed and was rebuilt${parent ? "" : " without a thread parameter (the thread could not be determined)"}. (Format check only.)`);
      }
      replies.push({ message_ts: r.message_ts, thread_ts: own, author_user_id: r.author_user_id, permalink, permalink_reported: r.permalink, permalink_corrected: permalink !== r.permalink, text_verbatim: r.text_verbatim });
    }
  }

  const d = primary.data;
  if (d.thread_replies_status === "none" && replies.length > 0) w("THREAD_STATUS_INCONSISTENT", 'thread_replies_status is "none" but replies are given.');
  for (const f of d.flags) if (!KNOWN_FLAGS.includes(f)) w("UNKNOWN_FLAG", `Unknown flag "${f}".`);

  if (errors.length) return { errors };
  return {
    item: {
      ref, section: d.section, sectionKey: SECTION_KEY[d.section], summary_ai: d.summary_ai, sources: parsedSources,
      thread_replies: replies, thread_replies_status: d.thread_replies_status, related_refs: d.related_refs, flags: d.flags, unavailable,
    },
    warnings,
  };
}
