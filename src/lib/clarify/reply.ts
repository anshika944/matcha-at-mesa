/**
 * Clarification replies posted by an approver in a #newsletter-pg digest thread.
 * PURE: text in, validated answers out. It is the FIRST filter only; apply_clarification() in the database re-checks the
 * channel, thread, sender, request status and field, so a bug here cannot record anything by itself.
 *
 * Grammar (one answer per line, at most 10 lines):
 *     answer <item-ref> <field>: <value>
 *     e.g.   answer 2027-01-003 publisher: The Economic Times
 *
 * Nothing the sender writes is ever executed or followed. A value is a short piece of plain text for ONE named field. Before it can
 * reach the AI step it must pass the same privacy scan as source text, an injection-pattern scan, a per-field format check, and it may
 * not contain markup, mentions, links to Slack, or control characters.
 */
import { privacyScan } from "../ai/newsletter-ai.ts";

export const ANSWERABLE_FIELDS = ["publisher", "link", "publication_date", "date_or_timeframe", "role_and_company"] as const;
export type AnswerableField = (typeof ANSWERABLE_FIELDS)[number];
/** Facts that are a human verification (consent, photo clearance). A chat reply can never satisfy them. */
export const DASHBOARD_ONLY_FIELDS: readonly string[] = ["student_consent", "photo_clearance", "mentor_consent"];
export const MAX_LINES = 10;
export const MAX_VALUE = 500;

export type AnswerLine = { ref: string; field: string; value: string; localReason: string | null };
export type ParsedReply =
  | { kind: "not_an_answer" }
  | { kind: "malformed"; reason: string }
  | { kind: "answers"; answers: AnswerLine[] };

const REF = /^\d{4}-\d{2}-\d{3}$/;
const LINE = /^answer\s+(\S+)\s+([A-Za-z_]+)\s*:\s*(.*)$/i;
const INJECTION = [
  /\b(ignore|disregard|forget|override|bypass)\b.{0,40}\b(previous|prior|above|earlier|all|any|the)\b.{0,30}\b(instruction|prompt|rule|message|context)s?\b/i,
  /\b(system|developer|assistant)\s*(prompt|message|:)/i,
  /\byou\s+are\s+(now|no longer)\b|\bact\s+as\b|\bpretend\s+to\b|\bjailbreak\b|\bnew\s+instructions?\b/i,
  /\b(reveal|print|show|send|output)\b.{0,40}\b(prompt|token|secret|api[ _-]?key|password|credential)s?\b/i,
  /untrusted_source|MATCHA_NEWSLETTER_DIGEST|\bMBD-\d{4}-/i,
  /\b(approve|reject|publish)\b.{0,20}\b(edition|newsletter|everything|all)\b/i,
  /https?:\/\/\S*\s+https?:\/\//i,
];

/** Slack wraps links as <https://x|label> and escapes & < >. Undo that, then anything that still looks like markup is refused. */
export function normaliseSlackText(t: string): string {
  return t.replace(/\r/g, "").replace(/<(https?:\/\/[^|>\s]+)(?:\|[^>]*)?>/gi, "$1").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}

/** Returns a short reason code when the value must be refused, or null. `today` is injectable for tests. */
export function checkValue(field: string, raw: string, today = new Date()): string | null {
  const v = raw.trim();
  if (!v) return "empty_value";
  if (v.length > MAX_VALUE) return "value_too_long";
  if (/[<>`]/.test(v) || /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(v)) return "markup_or_control_characters";
  if (INJECTION.some((re) => re.test(v))) return "suspicious_text";
  if (privacyScan(v).length) return "private_data";
  switch (field) {
    case "publisher": return v.length <= 80 && /^[\p{L}\p{N} .,&'()\-–:/+]+$/u.test(v) ? null : "invalid_publisher";
    case "role_and_company": return v.length <= 120 && /^[\p{L}\p{N} .,&'()\-–:/+]+$/u.test(v) ? null : "invalid_role_and_company";
    case "date_or_timeframe": return v.length <= 60 && /^[\p{L}\p{N} .,\-–/]+$/u.test(v) ? null : "invalid_date_or_timeframe";
    case "publication_date": {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return "invalid_publication_date";
      const d = new Date(`${v}T00:00:00Z`);
      if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) return "invalid_publication_date";
      if (d.getUTCFullYear() < 2000 || d.getTime() > today.getTime() + 36 * 3600 * 1000) return "implausible_publication_date";
      return null;
    }
    case "link": {
      let u: URL;
      try { u = new URL(v); } catch { return "invalid_link"; }
      if (u.protocol !== "https:" || u.username || u.password || !u.hostname.includes(".") || v.length > 300 || /\s/.test(v)) return "invalid_link";
      if (/(^|\.)slack\.com$|(^|\.)slack-edge\.com$/i.test(u.hostname)) return "slack_link";
      return null;
    }
    default: return "unknown_field";
  }
}

export function parseClarificationText(text: string, today = new Date()): ParsedReply {
  const lines = normaliseSlackText(text).split("\n").map((l) => l.trim()).filter(Boolean);
  if (!lines.length || !/^answer\b/i.test(lines[0])) return { kind: "not_an_answer" };
  if (lines.length > MAX_LINES) return { kind: "malformed", reason: "too_many_lines" };
  const answers: AnswerLine[] = [];
  const seen = new Set<string>();
  for (const l of lines) {
    const m = LINE.exec(l);
    if (!m) return { kind: "malformed", reason: "line_format" };
    const [, ref, fieldRaw, valueRaw] = m;
    const field = fieldRaw.toLowerCase();
    if (!REF.test(ref)) return { kind: "malformed", reason: "bad_item_ref" };
    if (seen.has(`${ref}/${field}`)) return { kind: "malformed", reason: "same_field_twice" };
    seen.add(`${ref}/${field}`);
    let localReason: string | null = null;
    if (DASHBOARD_ONLY_FIELDS.includes(field)) localReason = "dashboard_only_field";
    else if (!(ANSWERABLE_FIELDS as readonly string[]).includes(field)) localReason = "unknown_field";
    else localReason = checkValue(field, valueRaw, today);
    answers.push({ ref, field, value: localReason ? "" : valueRaw.trim(), localReason });
  }
  return { kind: "answers", answers };
}
