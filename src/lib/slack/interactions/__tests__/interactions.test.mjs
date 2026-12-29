// Slack interactive approval: signature verification, payload parsing, route ordering, the posted button, and the handler's wording.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHmac } from "node:crypto";
import { verifySlackSignature, MAX_SKEW_SECONDS } from "../verify.ts";
import { parseInteraction, safeResponseUrl, buttonValue } from "../parse.ts";
import { handleApprovalClick } from "../approve.ts";
import { buildApprovalBlocks, buildApprovalRequestMessage } from "../../../notify/messages.ts";
import { createSlackPoster } from "../../poster.ts";
import { runNotifier } from "../../../notify/notifier.ts";
import { fakeSlackPost } from "../../../notify/__tests__/fake-slack.mjs";

const SECRET = "test-signing-secret-0123456789";
const NOW = 1_900_000_000;
const sign = (body, ts = NOW, secret = SECRET) => "v0=" + createHmac("sha256", secret).update(`v0:${ts}:${body}`).digest("hex");
const OUTBOX = "11111111-2222-4333-8444-555555555555";
const payload = (over = {}) => ({
  type: "block_actions", api_app_id: "A0TEST", trigger_id: "13345224609.738474920.8088930838d88f008e0", user: { id: "U0C3CJ4NT52" },
  channel: { id: "C0CN3CL9Y1Z" }, container: { type: "message", message_ts: "1900000000.000100", channel_id: "C0CN3CL9Y1Z" },
  response_url: "https://hooks.slack.com/actions/T0/B0/xyz", actions: [{ type: "button", action_id: "approve_edition", value: buttonValue(OUTBOX) }], ...over,
});
const form = (p) => "payload=" + encodeURIComponent(JSON.stringify(p));

test("signature: a correctly signed, fresh request is accepted", () => {
  const body = form(payload());
  assert.deepEqual(verifySlackSignature({ signingSecret: SECRET, timestamp: String(NOW), signature: sign(body), rawBody: body, nowSeconds: NOW }), { ok: true });
});

test("signature: wrong secret, tampered body, wrong timestamp, old and future timestamps, missing headers and no configured secret are all refused", () => {
  const body = form(payload());
  const v = (o) => verifySlackSignature({ signingSecret: SECRET, timestamp: String(NOW), signature: sign(body), rawBody: body, nowSeconds: NOW, ...o });
  assert.equal(v({ signature: sign(body, NOW, "another-secret-0123456789") }).code, "bad_signature");
  assert.equal(v({ rawBody: body + " " }).code, "bad_signature");
  assert.equal(v({ timestamp: String(NOW + 1) }).code, "bad_signature");
  assert.equal(v({ nowSeconds: NOW + MAX_SKEW_SECONDS + 1 }).code, "stale_timestamp");
  assert.equal(v({ nowSeconds: NOW - MAX_SKEW_SECONDS - 1 }).code, "stale_timestamp");
  assert.equal(v({ nowSeconds: NOW + MAX_SKEW_SECONDS }).ok, true);
  assert.equal(v({ timestamp: "abc" }).code, "bad_timestamp");
  assert.equal(v({ signature: null }).code, "missing_headers");
  assert.equal(v({ timestamp: null }).code, "missing_headers");
  assert.equal(v({ signature: "v0=short" }).code, "bad_signature");
  assert.equal(v({ signingSecret: undefined }).code, "not_configured");
  assert.equal(v({ signingSecret: "short" }).code, "not_configured");
});

test("parse: a click on the approve button yields exactly the fields the database needs, and nothing the sender can choose", () => {
  const r = parseInteraction(form(payload()));
  assert.equal(r.ok, true);
  assert.deepEqual(r.click, { triggerId: "13345224609.738474920.8088930838d88f008e0", userId: "U0C3CJ4NT52", channelId: "C0CN3CL9Y1Z", messageTs: "1900000000.000100", outboxId: OUTBOX, responseUrl: "https://hooks.slack.com/actions/T0/B0/xyz" });
});

