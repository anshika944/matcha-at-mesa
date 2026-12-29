import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { verifySlackSignature } from "../../slack/signature.ts";
import { createReviewSlack } from "../../slack/review-client.ts";
import { createSlackReader, createSourceReader } from "../../slack/client.ts";
import { fakeSlackPost } from "../../notify/__tests__/fake-slack.mjs";
import { storyCard } from "../cards.ts";
import { handleInteraction } from "../review.ts";

const secret = "test-signing-secret", now = 1_800_000_000_000, stamp = String(now / 1000), rawBody = "payload=%7B%7D";
const sign = (t = stamp, b = rawBody, s = secret) => `v0=${createHmac("sha256", s).update(`v0:${t}:${b}`).digest("hex")}`;

test("signature: accepts only a fresh, correctly signed, unmodified request", () => {
  const ok = { secret, timestamp: stamp, signature: sign(), rawBody, now };
  assert.equal(verifySlackSignature(ok), true);
  for (const bad of [{ rawBody: rawBody + "x" }, { signature: sign(stamp, rawBody, "other") }, { signature: "v0=short" }, { signature: null }, { timestamp: null }, { timestamp: "abc" }, { secret: undefined }, { secret: "" }, { now: now + 301_000 }, { now: now - 301_000 }]) {
    assert.equal(verifySlackSignature({ ...ok, ...bad }), false, JSON.stringify(bad));
  }
});

test("the review sender refuses the source channel, other channels, broadcasts and private details", async () => {
  const f = fakeSlackPost();
  const s = createReviewSlack({ token: "xoxb-test-token", fetchImpl: f.fetchImpl });
  const card = (text) => ({ text: "ok", blocks: [{ type: "section", text: { type: "mrkdwn", text } }] });
  await assert.rejects(s.post(card("hello"), undefined, "C04RK5MMX18"));
  await assert.rejects(s.update(card("hello"), "1800000000.000100", "C0OTHER0001"));
  for (const t of ["<!channel> hi", "ask <@U0SOMEBODY1>", "call +91 98765 43210"]) await assert.rejects(s.post(card(t)), /Refusing to post/, t);
  assert.equal(f.calls.length, 0);
});

test("each reader can read exactly one channel", async () => {
  assert.throws(() => createSlackReader({ token: "xoxb-test-token", channelId: "C04RK5MMX18" }), /locked to the digest channel/);
  const urls = [];
  const r = createSourceReader({ token: "xoxb-test-token", fetchImpl: async (u, i) => { urls.push([String(u), i?.method ?? "GET"]); return { status: 200, headers: { get: () => null }, json: async () => ({ ok: true, messages: [], has_more: false }) }; } });
  await r.history();
  assert.ok(urls.length === 1 && urls[0][0].includes("channel=C04RK5MMX18") && urls[0][1] === "GET");
});

test("names: only the source reader looks people up; an unknown person is null, a missing permission is an error", async () => {
  const reply = (body) => createSourceReader({ token: "xoxb-test-token", fetchImpl: async (u) => { assert.match(String(u), /users\.info\?user=U0STAFF0001$/); return { status: 200, headers: { get: () => null }, json: async () => body }; } }).userName("U0STAFF0001");
  assert.equal(await reply({ ok: true, user: { name: "meera", profile: { real_name: "Meera Iyer", display_name: "mimi" } } }), "Meera Iyer");
  assert.equal(await reply({ ok: false, error: "user_not_found" }), null);
  await assert.rejects(reply({ ok: false, error: "missing_scope" }), /missing_scope/);
});

test("a story whose text may not be posted shows no text and no approval button", () => {
  const s = { id: "s", section: "news", headline: "Call +91 98765 43210", summary: null, status: "awaiting_review", version: "v", missing: [], warnings: [], decided_by: null, comment: null, authors: [], rewrite: null };
  const c = storyCard(s, { id: "e", title: "January", slug: "january-2027", status: "draft_generated", version: "1", digest_id: "d", approved_by: null, blockers: [], stories: [s], cards: [] }, null);
  assert.doesNotMatch(JSON.stringify(c), /98765/);
  assert.ok(!c.blocks.some((b) => b.type === "actions"));
});

test("malformed, foreign-channel and unknown payloads are ignored", async () => {
  const never = new Proxy({}, { get: () => () => { throw new Error("must not be called"); } });
  const base = { type: "block_actions", trigger_id: "t", user: { id: "U0B2DH0MZ2A" }, channel: { id: "C04RK5MMX18" }, actions: [{ action_id: "review_approved", action_ts: "1.1", value: JSON.stringify({ kind: "story", target: "7f3b1c52-6f0e-4b43-9d0f-0a4f8f6f2c11", version: "v" }) }] };
  for (const p of [null, {}, { type: "shortcut" }, base, { ...base, channel: { id: "C0CN3CL9Y1Z" }, actions: [{ ...base.actions[0], value: "{" }] }, { ...base, actions: [{ ...base.actions[0], action_id: "review_published" }] }]) {
    assert.deepEqual(await handleInteraction(p, { store: never, slack: never, baseUrl: null }), {});
  }
});
