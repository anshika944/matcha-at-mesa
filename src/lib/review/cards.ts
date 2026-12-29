/** Pure rendering of the review thread. What a card shows is decided only by the database state passed in. */
import { FIELD_LABEL, SECTION_LABEL } from "../notify/messages.ts";
import { NOTIFY_MENTION_IDS } from "../slack/channels.ts";
import { cardProblems, type Block, type Card } from "../slack/review-client.ts";

export type Decision = "approved" | "rejected" | "changes_requested";
export type ReviewStory = { id: string; section: string; headline: string; summary: string | null; status: string; version: string; missing: string[]; warnings: string[]; decided_by: string | null; comment: string | null;
  /** Who posted the messages behind the story. */ authors: string[];
  /** After "Needs changes": the text was rewritten, or automatic rewriting has given up. */ rewrite: "done" | "stopped" | null };
export type ReviewEdition = {
  id: string; title: string; slug: string; status: string; version: string; digest_id: string; approved_by: string | null; blockers: string[];
  stories: ReviewStory[]; cards: { kind: "root" | "story" | "edition"; target: string; ts: string; signature: string }[];
};
/** Travels inside a button or pop-up. `version` ties a click to the exact content that was on screen. */
export type Target = { kind: "story" | "edition"; target: string; version: string };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const who = (id: string | null) => (id && NOTIFY_MENTION_IDS.includes(id) ? `<@${id}>` : "an approver");
const section = (text: string): Block => ({ type: "section", text: { type: "mrkdwn", text } });
const note = (text: string): Block => ({ type: "context", elements: [{ type: "mrkdwn", text }] });
const plain = (text: string) => ({ type: "plain_text", text });
const link = (base: string | null, path: string, label: string) => (base ? `<${base}${path}|${label}>` : `${label}: use the admin dashboard`);
const consentLink = (e: ReviewEdition, base: string | null) => link(base, `/admin/editions/${e.slug}/consent`, "Consent page");

export function button(decision: Decision, t: Target, label: string, extra: Record<string, unknown> = {}) {
  return { type: "button", action_id: `review_${decision}`, text: plain(label), value: JSON.stringify(t), ...extra };
}
const confirmBox = (text: string, yes: string) => ({ confirm: { title: plain("Please confirm"), text: plain(text), confirm: plain(yes), deny: plain("Cancel") } });

export function rootCard(e: ReviewEdition): Card {
  const n = e.stories.length;
  const text = `${NOTIFY_MENTION_IDS.map((u) => `<@${u}>`).join(" ")} *${esc(e.title)}*: ${n ? `${n} possible ${n === 1 ? "story is" : "stories are"} ready to review. Open this thread and use the buttons.` : "no suitable stories were found in Slack this month."}`;
  return { text, blocks: [section(text)] };
}

const LABEL: Record<string, string> = { approved: ":white_check_mark: *Approved*", rejected: ":x: *Rejected*", changes_requested: ":pencil2: *Changes requested*" };
export const storySignature = (s: ReviewStory, e: ReviewEdition) => `${s.version}:${s.status}:${s.rewrite ?? ""}:${e.status === "approved" ? "closed" : "open"}:${e.stories.indexOf(s) + 1}/${e.stories.length}`;

