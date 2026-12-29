import test from "node:test";
import assert from "node:assert/strict";
import { categorise, checkSources, collectSourceDigest, istDate, nextEditionKey, COLLECTOR_POSTER_ID } from "../source-collect.ts";
import { createSlackReader } from "../../client.ts";

const SRC = "C04RK5MMX18", NL = "C0CN3CL9Y1Z";
const ts = (iso, n = 0) => `${Math.floor(new Date(iso).getTime() / 1000)}.${String(n).padStart(6, "0")}`;
const NOW = new Date("2091-02-20T05:43:00Z");                       // 11:13 IST on the 20th
const msg = (iso, text, over = {}) => ({ ts: ts(iso), user: "U0AAAAAAAAA", text, ...over });
const reader = (history, { threads = {}, complete = true } = {}) => ({
  channelId: SRC,
  async history() { return { items: history, complete }; },
  async replies(t) { return { items: threads[t] ?? [], complete: true }; },
});
const base = [
  msg("2091-02-02T09:00:00Z", "Our student Asha Rao was placed as an intern at Acme Capital after the cohort demo day."),
  msg("2091-02-03T09:00:00Z", "Economic Times featured Mesa in an article about new business schools: https://example.test/a"),
  msg("2091-02-04T09:00:00Z", "Announcing a workshop on financial modelling at the campus on Friday."),
  msg("2091-02-05T09:00:00Z", "A new mentor joined us as a mentor for the venture building track."),
  msg("2091-02-06T09:00:00Z", "lunch order for tomorrow, who is in?"),
];

test("categorise: four sections by rule, with the more specific section winning a tie, and unrelated chat ignored", () => {
  assert.equal(categorise("Our student was placed after the hackathon", false).key, "students");
  assert.equal(categorise("A mentor joined the programme", false).key, "mentors");
  assert.equal(categorise("Featured in an article in the Economic Times https://x.test/a", false).key, "news");
  assert.equal(categorise("Announcing a workshop on Friday at campus", false).key, "inside");
  assert.equal(categorise("lunch order for tomorrow, who is in?", false), null);
  assert.equal(categorise("ok thanks", true), null, "a bare attachment says nothing about its topic");
});

test("edition key and digest date use India time; a run on the 20th prepares NEXT month", () => {
  assert.equal(nextEditionKey(NOW), "2091-03");
  assert.equal(nextEditionKey(new Date("2091-12-20T05:43:00Z")), "2092-01");
  assert.equal(istDate(new Date("2091-02-19T20:00:00Z")), "20910220", "20:00 UTC is already the next day in India");
});

test("collector: keeps the original text, timestamp and permalink; drops chatter; builds an app-collected digest for the newsletter channel", async () => {
  const { report, accepted } = await collectSourceDigest({ reader: reader(base), now: () => NOW });
  assert.equal(report.channel, SRC);
  assert.equal(accepted.length, 1);
  const d = accepted[0];
  assert.equal(d.result.digestId, "MBD-2091-03-20910220");
  assert.equal(d.posterUserId, COLLECTOR_POSTER_ID);
  assert.equal(d.channelId, NL, "the digest lives in the newsletter channel; only its SOURCES point at #general_mesa_squad");
  assert.equal(d.newItems.length, 4);
  assert.deepEqual(d.newItems.map((i) => i.sectionKey).sort(), ["inside", "mentors", "news", "students"]);
  assert.deepEqual(d.newItems.map((i) => i.ref), ["2091-03-001", "2091-03-002", "2091-03-003", "2091-03-004"]);
  for (const it of d.newItems) {
    const s = it.sources[0];
    assert.equal(s.channel_id, SRC);
    assert.match(s.permalink, new RegExp(`/archives/${SRC}/p\\d{16}$`));
    assert.ok(base.some((m) => m.ts === s.message_ts && m.text === s.text_verbatim), "text is verbatim");
    assert.equal(s.slack_existence_verified, false);
  }
  assert.equal(report.skipped.notDigest, 1);
});

test("collector: a reader bound to any other channel is refused; so is an incomplete history (fail closed)", async () => {
  await assert.rejects(collectSourceDigest({ reader: { ...reader(base), channelId: NL }, now: () => NOW }), /source channel/);
  const r = await collectSourceDigest({ reader: reader(base, { complete: false }), now: () => NOW });
  assert.equal(r.accepted.length, 0);
  assert.equal(r.report.digests[0].disposition, "fetch_incomplete");
});