test("parse: other payload types, other buttons, bad values, other channels and malformed fields are refused", () => {
  const code = (p, o) => parseInteraction(typeof p === "string" ? p : form(p), o).code;
  assert.equal(code(""), "no_payload");
  assert.equal(code("payload=%7Bnot-json"), "bad_json");
  assert.equal(code(payload({ type: "view_submission" })), "not_a_button");
  assert.equal(code(payload({ actions: [] })), "not_a_button");
  assert.equal(code(payload({ actions: [payload().actions[0], payload().actions[0]] })), "not_a_button");
  assert.equal(code(payload({ actions: [{ type: "button", action_id: "something_else", value: buttonValue(OUTBOX) }] })), "unknown_action");
  assert.equal(code(payload({ actions: [{ type: "button", action_id: "approve_edition", value: "approve:everything" }] })), "bad_value");
  assert.equal(code(payload({ actions: [{ type: "button", action_id: "approve_edition", value: "v1:not-a-uuid" }] })), "bad_value");
  assert.equal(code(payload({ channel: { id: "C04RK5MMX18" }, container: { message_ts: "1900000000.000100", channel_id: "C04RK5MMX18" } })), "wrong_channel");
  assert.equal(code(payload({ user: { id: "not a user" } })), "bad_fields");
  assert.equal(code(payload({ trigger_id: "" })), "bad_fields");
  assert.equal(code(payload({ container: { message_ts: "yesterday", channel_id: "C0CN3CL9Y1Z" } })), "bad_fields");
  assert.equal(code(payload(), { expectedApiAppId: "A0OTHER" }), "bad_fields");
  assert.equal(parseInteraction(form(payload()), { expectedApiAppId: "A0TEST" }).ok, true);
});

test("the reply URL is called only when it is https on hooks.slack.com", () => {
  assert.ok(safeResponseUrl("https://hooks.slack.com/actions/T0/B0/xyz"));
  for (const u of [null, "http://hooks.slack.com/actions/x", "https://evil.example/actions/x", "https://hooks.slack.com.evil.example/actions/x", "https://u:p@hooks.slack.com/actions/x", "https://hooks.slack.com/other/x", "not a url"]) assert.equal(safeResponseUrl(u), null, String(u));
});

test("route: switch, size and SIGNATURE come before anything is parsed or recorded; it only acts through the handler", () => {
  const src = fs.readFileSync(new URL("../../../../app/api/slack/interactions/route.ts", import.meta.url), "utf8");
  assert.ok(/export async function POST/.test(src) && !/export async function (GET|PUT|PATCH|DELETE)/.test(src));
  const at = (s) => src.indexOf(s);
  assert.ok(at("flags.slackInteractions()") < at("request.text()") && at("request.text()") < at("verifySlackSignature(") && at("verifySlackSignature(") < at("parseInteraction(") && at("parseInteraction(") < at("handleApprovalClick("));
  assert.ok(/status: 401|"Unauthorized", \{ status: 401/.test(src));
  for (const bad of ["SLACK_BOT_TOKEN", "readerToken", "notifierToken", "createSlackPoster", "decideEdition", "publishEdition"]) assert.ok(!src.includes(bad), bad);
  assert.ok(src.includes("x-slack-retry-num"), "a Slack retry gets no second private reply");
});

test("nothing in the app reads reactions, and reply approval is a separate switch that is off", () => {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? (e.name === "__tests__" || e.name === "__fixtures__" ? [] : walk(`${d}/${e.name}`)) : [`${d}/${e.name}`]);
  const root = new URL("../../../../", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
  for (const f of walk(root).filter((x) => /\.(ts|tsx)$/.test(x))) assert.ok(!/reactions\.(get|list)|reaction_added/.test(fs.readFileSync(f, "utf8")), f);
  const cron = fs.readFileSync(new URL("../../../../app/api/cron/ingest/route.ts", import.meta.url), "utf8");
  assert.ok(/flags\.approvals\(\) && flags\.replyApproval\(\)/.test(cron));
});

const facts = { digest_id: "MBD-2095-03-20950220", edition_key: "2095-03", content_version: 4, slug: "march-2095", blockers: 0, sections: [{ section_key: "news", stories: 1, open_requests: 0 }] };

test("the approval request message: names the version, states what the button does, and says replies and reactions do nothing", () => {
  const m = buildApprovalRequestMessage(facts, "https://staging.example.test");
  assert.equal(m.dedupeKey, "approval_request:MBD-2095-03-20950220:v4");
  assert.ok(m.body.includes("draft version 4") && m.body.includes("publishes the edition to the website right away") && m.body.includes("reaction, does nothing"));
  assert.ok(!m.body.includes("C04RK5MMX18"));
  assert.ok(buildApprovalRequestMessage({ ...facts, blockers: 3 }).body.includes("Open items: 3"));
});

test("the posted blocks: one text section and one approve button, value is only the outbox id; the poster refuses any other blocks", async () => {
  const body = buildApprovalRequestMessage(facts).body;
  const blocks = buildApprovalBlocks(OUTBOX, body);
  assert.equal(blocks[1].elements.length, 1);
  assert.equal(blocks[1].elements[0].value, `v1:${OUTBOX}`);
  assert.equal(blocks[1].elements[0].action_id, "approve_edition");
  const f = fakeSlackPost(); const p = createSlackPoster({ token: "xoxb-fake-not-a-real-token", fetchImpl: f.fetchImpl });
  const ok = await p.postMessage({ channel: "C0CN3CL9Y1Z", threadTs: "1900000000.000100", text: body, blocks });
  assert.equal(ok.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(f.calls[0].body.blocks)), JSON.parse(JSON.stringify(blocks)));
  const bad = [
    [], [blocks[0]], [blocks[0], { ...blocks[1], elements: [{ ...blocks[1].elements[0], action_id: "delete_everything" }] }],
    [blocks[0], { ...blocks[1], elements: [{ ...blocks[1].elements[0], value: "v1:../../etc" }] }],
    [blocks[0], { ...blocks[1], elements: [blocks[1].elements[0], blocks[1].elements[0]] }],
    [{ type: "section", text: { type: "mrkdwn", text: "<!channel> hi" } }, blocks[1]],
  ];
  for (const b of bad) await assert.rejects(p.postMessage({ channel: "C0CN3CL9Y1Z", text: "x", blocks: b }), /Refusing to post/);
  assert.equal(f.calls.length, 1, "no refused post reached the network");
});