export function storyCard(s: ReviewStory, e: ReviewEdition, base: string | null): Card {
  const t: Target = { kind: "story", target: s.id, version: s.version };
  const pos = e.stories.indexOf(s) + 1, personal = s.section === "students" || s.section === "mentors";
  const open = link(base, `/admin/editions/${e.slug}/stories/${s.id}`, "Edit or check the source");
  const names = s.warnings.filter((w) => w.startsWith("NAME_NOT_IN_SOURCE:")).map((w) => w.slice(19));
  const stale = s.warnings.find((w) => w.startsWith("RELATIVE_DATE:"))?.slice(14);
  const decided = LABEL[s.status];
  const build = (body: string): Card => {
    const text = `*Story ${pos} of ${e.stories.length} · ${SECTION_LABEL[s.section] ?? "Story"}*\n${body}`;
    const blocks: Block[] = [section(text)];
    if (s.authors.length) blocks.push(note(`Posted by ${esc(s.authors.slice(0, 5).join(", "))}`));
    if (s.missing.length && s.status !== "approved") blocks.push(note(`:warning: Still missing: ${s.missing.map((m) => FIELD_LABEL[m] ?? "other detail").join(", ")}`));
    if (names.length && s.status !== "approved") blocks.push(note(`:warning: Not found in the original message, please check: ${esc(names.slice(0, 5).join(", "))}`));
    if (stale && s.status !== "approved") blocks.push(note(`:warning: "${esc(stale)}" will be out of date when this is read. Please write the real date.`));
    if (decided) blocks.push(note(`${decided} by ${who(s.decided_by)}${s.comment ? `: ${esc(s.comment.slice(0, 300))}` : ""}`));
    if (!decided && s.rewrite === "done") blocks.push(note(`:arrows_counterclockwise: Rewritten after this request: ${esc((s.comment ?? "").slice(0, 300))}`));
    if (s.rewrite === "stopped") blocks.push(note(":warning: This could not be rewritten automatically. Please edit it in the dashboard."));
    if (personal && s.status !== "rejected" && e.status !== "approved") blocks.push(note(`Consent from the person featured is recorded in the dashboard: ${consentLink(e, base)}`));
    blocks.push(note(open));
    if (e.status !== "approved") {
      const all = [
        button("approved", t, "Approve", { style: "primary", ...confirmBox(personal
          ? "You confirm that you checked this against the original message. This does not record consent: that is done in the dashboard."
          : "You confirm that you checked this against the original message.", "Yes, approve") }),
        button("changes_requested", t, "Needs changes"),
        button("rejected", t, "Reject", { style: "danger" }),
      ];
      blocks.push({ type: "actions", elements: all.filter((b) => b.action_id !== `review_${s.status}`) });
    }
    return { text, blocks };
  };
  const full = build(`*${esc(s.headline)}*${s.summary ? `\n${esc(s.summary)}` : ""}`);
  if (!cardProblems(full).length) return full;
  // Something in the text may not be posted (for example a phone number). Show no text and no approval: it must be read in the dashboard.
  const text = `*Story ${pos} of ${e.stories.length}* contains text that cannot be shown in Slack.`;
  return { text, blocks: [section(text), note(open)] };
}

export const editionSignature = (e: ReviewEdition) => `${e.version}:${e.status}:${e.blockers.join("|")}`;
export function editionCard(e: ReviewEdition, base: string | null): Card {
  const done = e.stories.filter((s) => s.status === "approved" || s.status === "rejected").length;
  const preview = link(base, `/admin/preview/${e.slug}`, "Preview the edition");
  if (e.status === "approved") {
    const text = `:tada: *${esc(e.title)}* was approved by ${who(e.approved_by)}. It is not public yet: publish it from the dashboard.`;
    return { text, blocks: [section(text), note(link(base, `/admin/editions/${e.slug}`, "Open the dashboard"))] };
  }
  const ready = e.blockers.length === 0;
  const text = `*${esc(e.title)}*: ${done} of ${e.stories.length} stories decided.${ready ? " Everything is ready for final approval." : `\nBefore final approval:\n${e.blockers.map((b) => `• ${esc(b)}`).join("\n")}`}`;
  const blocks: Block[] = [section(text), note(e.blockers.some((b) => /consent|clearance/i.test(b)) ? `${preview} · ${consentLink(e, base)}` : preview)];
  if (ready) blocks.push({ type: "actions", elements: [button("approved", { kind: "edition", target: e.id, version: e.version }, "Approve edition", { style: "primary", ...confirmBox("This approves the whole edition exactly as it is now. Any later edit needs a new approval.", "Yes, approve") })] });
  return { text, blocks };
}

export function reasonModal(t: Target, decision: Decision) {
  return {
    type: "modal", callback_id: `review_${decision}`, private_metadata: JSON.stringify(t),
    title: plain(decision === "rejected" ? "Reject story" : "Needs changes"), submit: plain("Send"), close: plain("Cancel"),
    blocks: [{ type: "input", block_id: "reason", label: plain(decision === "rejected" ? "Why should it be left out?" : "What should change?"),
      ...(decision === "changes_requested" ? { hint: plain("The story is rewritten from your note. Include any missing facts, such as a name or a date.") } : {}), element: { type: "plain_text_input", action_id: "text", multiline: true, min_length: 3, max_length: 500 } }],
  };
}
