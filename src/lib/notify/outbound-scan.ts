/** Last line of defence before any text could leave the system (the database enforces the same rules with CHECK constraints). */
import { privacyScan } from "../ai/newsletter-ai.ts";
import { NOTIFY_MENTION_IDS, SOURCE_CHANNEL_ID } from "../slack/channels.ts";

export type OutboundProblem = "too_long" | "empty" | "broadcast" | "channel_reference" | "source_channel" | "unknown_mention" | "private_data";
export const MAX_BODY = 3500;

/** Returns the problems found (empty = fine). Identifiers we generate ourselves (digest ids, URLs) are excluded from the privacy scan. */
export function scanOutbound(body: string): OutboundProblem[] {
  const out: OutboundProblem[] = [];
  if (!body.trim()) out.push("empty");
  if (body.length > MAX_BODY) out.push("too_long");
  if (/<!/.test(body) || /@(channel|here|everyone)\b/i.test(body)) out.push("broadcast");
  if (/<#/.test(body)) out.push("channel_reference");
  if (body.includes(SOURCE_CHANNEL_ID)) out.push("source_channel");
  for (const m of body.matchAll(/<@([^>\s]*)>/g)) if (!NOTIFY_MENTION_IDS.includes(m[1])) { out.push("unknown_mention"); break; }
  const stripped = body.replace(/<@[A-Z0-9]+>/g, " ").replace(/\bMBD-\d{4}-\d{2}-\d{8}\b/g, " ").replace(/https?:\/\/\S+/g, " ");
  if (privacyScan(stripped).length) out.push("private_data");
  return out;
}
