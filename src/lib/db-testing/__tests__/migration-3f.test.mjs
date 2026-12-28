import test from "node:test"; import assert from "node:assert/strict"; import fs from "node:fs";
import { freshDb, addAdmin, as } from "../harness.mjs";
const sql = (f) => fs.readFileSync(new URL(`../../../../supabase/proposed/${f}`, import.meta.url), "utf8");
const ALL = ["m1", "m2", "p3a", "p3b", "p3c", "p3d", "p3e", "p3f"];
const seed = `insert into public.newsletter_editions (title, slug, month, year, status) values ('Dec','december-2026',12,2026,'draft');
  insert into public.newsletter_stories (edition_id, section_id, story_type, headline, source_type, editorial_status, display_order)
    select e.id, s.id, 'news', 'S'||g, 'seed','approved', g from public.newsletter_editions e join public.newsletter_sections s on s.edition_id=e.id and s.section_key='news', generate_series(1,10) g where e.slug='december-2026';`;

test("verify_after_3f passes after 3f, and catches a function opened to signed-in users", async () => {
  const db = await freshDb(ALL); await db.exec(seed);
  assert.deepEqual((await db.query(sql("verify_after_3f.sql"))).rows.filter((r) => r.ok !== true), []);
  await db.exec("grant execute on function public.apply_review_click(jsonb) to authenticated");
  assert.ok((await db.query(sql("verify_after_3f.sql"))).rows.some((r) => r.ok !== true));
});

test("rollback restores the original functions, keeps grants, and 3f can be applied again", async () => {
  const db = await freshDb(ALL);
  await db.exec(sql("down_3f_rollback.sql"));
  const names = (await db.query("select proname from pg_proc where pronamespace='public'::regnamespace and (proname like '%\\_base' or proname in ('create_drafts','edition_blockers','apply_slack_decision')) order by 1")).rows.map((r) => r.proname);
  assert.deepEqual(names, ["apply_slack_decision", "create_drafts", "edition_blockers"]);
  assert.equal((await db.query("select has_function_privilege('authenticated','public.create_drafts(jsonb)','execute') x")).rows[0].x, false);
  await db.exec(sql("20261228000003f_review_buttons_and_loopholes.sql"));
});

test("rollback refuses to destroy recorded consents without a confirmed backup", async () => {
  const db = await freshDb(ALL); await db.exec(seed);
  await db.exec("insert into public.story_consents (story_id, confirmed_by_slack, note) select id, 'U0B2DH0MZ2A', 'agreed' from public.newsletter_stories limit 1");
  await assert.rejects(db.exec(sql("down_3f_rollback.sql")), /take a backup/);
  await db.exec("rollback");
  assert.equal((await db.query("select count(*)::int c from public.story_consents")).rows[0].c, 1);
});

test("settings: with 3c applied an admin can still save them, but cannot switch Slack messages on or change approvers", async () => {
  const db = await freshDb(ALL);
  const a = await addAdmin(db, { role: "admin", slack: "U0B2DH0MZ2A", name: "N" });
  const save = (set) => as(db, "authenticated", a.userId, (q) => q.query(`update public.automation_settings set ${set} where id = 1`));
  await save("collect_day = 22");
  assert.equal((await db.query("select collect_day d from public.automation_settings")).rows[0].d, 22);
  await assert.rejects(save("notifications_enabled = true"), /only be changed by/);
  await assert.rejects(save("admin_slack_ids = '{U0OUTSIDER1}'"), /only be changed by/);
});
