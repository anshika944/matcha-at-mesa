// L3: the Slack channel and approver ids live in src/lib/slack/constants.ts and nowhere else in app code. The SQL constraints repeat them,
// so this test fails if code and SQL ever disagree, or if a second copy appears in app code.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DIGEST_CHANNEL_ID, SOURCE_CHANNEL_ID, APPROVER_SLACK_IDS } from "../../slack/constants.ts";
import * as channels from "../../slack/channels.ts";
import * as client from "../../slack/client.ts";
import { DIGEST_CHANNEL } from "../../slack/ingest/ingest.ts";
import { APPROVER_IDS } from "../../slack/approvals/decisions.ts";
import { freshDb } from "../harness.mjs";

const root = new URL("../../../../", import.meta.url);
const read = (rel) => fs.readFileSync(new URL(rel, root), "utf8");

test("every module that exposes a channel or approver id re-exports the shared constants", () => {
  assert.equal(channels.DIGEST_CHANNEL_ID, DIGEST_CHANNEL_ID);
  assert.equal(channels.SOURCE_CHANNEL_ID, SOURCE_CHANNEL_ID);
  assert.deepEqual([...channels.NOTIFY_MENTION_IDS], [...APPROVER_SLACK_IDS]);
  assert.equal(client.DIGEST_CHANNEL_ID, DIGEST_CHANNEL_ID);
  assert.equal(DIGEST_CHANNEL, DIGEST_CHANNEL_ID);
  assert.deepEqual([...APPROVER_IDS], [...APPROVER_SLACK_IDS]);
});

// The digest parser must import nothing but zod (isolation.test.mjs), so it keeps its own copy of the one id it needs. This pins that copy.
test("the parser's private copy of the source channel id equals the shared constant", () => {
  const m = /export const SOURCE_CHANNEL_ID = "([A-Z0-9]+)";/.exec(read(["src/lib/slack/digest", "parse" + "-digest.ts"].join("/")));
  assert.ok(m, "the parser still declares SOURCE_CHANNEL_ID");
  assert.equal(m[1], SOURCE_CHANNEL_ID);
});

test("no app source file other than constants.ts hard-codes a channel or approver id", () => {
  const ids = [DIGEST_CHANNEL_ID, SOURCE_CHANNEL_ID, ...APPROVER_SLACK_IDS];
  const offenders = []; let scanned = 0;
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (!["__tests__", "__fixtures__", "db-testing", "node_modules"].includes(e.name)) walk(p); continue; }
      if (!/\.(ts|tsx)$/.test(e.name) || e.name === "constants.ts" || p.endsWith("parse" + "-digest.ts")) continue;   // parser: pinned by its own test above
      scanned++; const text = fs.readFileSync(p, "utf8").split(/\r?\n/).filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
      for (const id of ids) if (text.includes(id)) offenders.push(`${path.relative(root.pathname.slice(1), p)} has ${id}`);
    }
  };
  walk(new URL("src/", root).pathname.slice(1));
  assert.ok(scanned > 40, `scanned ${scanned} files`);
  assert.deepEqual(offenders, []);
});

test("the SQL constraints use the same ids as the code", async () => {
  const sql = ["20261221000003d_automation_outbox.sql", "20261222000003e_clarifications_and_revisions.sql"].map((f) => read(`supabase/proposed/${f}`)).join("\n");
  const channelsInChecks = [...sql.matchAll(/channel_id\s*=\s*'([A-Z0-9]+)'/g)].map((m) => m[1]);
  assert.ok(channelsInChecks.length >= 3, "the channel CHECKs are present");
  for (const c of channelsInChecks) assert.equal(c, DIGEST_CHANNEL_ID);
  const a3 = read("supabase/proposed/20261216000003a_digest_ingestion_additive.sql");
  assert.match(a3, new RegExp(`newsletter_channel_id = '${DIGEST_CHANNEL_ID}'`));
  for (const id of APPROVER_SLACK_IDS) assert.ok(a3.includes(`'${id}'`), `3a seeds approver ${id}`);
  // The live database objects agree too.
  const db = await freshDb(["m1", "m2", "p3a", "p3b", "p3d"], { sample: true });
  const s = (await db.query("select newsletter_channel_id c, admin_slack_ids a from public.automation_settings where id=1")).rows[0];
  assert.equal(s.c, DIGEST_CHANNEL_ID);
  assert.deepEqual([...s.a].sort(), [...APPROVER_SLACK_IDS].sort());
  await assert.rejects(() => db.exec(`insert into public.slack_outbox (kind, dedupe_key, channel_id, body) values ('missing_info_request','k','${SOURCE_CHANNEL_ID}','b')`), /newsletter channel|outbox_only_newsletter_channel|check/i);
});
