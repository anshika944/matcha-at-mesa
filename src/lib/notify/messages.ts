/**
 * Pure builders for the messages the system may (later) post into a digest thread in #newsletter-pg.
 * Nothing here talks to Slack. Messages contain ONLY text this file controls: item references, section names and the NAMES
 * of missing fields. No headline, no person's name, no source text, no admin-typed text ever enters a message.
 */
import { NOTIFY_MENTION_IDS } from "../slack/channels.ts";
import { scanOutbound } from "./outbound-scan.ts";
import { ANSWERABLE_FIELDS } from "../clarify/reply.ts";

export const SECTION_LABEL: Record<string, string> = { news: "Mesa in the News", inside: "Inside Mesa", students: "Student Spotlight", mentors: "Mentor Spotlight" };
const SECTION_ORDER = ["news", "inside", "students", "mentors"];
export const FIELD_LABEL: Record<string, string> = {
  publisher: "publisher", link: "link to the article", publication_date: "publication date", date_or_timeframe: "date or timeframe",
  student_consent: "student consent", photo_clearance: "photo clearance", mentor_consent: "mentor consent", role_and_company: "role and company",
};
const label = (f: string) => FIELD_LABEL[f] ?? "other detail";

export type RequestLine = { ref: string; section_key: string; fields: string[] };

/** Digests for sample editions (year >= 2090) are clearly labelled and never mention a real person. */
export const isSampleDigest = (digestId: string) => Number(/^MBD-(\d{4})-/.exec(digestId)?.[1] ?? 0) >= 2090;

export function buildMissingInfoMessage(a: { digestId: string; requests: readonly RequestLine[]; dashboardUrl?: string | null;
  /** Only when reply handling is switched on: tell people how to answer in the thread. Default off, so the text stays "replies are not read yet". */
  repliesEnabled?: boolean }): { body: string; dedupeKey: string } {
  const sample = isSampleDigest(a.digestId);
  const reqs = [...a.requests].sort((x, y) => x.ref.localeCompare(y.ref));
  if (!reqs.length) throw new Error("no requests to announce");
  const lines: string[] = [];
  for (const sec of SECTION_ORDER) {
    const rows = reqs.filter((r) => r.section_key === sec);
    if (!rows.length) continue;
    lines.push(`*${SECTION_LABEL[sec]}*`);
    for (const r of rows) lines.push(`• ${r.ref}: ${[...new Set(a.repliesEnabled ? r.fields.map((f) => ((ANSWERABLE_FIELDS as readonly string[]).includes(f) ? f : `${label(f)} (dashboard only)`)) : r.fields.map(label))].join(", ")}`);
  }
  const head = sample
    ? `[SAMPLE - test data, please ignore] Newsletter digest ${a.digestId}: details missing for ${reqs.length} item(s).`
    : `${NOTIFY_MENTION_IDS.map((u) => `<@${u}>`).join(" ")} Newsletter digest ${a.digestId}: details are missing for ${reqs.length} item(s).`;
  const tail = [
    a.dashboardUrl ? `Add the details in the dashboard: ${a.dashboardUrl}` : "Add the details in the admin dashboard.",
    a.repliesEnabled
      ? "To answer here, reply with one line per item, in the form: answer ITEM FIELD: value   (for example: answer 2027-01-003 publisher: The Example Times). Consent and photo clearance can only be confirmed in the dashboard. Approval replies (approve / reject: reason) work as before."
      : "Replies in this thread are not read automatically yet. Approval replies (approve / reject: reason) still work as before.",
  ];
  const body = [head, ...lines, ...tail].join("\n");
  const problems = scanOutbound(body);
  if (problems.length) throw new Error(`outbound message rejected: ${problems.join(",")}`);
  // Same digest + same set of (item, fields) = same key, so a re-run never queues a second message.
  const sig = reqs.map((r) => `${r.ref}=${[...new Set(r.fields)].sort().join("+")}`).join(";");
  return { body, dedupeKey: `missing_info:${a.digestId}:${fnv(sig)}` };
}

function fnv(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0");
}