test("only an approval_request is posted with a button; every other kind goes out as plain text", async () => {
  const sent = [];
  const rows = [{ id: OUTBOX, kind: "approval_request", digest_id: "D", channel_id: "C0CN3CL9Y1Z", thread_ts: "1900000000.000100", body: buildApprovalRequestMessage(facts).body, attempts: 1 },
    { id: "22222222-2222-4333-8444-555555555555", kind: "draft_revised", digest_id: "D", channel_id: "C0CN3CL9Y1Z", thread_ts: "1900000000.000100", body: "A revised draft is ready.", attempts: 1 }];
  const store = { async peekQueued() { return []; }, async claim() { return rows; }, async markSent() {}, async markFailed() {} };
  await runNotifier({ store, dryRun: false, sleep: async () => {}, poster: { async postMessage(a) { sent.push(a); return { ok: true, ts: "1900000001.000100" }; } } });
  assert.equal(Array.isArray(sent[0].blocks), true);
  assert.equal(sent[1].blocks, undefined);
});

// ── the handler (database judgement is tested in slack-approval-e2e) ──
const click = { triggerId: "t1", userId: "U0C3CJ4NT52", channelId: "C0CN3CL9Y1Z", messageTs: "1900000000.000100", outboxId: OUTBOX, responseUrl: null };
const rpcStub = (map) => ({ calls: [], async rpc(name, args) { this.calls.push([name, args]); const r = map[name]; return r instanceof Error ? { data: null, error: { message: "x" } } : { data: r, error: null }; } });

test("handler: an approval is published only when publishing is switched on in the app, and publication is a second, separate call", async () => {
  const sb = rpcStub({ apply_slack_button: { result: "approved", approval_id: "a1", slug: "march-2095" }, publish_slack_approved: { result: "published", slug: "march-2095" } });
  assert.equal((await handleApprovalClick({ sb, click, publishingEnabled: false })).result, "approved");
  assert.deepEqual(sb.calls.map((c) => c[0]), ["apply_slack_button"]);
  const sb2 = rpcStub({ apply_slack_button: { result: "approved", approval_id: "a1", slug: "march-2095" }, publish_slack_approved: { result: "published", slug: "march-2095" } });
  const o = await handleApprovalClick({ sb: sb2, click, publishingEnabled: true });
  assert.deepEqual([o.result, o.slug], ["published", "march-2095"]);
  assert.deepEqual(sb2.calls.map((c) => c[0]), ["apply_slack_button", "publish_slack_approved"]);
});

test("handler: a refusal from the database is passed through in plain words, a database error approves nothing, and the click payload carries no version or edition of the sender's choosing", async () => {
  const sb = rpcStub({ apply_slack_button: { result: "refused", reason: "stale_version" } });
  const o = await handleApprovalClick({ sb, click, publishingEnabled: true });
  assert.deepEqual([o.result, o.reason], ["refused", "stale_version"]);
  assert.ok(/older draft/.test(o.text));
  assert.deepEqual(Object.keys(sb.calls[0][1].p).sort(), ["channel", "message_ts", "outbox_id", "trigger_id", "user"]);
  const bad = rpcStub({ apply_slack_button: new Error("boom") });
  assert.equal((await handleApprovalClick({ sb: bad, click, publishingEnabled: true })).result, "error");
  assert.deepEqual(bad.calls.map((c) => c[0]), ["apply_slack_button"], "no publication after an error");
  const stranger = rpcStub({ apply_slack_button: { result: "refused", reason: "not_an_approver" } });
  const s = await handleApprovalClick({ sb: stranger, click: { ...click, userId: "U0STRANGER1" }, publishingEnabled: true });
  assert.equal(s.result, "refused");
  assert.equal(stranger.calls.some((c) => c[0] === "publish_slack_approved"), false);
});
