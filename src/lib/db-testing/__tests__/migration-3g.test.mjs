import test from "node:test"; import assert from "node:assert/strict"; import fs from "node:fs";
import { freshDb } from "../harness.mjs";
const sql = (f) => fs.readFileSync(new URL(`../../../../supabase/proposed/${f}`, import.meta.url), "utf8");
const seed = `insert into public.newsletter_editions (title, slug, month, year, status) values ('Dec','december-2026',12,2026,'draft');
  insert into public.newsletter_stories (edition_id, section_id, story_type, headline, source_type, editorial_status, display_order)
    select e.id, s.id, 'news', 'S'||g, 'seed','approved', g from public.newsletter_editions e join public.newsletter_sections s on s.edition_id=e.id and s.section_key='news', generate_series(1,10) g where e.slug='december-2026';`;
const failed = async (db, f) => (await db.query(sql(f))).rows.filter((r) => r.ok !== true).map((r) => r.check);

for (const c of [[], ["p3c"]]) test(`3g ${c.length ? "with" : "without"} 3c: verified, tampering is caught, and it can be rolled back and applied again`, async () => {
  const db = await freshDb(["m1", "m2", "p3a", "p3b", ...c, "p3d", "p3e", "p3f", "p3g"]); await db.exec(seed);
  assert.deepEqual([...await failed(db, "verify_after_3f.sql"), ...await failed(db, "verify_after_3g.sql")], []);
  await db.exec("grant execute on function public.apply_rewrite(jsonb) to authenticated");
  assert.equal((await failed(db, "verify_after_3g.sql")).length, 1);
  await db.exec(sql("down_3g_rollback.sql"));
  assert.deepEqual(await failed(db, "verify_after_3f.sql"), []);
  await db.exec(sql("20261229000003g_names_and_rewrites.sql"));
  assert.deepEqual(await failed(db, "verify_after_3g.sql"), []);
});

test("3g refuses to run before 3f", async () => {
  await assert.rejects((await freshDb(["m1", "m2", "p3a", "p3b", "p3d", "p3e"])).exec(sql("20261229000003g_names_and_rewrites.sql")), /requires 3f/);
});

for (const c of [[], ["p3c"]]) test(`3h ${c.length ? "with" : "without"} 3c: verified, rolled back and applied again; rollback refuses while other channels are chosen`, async () => {
  const db = await freshDb(["m1", "m2", "p3a", "p3b", ...c, "p3d", "p3e", "p3f", "p3g", "p3h"]); await db.exec(seed);
  assert.deepEqual([...await failed(db, "verify_after_3f.sql"), ...await failed(db, "verify_after_3g.sql"), ...await failed(db, "verify_after_3h.sql")], []);
  await db.exec("update public.automation_settings set source_channel_ids = '{C0OTHER001}'");
  await assert.rejects(db.exec(sql("down_3h_rollback.sql")), /other channels are chosen/);
  await db.exec("rollback; update public.automation_settings set source_channel_ids = '{C04RK5MMX18}'");
  await db.exec(sql("down_3h_rollback.sql")); await db.exec(sql("down_3g_rollback.sql"));
  assert.deepEqual(await failed(db, "verify_after_3f.sql"), []);
  await db.exec(sql("20261229000003g_names_and_rewrites.sql")); await db.exec(sql("20261229000003h_channel_setup.sql"));
  assert.deepEqual(await failed(db, "verify_after_3h.sql"), []);
});
