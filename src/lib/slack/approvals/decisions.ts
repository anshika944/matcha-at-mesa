/**
 * Approval / rejection decisions made by replying in a #newsletter-pg digest thread.
 * Pure: takes the thread's messages, returns candidate decisions and the reason every other reply was ignored.
 * This is only the FIRST filter. The database function apply_slack_decision() re-checks everything (channel, thread,
 * approver, first-valid-wins, expiry, content freshness), so a bug here cannot approve anything by itself.
 */
import { APPROVER_SLACK_IDS } from "../constants.ts";
export const APPROVER_IDS: readonly string[] = APPROVER_SLACK_IDS;
const END_MARKER = "MATCHA_NEWSLETTER_DIGEST_V1_END";

export type ThreadMsg = {
  ts: string; thread_ts?: string | null; user?: string | null; bot_id?: string | null; subtype?: string | null; text?: string | null; edited?: unknown;
};
export type DecisionKind = "approved" | "rejected" | "changes_requested";
export type Candidate = { messageTs: string; user: string; decision: DecisionKind; comment: string; messageAt: string };
export type Ignored = { messageTs: string; reason: string };

const FOOTER = /^[>\s]*\*?Sent using\*?\s+(?:<@[UW][A-Z0-9]+(?:\|[^>]*)?>|Claude)\s*$/i;

/** Strict grammar. Anything else ("looks good", "approve but tweak the headline", a thumbs-up) is NOT a decision. */
export function parseDecisionText(text: string): { decision: DecisionKind; comment: string } | null {
  const lines = text.replace(/\r/g, "").split("\n").filter((l) => !FOOTER.test(l));
  const first = (lines[0] ?? "").trim();
  const rest = lines.slice(1).join("\n").trim();
  let m: RegExpMatchArray | null;
  if (/^approve$/i.test(first)) return { decision: "approved", comment: rest };
  if ((m = first.match(/^reject(?:\s*:\s*(.*))?$/i))) return { decision: "rejected", comment: [m[1]?.trim(), rest].filter(Boolean).join("\n") };
  if ((m = first.match(/^changes\s+requested(?:\s*:\s*(.*))?$/i))) return { decision: "changes_requested", comment: [m[1]?.trim(), rest].filter(Boolean).join("\n") };
  return null;
}

export const tsToIso = (ts: string) => new Date(Number(ts.split(".")[0]) * 1000 + Math.floor(Number(`0.${ts.split(".")[1] ?? "0"}`) * 1000)).toISOString();

export function extractDecisions(thread: readonly ThreadMsg[], opts: { rootTs: string; approvers?: readonly string[]; digestPosters?: readonly string[] }): { candidates: Candidate[]; ignored: Ignored[] } {
  const approvers = opts.approvers ?? APPROVER_IDS;
  const posters = opts.digestPosters ?? ["U0ARV4NN000"];
  const ignored: Ignored[] = [];
  const candidates: Candidate[] = [];
  const sorted = [...thread].sort((a, b) => Number(a.ts) - Number(b.ts));
  const end = sorted.find((m) => m.ts !== opts.rootTs && posters.includes(m.user ?? "") && (m.text ?? "").split("\n")[0].trim().startsWith(END_MARKER));
  if (!end) return { candidates, ignored: sorted.filter((m) => m.ts !== opts.rootTs).map((m) => ({ messageTs: m.ts, reason: "digest_not_complete" })) };

  for (const m of sorted) {
    if (m.ts === opts.rootTs || Number(m.ts) <= Number(end.ts)) continue;                  // digest content itself is never a decision
    const why =
      m.thread_ts !== opts.rootTs ? "not_in_digest_thread"
      : m.bot_id ? "bot_message"
      : m.subtype ? `subtype:${m.subtype}`
      : m.edited ? "edited_message"                                                          // a decision is taken as first read; edits are never re-evaluated
      : !m.user || !approvers.includes(m.user) ? "unauthorised_user"
      : null;
    if (why) { ignored.push({ messageTs: m.ts, reason: why }); continue; }
    const parsed = parseDecisionText(m.text ?? "");
    if (!parsed) { ignored.push({ messageTs: m.ts, reason: "not_a_decision" }); continue; }
    candidates.push({ messageTs: m.ts, user: m.user as string, decision: parsed.decision, comment: parsed.comment, messageAt: tsToIso(m.ts) });
  }
  return { candidates, ignored };
}
