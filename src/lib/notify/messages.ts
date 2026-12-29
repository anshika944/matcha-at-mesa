/**
 * Pure builders for the messages the system may (later) post into a digest thread in #newsletter-pg.
 * Nothing here talks to Slack. Messages contain ONLY text this file controls: item references, section names and the NAMES
 * of missing fields. No headline, no person's name, no source text, no admin-typed text ever enters a message.
 */
import { NOTIFY_MENTION_IDS } from "../slack/channels.ts";
import { scanOutbound } from "./outbound-scan.ts";
import { buttonValue } from "../slack/interactions/parse.ts";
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

// ───────────────────────────── draft workflow messages (all text is controlled here) ─────────────────────────────
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const editionLabel = (editionKey: string) => {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(editionKey);
  return m ? `${MONTH_NAMES[Number(m[2]) - 1]} ${m[1]}` : "this edition";
};
export type WorkflowFacts = {
  digest_id: string; edition_key: string; content_version: number; slug: string;
  sections: { section_key: string; stories: number; open_requests: number }[];
  blockers?: number;
};
const mentionHead = (digestId: string) => (isSampleDigest(digestId) ? "[SAMPLE - test data, please ignore]" : NOTIFY_MENTION_IDS.map((u) => `<@${u}>`).join(" "));
const dashLink = (base: string | null | undefined, slug: string) => (base ? `${base.replace(/\/+$/, "")}/admin/editions/${slug}` : null);
function finish(lines: string[], dedupeKey: string): { body: string; dedupeKey: string } {
  const body = lines.join("\n");
  const problems = scanOutbound(body);
  if (problems.length) throw new Error(`outbound message rejected: ${problems.join(",")}`);
  return { body, dedupeKey };
}
const sectionLines = (f: WorkflowFacts) => {
  const by = new Map(f.sections.map((s) => [s.section_key, s]));
  return SECTION_ORDER.map((k) => {
    const s = by.get(k);
    const status = !s || s.stories === 0 ? "no stories yet" : `${s.stories} ${s.stories === 1 ? "story" : "stories"}${s.open_requests ? `, ${s.open_requests} item(s) need information` : ", complete"}`;
    return `• ${SECTION_LABEL[k]}: ${status}`;
  });
};
const REVIEW_HINT = "Review each story and its sources in the dashboard. Consent, photo clearance and final approval are recorded in the dashboard only. A reply in this thread that says approved does not approve anything.";

/** Step 4: the first message of an app-collected digest. It becomes the thread for every later message and reply. */
export function buildDraftSharedMessage(f: WorkflowFacts, dashboardBase?: string | null) {
  const missing = f.sections.reduce((n, s) => n + s.open_requests, 0);
  const url = dashLink(dashboardBase, f.slug);
  return finish([
    `${mentionHead(f.digest_id)} Newsletter draft for ${editionLabel(f.edition_key)} is ready for review (digest ${f.digest_id}, draft version ${f.content_version}).`,
    ...sectionLines(f),
    missing ? `Missing information: ${missing} item(s). Questions follow in this thread.` : "Missing information: none found.",
    url ? `Full draft: ${url}` : "The full draft is in the admin dashboard.",
    REVIEW_HINT,
  ], `draft_shared:${f.digest_id}`);
}
/** Step 6: sent after a revision is accepted. One per draft version. */
export function buildDraftRevisedMessage(f: WorkflowFacts, dashboardBase?: string | null) {
  const url = dashLink(dashboardBase, f.slug);
  return finish([
    `${mentionHead(f.digest_id)} The draft for ${editionLabel(f.edition_key)} was revised (draft version ${f.content_version}). Earlier versions are kept.`,
    ...sectionLines(f),
    url ? `Revised draft: ${url}` : "The revised draft is in the admin dashboard.",
    "Any earlier approval of an older version no longer counts.",
  ], `draft_revised:${f.digest_id}:v${f.content_version}`);
}
/** Step 7: asks for final approval of one exact draft version. The Approve button is attached by the notifier (buildApprovalBlocks). */
export function buildApprovalRequestMessage(f: WorkflowFacts, dashboardBase?: string | null) {
  const url = dashLink(dashboardBase, f.slug);
  return finish([
    `${mentionHead(f.digest_id)} Final approval is requested for ${editionLabel(f.edition_key)}, draft version ${f.content_version}.`,
    ...sectionLines(f),
    f.blockers ? `Open items: ${f.blockers}. The Approve button is refused until they are cleared.` : "No open items: consent, photo clearance, sources and questions are all clear.",
    url ? `Full draft: ${url}` : "The full draft is in the admin dashboard.",
    "Only Anshika or Nidhi can approve, with the Approve button on this message. It applies to draft version " + f.content_version + " only, and a newer draft needs a new request. Approving publishes the edition to the website right away when publishing is switched on. A reply that says approved, or a reaction, does nothing.",
  ], `approval_request:${f.digest_id}:v${f.content_version}`);
}
/** The one interactive element the app posts. The value carries only the outbox id: the database derives edition and version from that message. */
export function buildApprovalBlocks(outboxId: string, body: string) {
  return [
    { type: "section", text: { type: "mrkdwn", text: body.slice(0, 2900) } },
    { type: "actions", elements: [{
      type: "button", action_id: "approve_edition", style: "primary", value: buttonValue(outboxId), text: { type: "plain_text", text: "Approve this version" },
      confirm: { title: { type: "plain_text", text: "Approve this version?" }, text: { type: "mrkdwn", text: "This approves exactly the draft version in this message and publishes it if publishing is switched on." }, confirm: { type: "plain_text", text: "Approve" }, deny: { type: "plain_text", text: "Cancel" } },
    }] },
  ];
}
/** Step 8: sent once after the edition is published. */
export function buildPublicationMessage(f: WorkflowFacts, siteBase?: string | null) {
  const url = siteBase ? `${siteBase.replace(/\/+$/, "")}/newsletter/${f.slug}` : null;
  return finish([
    `${mentionHead(f.digest_id)} ${editionLabel(f.edition_key)} has been published (draft version ${f.content_version}).`,
    url ? `Published edition: ${url}` : "The published edition is on the website.",
  ], `publication_confirmation:${f.digest_id}`);
}
