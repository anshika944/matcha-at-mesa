/** The app's Home tab in Slack: approvers choose the channels there and see what is still missing. The database makes every ruling. */
import { z } from "zod";
import { APPROVER_IDS } from "../slack/approvals/decisions.ts";
import type { Channels } from "../slack/channels.ts";
import type { Block, ReviewSlack } from "../slack/review-client.ts";
import { syncReview, type ReviewStore } from "./review.ts";

export type ChannelState = Channels & { live: boolean; collect_day: number };
export interface ChannelStore {
  channels(): Promise<ChannelState>;
  saveChannels(p: Channels & { user: string }): Promise<{ result: "saved" | "refused"; reason?: string; moved?: boolean }>;
}
type Deps = {
  store: ChannelStore & ReviewStore; baseUrl: string | null; sleep?: (ms: number) => Promise<void>;
  /** A sender locked to one approval channel. */ slackFor: (channel: string) => ReviewSlack;
  /** Null when the bot can read the channel, else Slack's error code. */ access: (channel: string) => Promise<string | null>;
};

const section = (text: string): Block => ({ type: "section", text: { type: "mrkdwn", text } });
const plain = (text: string) => ({ type: "plain_text", text });
const filter = { include: ["public", "private"], exclude_external_shared_channels: true, exclude_bot_users: true };
const home = (blocks: Block[]) => ({ type: "home", blocks });

const REFUSED: Record<string, string> = {
  unauthorised_user: "Only the newsletter approvers can change this.", no_source: "Choose at least one channel to collect from.", too_many: "Choose at most 10 channels.",
  same_channel: "The approval channel cannot also be a channel stories are collected from.", bad_channel: "One of these is not a channel. Direct messages cannot be used.",
};

export function setupView(s: ChannelState, access: ReadonlyMap<string, string | null>, message?: string) {
  const line = (id: string) => { const e = access.get(id);
    return !e ? `:white_check_mark: <#${id}>` : e === "not_in_channel" || e === "channel_not_found" ? `:x: <#${id}>: the bot is not in this channel yet. Open it and type \`/invite @Matcha at Mesa\`` : `:x: <#${id}>: Slack answered "${e}"`; };
  return home([
    { type: "header", text: plain("Newsletter setup") },
    ...(message ? [section(message)] : []),
    section(s.live ? `:large_green_circle: *On.* Stories are collected from day ${s.collect_day} of each month.` : ":white_circle: *Off.* Nothing is collected or posted. The project owner turns it on after the last setup check."),
    { type: "divider" },
    { type: "input", block_id: "sources", label: plain("Collect stories from"), hint: plain("The app only reads these channels. It never posts in them."),
      element: { type: "multi_conversations_select", action_id: "pick", initial_conversations: s.sources, max_selected_items: 10, filter } },
    { type: "input", block_id: "review", label: plain("Ask for approval in"), hint: plain("Everyone in this channel can read the drafts, so a private channel is best."),
      element: { type: "conversations_select", action_id: "pick", initial_conversation: s.review, filter } },
    { type: "actions", elements: [{ type: "button", action_id: "setup_save", style: "primary", text: plain("Save") }, { type: "button", action_id: "setup_check", text: plain("Check again") }] },
    { type: "divider" },
    section(`*Can the bot reach them?*\n${[...s.sources, s.review].map(line).join("\n")}`),
  ]);
}

export async function showHome(o: Deps, user: string, message?: string): Promise<void> {
  // Publishing a Home tab is addressed to a person, not to a channel.
  const publish = async (view: Record<string, unknown>) => o.slackFor("").publishHome(user, view);
  if (!APPROVER_IDS.includes(user)) return publish(home([section(`*Matcha at Mesa* prepares the monthly newsletter. ${REFUSED.unauthorised_user}`)]));
  let state: ChannelState;
  try { state = await o.store.channels(); }
  catch (e) { await publish(home([section(":warning: The settings could not be read. If this stays, run `npm run setup`: the database may need its update.")])); throw e; }
  const ids = [...state.sources, state.review];
  const access = new Map(await Promise.all(ids.map(async (id) => [id, await o.access(id)] as const)));
  await publish(setupView(state, access, message));
}

const picks = z.object({
  sources: z.object({ pick: z.object({ selected_conversations: z.array(z.string()).nullish() }) }).optional(),
  review: z.object({ pick: z.object({ selected_conversation: z.string().nullish() }) }).optional(),
});
const homeClick = z.object({ type: z.literal("block_actions"), user: z.object({ id: z.string().regex(/^[UW][A-Z0-9]{2,20}$/) }),
  view: z.object({ type: z.literal("home"), state: z.object({ values: picks }) }), actions: z.array(z.object({ action_id: z.enum(["setup_save", "setup_check"]) })).length(1) });

/** A click on the Home tab (VERIFIED payload). Null when the payload is something else. */
export function handleSetup(payload: unknown, o: Deps): { work: () => Promise<void> } | null {
  const c = homeClick.safeParse(payload);
  if (!c.success) return null;
  const user = c.data.user.id, v = c.data.view.state.values;
  return { work: async () => {
    if (c.data.actions[0].action_id === "setup_check" || !APPROVER_IDS.includes(user)) return showHome(o, user);
    const now = await o.store.channels();
    // Slack may leave out a field nobody touched: that means "unchanged". An emptied list is sent as [] and refused by the database.
    const review = v.review?.pick.selected_conversation ?? now.review;
    const r = await o.store.saveChannels({ user, sources: v.sources?.pick.selected_conversations ?? now.sources, review });
    await showHome(o, user, r.result === "saved" ? ":white_check_mark: *Saved.*" : `:warning: *Not saved.* ${REFUSED[r.reason ?? ""] ?? "Please try again."}`);
    if (r.moved) await syncReview({ store: o.store, slack: o.slackFor(review), baseUrl: o.baseUrl, sleep: o.sleep });   // an open review moves along
  } };
}