test("collector: bots, system messages, thread replies in history and already-stored sources are never collected twice", async () => {
  const h = [...base,
    msg("2091-02-07T09:00:00Z", "A student won the hackathon, congratulations everyone", { bot_id: "B1" }),
    msg("2091-02-08T09:00:00Z", "joined the channel", { subtype: "channel_join" }),
    msg("2091-02-09T09:00:00Z", "A student won the hackathon, congratulations all", { thread_ts: ts("2091-02-02T09:00:00Z") }),
  ];
  const known = new Map([[`slack:${SRC}:${base[0].ts}`, "MBD-2091-02-20910120"]]);
  const { accepted, report } = await collectSourceDigest({ reader: reader(h), now: () => NOW, knownSourceKeys: known });
  assert.equal(accepted[0].newItems.length, 3);
  assert.equal(report.skipped.thread_replies_in_history, 1);
  assert.ok(report.skipped.systemMessages >= 2);
  const again = await collectSourceDigest({ reader: reader(h), now: () => NOW, knownDigestIds: new Set(["MBD-2091-03-20910220"]) });
  assert.equal(again.accepted.length, 0);
  assert.equal(again.report.digests[0].disposition, "duplicate_digest");
});

test("collector: thread replies and attachments are kept as listed (no invention), and an incomplete thread is marked", async () => {
  const root = msg("2091-02-02T09:00:00Z", "Our student Asha Rao was placed as an intern at Acme Capital", { reply_count: 2, files: [{ id: "F1", name: "offer.png", mimetype: "image/png", size: 10 }] });
  const th = { [root.ts]: [root, { ts: ts("2091-02-02T10:00:00Z"), thread_ts: root.ts, user: "U0BBBBBBBBB", text: "She starts on 1 June" }, { ts: ts("2091-02-02T11:00:00Z"), thread_ts: root.ts, bot_id: "B2", text: "bot noise" }] };
  const { accepted } = await collectSourceDigest({ reader: reader([root], { threads: th }), now: () => NOW });
  const it = accepted[0].newItems[0];
  assert.equal(it.thread_replies.length, 1);
  assert.equal(it.thread_replies[0].text_verbatim, "She starts on 1 June");
  assert.equal(it.sources[0].files[0].file_id, "F1");
  assert.equal(it.thread_replies_status, "complete");
});

// ---- edits and deletions ----
const stored = (m) => ({ source_key: `slack:${SRC}:${m.ts}`, message_ts: m.ts, thread_ts: null, text_verbatim: m.text });
const lookup = (map, fail = new Set()) => ({ async messageAt(t) { if (fail.has(t)) throw new Error("rate limited"); return map.has(t) ? { found: true, message: map.get(t) } : { found: false }; } });

test("checkSources: unchanged, edited (with a hash, never the text) and deleted are told apart", async () => {
  const [a, b, c] = base;
  const rep = await checkSources({ reader: lookup(new Map([[a.ts, a], [b.ts, { ...b, text: b.text + " (corrected)" }]])), sources: [stored(a), stored(b), stored(c)] });
  assert.deepEqual([rep.unchanged, rep.edited, rep.deleted, rep.lookupFailures], [1, 1, 1, 0]);
  const edited = rep.findings.find((f) => f.state === "edited");
  assert.match(edited.new_hash, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(rep).includes("corrected"), "no source text in the report");
  assert.equal(rep.findings.find((f) => f.state === "deleted").source_key, stored(c).source_key);
});

test("checkSources: a FAILED lookup (rate limit, network) is never treated as a deletion", async () => {
  const [a] = base;
  const rep = await checkSources({ reader: lookup(new Map(), new Set([a.ts])), sources: [stored(a)] });
  assert.equal(rep.deleted, 0); assert.equal(rep.lookupFailures, 1); assert.deepEqual(rep.findings, []);
});

test("checkSources: only source-channel keys are ever looked up", async () => {
  const looked = [];
  const rep = await checkSources({ reader: { async messageAt(t) { looked.push(t); return { found: false }; } }, sources: [{ source_key: `slack:C0CN3CL9Y1Z:${base[0].ts}`, message_ts: base[0].ts, thread_ts: null, text_verbatim: "x" }, { source_key: "press:https://example.test/a", message_ts: base[0].ts, thread_ts: null, text_verbatim: "x" }] });
  assert.deepEqual(looked, []); assert.equal(rep.checked, 0);
});

test("reader.messageAt: one GET per lookup, bound to its channel; deleted means Slack answered with no message", async () => {
  const seen = [];
  const r = createSlackReader({ token: "xoxb-fake-not-a-real-token", channelId: SRC, fetchImpl: async (url) => { seen.push(url); return { status: 200, headers: { get: () => null }, json: async () => ({ ok: true, messages: [] }) }; } });
  assert.deepEqual(await r.messageAt(base[0].ts), { found: false });
  assert.ok(seen[0].includes(`channel=${SRC}`) && seen[0].includes("inclusive=true"));
  const bad = createSlackReader({ token: "xoxb-fake-not-a-real-token", channelId: SRC, fetchImpl: async () => ({ status: 200, headers: { get: () => null }, json: async () => ({ ok: false, error: "channel_not_found" }) }) });
  await assert.rejects(bad.messageAt(base[0].ts), /channel_not_found/, "an error is an error, not a deletion");
});
