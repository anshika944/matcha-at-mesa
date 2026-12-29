import test from "node:test"; import assert from "node:assert/strict"; import fs from "node:fs";
import { freshDb, addAdmin, as } from "../harness.mjs";
const sql = (f) => fs.readFileSync(new URL(`../../../../supabase/proposed/${f}`, import.meta.url), "utf8");
const ALL = ["m1", "m2", "p3a", "p3b", "p3c", "p3d", "p3e", "p3f", "p3g", "p3j"];
const seed = `insert into public.newsletter_editions (title, slug, month, year, status) values ('Dec','december-2026',12,2026,'draft');
  insert into public.newsletter_stories (edition_id, section_id, story_type, headline, source_type, editorial_status, display_order)
    select e.id, s.id, 'news', 'S'||g, 'seed','approved', g from public.newsletter_editions e join public.newsletter_sections s on s.edition_id=e.id and s.section_key='news', generate_series(1,10) g where e.slug='december-2026';`;

test("verify_after_3j passes after 3j, and catches a function opened to signed-in users", async () => {
  const db = await freshDb(ALL); await db.exec(seed);
  assert.deepEqual((await db.query(sql("verify_after_3j.sql"))).rows.filter((r) => r.ok !== true), []);
  await db.exec("grant execute on function public.apply_review_click(jsonb) to authenticated");
  assert.ok((await db.query(sql("verify_after_3j.sql"))).rows.some((r) => r.ok !== true));
});

test("rollback restores the original functions, keeps grants, and 3j can be applied again", async () => {
  const db = await freshDb(ALL); await db.exec(seed);
  await db.exec(sql("down_3j_rollback.sql"));
  assert.deepEqual((await db.query(sql("verify_after_3g.sql"))).rows.filter((r) => r.ok !== true), [], "3g is exactly as it was, with its consent rules and grants");
  const names = (await db.query("select proname from pg_proc where pronamespace='public'::regnamespace and (proname like '%\\_base' or proname in ('create_drafts','edition_blockers','apply_slack_decision')) order by 1")).rows.map((r) => r.proname);
  assert.deepEqual(names, ["apply_slack_decision", "create_drafts", "edition_blockers"]);
  assert.equal((await db.query("select has_function_privilege('authenticated','public.create_drafts(jsonb)','execute') x")).rows[0].x, false);
  await db.exec(sql("20261228000003j_review_buttons_and_loopholes.sql"));
});

test("rollback refuses to forget refused decisions without a confirmed backup, and never touches consent records", async () => {
  const db = await freshDb(ALL);
  await db.exec("insert into public.slack_refused_decisions (channel_id, message_ts, reason) values ('C0CN3CL9Y1Z', '1700000000.000001', 'blocked')");
  await assert.rejects(db.exec(sql("down_3j_rollback.sql")), /take a backup/);
  await db.exec("rollback; set app.confirm_backup = 'yes'");
  await db.exec(sql("down_3j_rollback.sql"));
  assert.ok((await db.query("select to_regclass('public.consent_attestations') a, to_regclass('public.attestation_events') b")).rows.every((r) => r.a && r.b));
});

test("3j refuses to run before 3g", async () => {
  await assert.rejects((await freshDb(["m1", "m2", "p3a", "p3b", "p3d", "p3e", "p3f"])).exec(sql("20261228000003j_review_buttons_and_loopholes.sql")), /requires 3g/);
});

test("settings: with 3c applied a dashboard admin can only switch things off: the stricter Phase 5 guard survives and covers the new column", async () => {
  const db = await freshDb(ALL);
  const a = await addAdmin(db, { role: "admin", slack: "U0B2DH0MZ2A", name: "N" });
  const save = (set) => as(db, "authenticated", a.userId, (q) => q.query(`update public.automation_settings set ${set} where id = 1`));
  await assert.rejects(save("collect_day = 22"), /only be changed by/);
  for (const k of ["enabled", "approvals_enabled", "publishing_enabled"]) await assert.rejects(save(k + " = true"), /only be changed by/, k);
  await db.exec("update public.automation_settings set approvals_enabled = true");
  await save("approvals_enabled = false");
  await assert.rejects(save("notifications_enabled = true"), /only be changed by/);
  await assert.rejects(save("admin_slack_ids = '{U0OUTSIDER1}'"), /only be changed by/);
});
