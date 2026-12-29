import { NEWSLETTER_CHANNEL_ID } from "../constants.ts";

export const APPROVE_ACTION_ID = "approve_edition";
export const BUTTON_VALUE_RE = /^v1:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
export const buttonValue = (outboxId: string) => `v1:${outboxId}`;

type Payload = { type?: string; api_app_id?: string; trigger_id?: unknown; user?: { id?: unknown }; channel?: { id?: unknown }; container?: { message_ts?: unknown; channel_id?: unknown }; message?: { ts?: unknown }; response_url?: unknown; actions?: { type?: string; action_id?: string; value?: unknown }[] };
export type ApprovalClick = { triggerId: string; userId: string; channelId: string; messageTs: string; outboxId: string; responseUrl: string | null };
export type ParseResult = { ok: true; click: ApprovalClick } | { ok: false; code: "no_payload" | "bad_json" | "not_a_button" | "unknown_action" | "bad_value" | "wrong_channel" | "bad_fields" };

/** Reads the form body Slack sends (`payload=<json>`). Only a block_actions click on our approve button is understood; everything else is refused. */
export function parseInteraction(rawBody: string, o: { expectedApiAppId?: string | null } = {}): ParseResult {
  const raw = new URLSearchParams(rawBody).get("payload");
  if (!raw) return { ok: false, code: "no_payload" };
  let p: Payload;
  try { p = JSON.parse(raw); } catch { return { ok: false, code: "bad_json" }; }
  if (!p || p.type !== "block_actions" || !Array.isArray(p.actions) || p.actions.length !== 1) return { ok: false, code: "not_a_button" };
  const a = p.actions[0];
  if (a?.type !== "button" || a.action_id !== APPROVE_ACTION_ID) return { ok: false, code: "unknown_action" };
  const m = BUTTON_VALUE_RE.exec(String(a.value ?? ""));
  if (!m) return { ok: false, code: "bad_value" };
  if (o.expectedApiAppId && p.api_app_id !== o.expectedApiAppId) return { ok: false, code: "bad_fields" };
  const channelId = p.channel?.id ?? p.container?.channel_id;
  if (channelId !== NEWSLETTER_CHANNEL_ID) return { ok: false, code: "wrong_channel" };
  const messageTs = p.container?.message_ts ?? p.message?.ts;
  const userId = p.user?.id, triggerId = p.trigger_id;
  if (typeof userId !== "string" || !/^[UW][A-Z0-9]{6,20}$/.test(userId)) return { ok: false, code: "bad_fields" };
  if (typeof triggerId !== "string" || triggerId.length < 1 || triggerId.length > 200) return { ok: false, code: "bad_fields" };
  if (typeof messageTs !== "string" || !/^\d{10}\.\d{6}$/.test(messageTs)) return { ok: false, code: "bad_fields" };
  const ru = typeof p.response_url === "string" ? p.response_url : null;
  return { ok: true, click: { triggerId, userId, channelId, messageTs, outboxId: m[1], responseUrl: ru } };
}

/** Slack's reply URL: https on hooks.slack.com only. Anything else is never called. */
export const safeResponseUrl = (u: string | null): string | null => {
  if (!u) return null;
  try { const x = new URL(u); return x.protocol === "https:" && x.hostname === "hooks.slack.com" && !x.username && !x.password && x.pathname.startsWith("/actions/") ? x.toString() : null; } catch { return null; }
};
