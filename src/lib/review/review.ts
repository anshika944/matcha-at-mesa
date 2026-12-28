/** The review thread: keeps the Slack cards equal to the database, and turns button clicks into decisions. The database makes every ruling. */
import { z } from "zod";
import { APPROVER_IDS } from "../slack/approvals/decisions.ts";
import { DIGEST_CHANNEL_ID } from "../slack/channels.ts";
import type { Card, ReviewSlack } from "../slack/review-client.ts";
import { editionCard, editionSignature, reasonModal, rootCard, storyCard, storySignature, type Decision, type ReviewEdition } from "./cards.ts";

export type Click = { channel: string; user: string; click_id: string; kind: "story" | "edition"; target: string; version: string; decision: Decision; comment?: string };
export interface ReviewStore {
  /** Null while the database switch notifications_enabled is off. */
  reviewState(): Promise<ReviewEdition[] | null>;
  recordCard(c: { kind: "root" | "story" | "edition"; target: string; channel: string; ts: string; signature: string }): Promise<void>;
  applyClick(c: Click): Promise<{ result: "applied" | "ignored"; reason?: string }>;
}
export type ReviewReport = { switchedOff: boolean; posted: number; updated: number };

/** Posts missing cards and redraws outdated ones. Safe to run at any time, as often as you like. */
export async function syncReview(o: { store: ReviewStore; slack: ReviewSlack; baseUrl: string | null; sleep?: (ms: number) => Promise<void> }): Promise<ReviewReport> {
  const rep: ReviewReport = { switchedOff: false, posted: 0, updated: 0 };
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const base = o.baseUrl?.replace(/\/+$/, "") || null;
  const state = await o.store.reviewState();
  if (!state) return { ...rep, switchedOff: true };
  for (const e of state) {
    const put = async (kind: "root" | "story" | "edition", target: string, signature: string, card: Card, thread?: string) => {
      const old = e.cards.find((c) => c.kind === kind && c.target === target);
      if (old?.signature === signature) return old.ts;
      if (rep.posted) await sleep(1100);                                            // Slack allows about one message per second per channel
      const ts = old ? old.ts : await o.slack.post(card, thread);
      if (old) { await o.slack.update(card, old.ts); rep.updated++; } else rep.posted++;
      await o.store.recordCard({ kind, target, channel: DIGEST_CHANNEL_ID, ts, signature });
      return ts;
    };
    const root = await put("root", e.id, String(e.stories.length), rootCard(e));
    for (const s of e.stories) await put("story", s.id, storySignature(s, e), storyCard(s, e, base), root);
    if (e.stories.length) await put("edition", e.id, editionSignature(e), editionCard(e, base), root);
  }
  return rep;
}

const NOTICE: Record<string, string> = {
  stale: "This story or edition changed after the button was shown, so nothing was recorded. Please check the updated message and decide again.",
  unauthorised_user: "Only the newsletter approvers can use these buttons.",
  edition_closed: "This edition is already approved or published. Edit the story in the dashboard to reopen it.",
  blocked: "The edition cannot be approved yet. The last message in this thread lists what is left.",
  already_decided: "That decision is already recorded.",
};
const FAILED = "Something went wrong and your decision may not have been recorded. Please check the message and try again.";

const targetSchema = z.object({ kind: z.enum(["story", "edition"]), target: z.uuid(), version: z.string().min(1).max(100) });
const decisionSchema = z.string().regex(/^review_(approved|rejected|changes_requested)$/).transform((s) => s.slice(7) as Decision);
const json = z.string().transform((s, ctx) => { try { return JSON.parse(s) as unknown; } catch { ctx.addIssue({ code: "custom", message: "not json" }); return z.NEVER; } });
const target = json.pipe(targetSchema);
const user = z.object({ id: z.string().regex(/^[UW][A-Z0-9]{2,20}$/) });
const clickSchema = z.object({ type: z.literal("block_actions"), trigger_id: z.string(), user, channel: z.object({ id: z.string() }), message: z.object({ thread_ts: z.string().optional() }).optional(),
  actions: z.array(z.object({ action_id: decisionSchema, value: target, action_ts: z.string().min(1) })).length(1) });
const submitSchema = z.object({ type: z.literal("view_submission"), user, view: z.object({ id: z.string().min(1), callback_id: decisionSchema, private_metadata: target,
  state: z.object({ values: z.object({ reason: z.object({ text: z.object({ value: z.string() }) }) }) }) }) });

/**
 * Handles one VERIFIED Slack payload. The pop-up is opened straight away (Slack allows three seconds); everything else is returned
 * as `work`, to run after Slack has been answered.
 */
export async function handleInteraction(payload: unknown, o: { store: ReviewStore; slack: ReviewSlack; baseUrl: string | null; sleep?: (ms: number) => Promise<void> }): Promise<{ work?: () => Promise<void> }> {
  const c = clickSchema.safeParse(payload), s = submitSchema.safeParse(payload);
  if (!c.success && !s.success) return {};                                           // not one of our buttons: acknowledge and ignore
  const from = c.success ? c.data.user.id : s.data!.user.id;
  const thread = c.success ? c.data.message?.thread_ts : undefined;
  if (c.success && c.data.channel.id !== DIGEST_CHANNEL_ID) return {};
  if (!APPROVER_IDS.includes(from)) return { work: () => o.slack.tell(from, NOTICE.unauthorised_user, thread) };

  let click: Click;
  if (c.success) {
    const a = c.data.actions[0];
    if (a.action_id !== "approved") { await o.slack.openModal(c.data.trigger_id, reasonModal(a.value, a.action_id)); return {}; }
    click = { channel: DIGEST_CHANNEL_ID, user: from, click_id: a.action_ts, decision: "approved", ...a.value };
  } else {
    const v = s.data!.view;
    click = { channel: DIGEST_CHANNEL_ID, user: from, click_id: v.id, decision: v.callback_id, comment: v.state.values.reason.text.value, ...v.private_metadata };
  }
  return { work: async () => {
    try {
      const r = await o.store.applyClick(click);
      if (r.result === "ignored" && r.reason !== "already_recorded") await o.slack.tell(from, NOTICE[r.reason ?? ""] ?? FAILED, thread);
    } catch (e) {
      await o.slack.tell(from, FAILED, thread).catch(() => {});
      throw e;
    }
    await syncReview(o);
  } };
}
