/**
 * Turns one verified button click into an approval and, when publishing is switched on, a publication. All judgement is in the database
 * (apply_slack_button, publish_slack_approved). This code only passes the click through and words the outcome. It holds no Slack credential.
 */
import { APPROVER_SLACK_IDS } from "../constants.ts";
import type { ApprovalClick } from "./parse.ts";

type Rpc = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message?: string } | null }> };
export type ApprovalOutcome = {
  result: "approved" | "published" | "refused" | "duplicate" | "error";
  reason?: string; slug?: string; approvalId?: string; replayed?: boolean; text: string;
};

const REFUSAL_TEXT: Record<string, string> = {
  not_an_approver: "Only Anshika or Nidhi can approve the newsletter.",
  no_admin_account: "Your Slack account is not linked to an admin account, so the approval was not recorded.",
  approvals_disabled: "Approvals are switched off, so nothing was recorded.",
  stale_version: "This approval request is for an older draft. A newer draft exists, so nothing was approved. Use the latest approval request.",
  blocked: "The edition still has open items (consent, photo clearance, sources, questions or stories). Nothing was approved.",
  already_approved: "This edition already has a valid approval. Nothing changed.",
  message_already_used: "This approval request was already used. Nothing changed.",
  unknown_message: "This message is not a current approval request. Nothing was approved.",
  version_mismatch: "This approval request does not match its draft version. Nothing was approved.",
  edition_mismatch: "This approval request does not match its edition. Nothing was approved.",
  edition_not_in_review: "The edition is not waiting for approval. Nothing changed.",
  wrong_channel: "Approvals are accepted only in the newsletter channel.",
  protected_edition: "This edition is protected and cannot be approved here.",
};

export async function handleApprovalClick(o: { sb: Rpc; click: ApprovalClick; publishingEnabled: boolean; approvers?: readonly string[] }): Promise<ApprovalOutcome> {
  const c = o.click;
  // Defence in depth: the database checks the same allow-list again.
  if (!(o.approvers ?? APPROVER_SLACK_IDS).includes(c.userId)) {
    // Still recorded, so an unauthorised click leaves a trace. The database refuses it too.
    await o.sb.rpc("apply_slack_button", { p: { trigger_id: c.triggerId, user: c.userId, channel: c.channelId, message_ts: c.messageTs, outbox_id: c.outboxId } });
    return { result: "refused", reason: "not_an_approver", text: REFUSAL_TEXT.not_an_approver };
  }
  const r = await o.sb.rpc("apply_slack_button", { p: { trigger_id: c.triggerId, user: c.userId, channel: c.channelId, message_ts: c.messageTs, outbox_id: c.outboxId } });
  if (r.error || !r.data || typeof r.data !== "object") return { result: "error", text: "The approval could not be recorded. Nothing was approved. Try again or use the dashboard." };
  const d = r.data as { result: string; reason?: string | null; approval_id?: string; slug?: string; replayed?: boolean };
  if (d.result === "refused" || d.result === "duplicate") {
    const reason = d.reason ?? "unknown";
    return { result: d.result, reason, replayed: d.replayed, text: REFUSAL_TEXT[reason] ?? "Nothing was approved." };
  }
  if (d.result !== "approved" || !d.approval_id) return { result: "error", text: "The approval could not be recorded. Nothing was approved." };
  const base = { approvalId: d.approval_id, slug: d.slug, replayed: d.replayed };
  if (!o.publishingEnabled) return { result: "approved", ...base, text: "Approval recorded. Publishing is switched off, so the edition was not published." };
  const p = await o.sb.rpc("publish_slack_approved", { p_approval: d.approval_id });
  const pd = p.data as { result?: string; slug?: string } | null;
  if (p.error || !pd) return { result: "approved", ...base, text: "Approval recorded, but publishing was refused. The edition is approved and not published." };
  if (pd.result === "published" || pd.result === "already_published") return { result: "published", ...base, slug: pd.slug ?? d.slug, text: "Approved and published." };
  return { result: "approved", ...base, text: "Approval recorded. Publishing is switched off in the database, so the edition was not published." };
}
