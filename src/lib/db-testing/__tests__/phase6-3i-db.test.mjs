// Migration 3i: Slack button approval. Apply, rollback with data, preflight, verify, hash pins. Sample database only (no real year).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { freshDb, addAdmin } from "../harness.mjs";

const PRE = ["m1", "m2", "p3a", "p3b", "p3d", "p3e", "p3f", "p3g", "p3h"];
const sqlFile = (f) => fs.readFileSync(new URL(`../../../../supabase/proposed/${f}`, import.meta.url), "utf8");
const svcOn = (db) => async (q, p = []) => { await db.exec("set role service_role"); try { return (await db.query(q, p)).rows; } finally { await db.exec("reset role"); } };

test("3i preflight and verify: expected values, and verify detects tampering", async () => {
  const db = await freshDb(PRE, { sample: true });
  const stmts = sqlFile("preflight_3i_readonly.sql").split(/;\s*\n/).map((x) => x.replace(/^(\s*--.*\n)+/g, "").trim()).filter((x) => /^select/i.test(x));
  assert.equal(stmts.length, 4);
  const out = []; for (const s of stmts) { const v = Object.values((await db.query(s)).rows[0])[0]; out.push(typeof v === "boolean" ? v : Number(v)); }
  assert.deepEqual(out, [true, 0, 0, true], "no admin accounts exist yet in this empty database");
  await addAdmin(db, { role: "admin", slack: "U0C3CJ4NT52", name: "Anshika" });
  await addAdmin(db, { role: "admin", slack: "U0B2DH0MZ2A", name: "Nidhi" });
  assert.equal(Number(Object.values((await db.query(stmts[2])).rows[0])[0]), 2);
  await db.exec(sqlFile("20261226000003i_slack_button_approval.sql"));
  assert.ok(Number(Object.values((await db.query(stmts[1])).rows[0])[0]) > 0, "check 2 detects an already-applied 3i");
  const bad = async () => (await db.query(sqlFile("verify_after_3i.sql").replace(/^--.*$/gm, ""))).rows.filter((r) => r.ok !== true && !/December/.test(r.check)).map((r) => r.check);
  assert.deepEqual(await bad(), []);
  await db.exec("grant execute on function public.apply_slack_button(jsonb) to authenticated");
  assert.ok((await bad()).some((c) => /anon and signed-in/.test(c)));
  await db.exec("revoke execute on function public.apply_slack_button(jsonb) from authenticated; grant insert on public.slack_interactions to service_role");
  assert.ok((await bad()).some((c) => /read-only for everyone/.test(c)));
});

test("3i rollback: with recorded clicks it refuses without the confirm flag, then backs them up and removes only 3i", async () => {
  const db = await freshDb([...PRE, "p3i"], { sample: true });
  const svc = svcOn(db);
  // a refused click is recorded (wrong channel), which is enough data to make the rollback refuse
  const r = (await svc("select public.apply_slack_button($1::jsonb) as r", [JSON.stringify({ trigger_id: "t-1", user: "U0C3CJ4NT52", channel: "C04RK5MMX18", message_ts: "1800000000.000100", outbox_id: "00000000-0000-4000-8000-000000000000" })]))[0].r;
  assert.deepEqual([r.result, r.reason], ["refused", "wrong_channel"]);
  const down = sqlFile("down_3i_rollback.sql");
  await assert.rejects(db.exec(down), /would lose 1 recorded button clicks/);
  await db.exec("rollback").catch(() => {});
  await db.exec("set app.confirm_backup = 'yes'");
  await db.exec(down);
  assert.equal((await db.query("select count(*)::int n from public.rollback_3i_interactions_backup")).rows[0].n, 1);
  assert.equal((await db.query("select count(*)::int n from pg_proc where proname in ('apply_slack_button','publish_slack_approved')")).rows[0].n, 0);
  assert.equal((await db.query("select to_regclass('public.slack_interactions') as t")).rows[0].t, null);
  assert.ok((await db.query("select 1 from pg_proc where proname='apply_slack_decision'")).rows.length === 1, "3a functions are untouched");
});

test("3i: files are pinned, and 3a to 3h are unchanged", async () => {
  const crypto = await import("node:crypto");
  const h = (f) => crypto.createHash("sha256").update(sqlFile(f).replace(/\r\n/g, "\n")).digest("hex").slice(0, 16);
  assert.deepEqual(["20261225000003h_source_channel_and_draft_workflow.sql", "down_3h_rollback.sql"].map(h), ["ffcfed264eb76de0", "58dfe6d6ee457309"]);
  assert.deepEqual(["20261226000003i_slack_button_approval.sql", "down_3i_rollback.sql"].map(h), ["7e061c62c005c156", "121d0afbedd4ad0d"]);
});
