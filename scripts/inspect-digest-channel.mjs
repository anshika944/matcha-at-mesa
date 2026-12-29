// READ-ONLY inspection of #newsletter-pg (C0CN3CL9Y1Z) to verify which author fields Slack really returns.
// Uses only auth.test, conversations.info, conversations.history and conversations.replies.
// Prints field NAMES, IDs and flags. Never prints message text or the token. Posts nothing.
import "./_env.mjs";
import { createSlackReader } from "../src/lib/slack/client.ts";

const reader = createSlackReader({ token: process.env.SLACK_READER_TOKEN ?? "" });
const FIELDS = ["user", "bot_id", "app_id", "subtype", "bot_profile", "team", "client_msg_id", "blocks", "edited", "thread_ts", "reply_count", "files", "attachments", "type"];

const auth = await reader.authTest();
console.log("auth.test:", { user_id: auth.user_id, bot_id: auth.bot_id, team_id: auth.team_id });
try { console.log("channel:", await reader.channelInfo()); } catch (e) { console.log("conversations.info:", e.code ?? e.message); }

const hist = await reader.history();
console.log(`history: ${hist.items.length} messages, complete=${hist.complete}, pages=${hist.pages}`);
const describe = (m) => ({
  ts: m.ts,
  present: Object.fromEntries(FIELDS.filter((f) => m[f] !== undefined).map((f) => [f, typeof m[f] === "object" ? (Array.isArray(m[f]) ? `array(${m[f].length})` : "object") : m[f]])),
  firstLine: (m.text ?? "").split("\n")[0].slice(0, 40).replace(/[^\x20-\x7e]/g, "?"),
  textLen: (m.text ?? "").length,
  hasFooter: /Sent using/i.test(m.text ?? ""),
});
for (const m of hist.items.slice(0, 15)) console.log(JSON.stringify(describe(m)));

const roots = hist.items.filter((m) => (m.text ?? "").split("\n")[0].trim() === "MATCHA_NEWSLETTER_DIGEST_V1");
console.log(`digest roots found: ${roots.length}`);
for (const r of roots.slice(0, 3)) {
  const t = await reader.replies(r.ts);
  console.log(`thread ${r.ts}: ${t.items.length} messages complete=${t.complete}`);
  for (const m of t.items.slice(0, 5)) console.log(JSON.stringify(describe(m)));
}
