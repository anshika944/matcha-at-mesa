// The post-migration verification SQL (supabase/proposed/verify_after_*.sql) must itself be correct:
// all checks pass on a correctly migrated database, and fail on one that is NOT migrated or was tampered with.
import test from "node:test"; import assert from "node:assert/strict"; import fs from "node:fs";
import { freshDb, MIGRATIONS } from "../harness.mjs";
const sql = (f) => fs.readFileSync(new URL(`../../../../supabase/proposed/${f}`, import.meta.url), "utf8");
const run = async (db, f) => (await db.query(sql(f))).rows;
const seed = (db) => db.exec(`
  insert into public.newsletter_editions (title, slug, month, year, status) values ('Dec','december-2026',12,2026,'draft');
  insert into public.newsletter_stories (edition_id, section_id, story_type, headline, source_type, editorial_status, display_order)
    select e.id, s.id, 'news', 'S'||g, 'seed','approved', g from public.newsletter_editions e join public.newsletter_sections s on s.edition_id=e.id and s.section_key='news', generate_series(1,10) g where e.slug='december-2026';`);
const REAL_SETTINGS = `insert into public.slack_channels (slack_channel_id, name) values ('C04RK5MMX18','general_mesa_squad'),('C0CN3CL9Y1Z','newsletter-pg') on conflict do nothing;`;

test("verify_after_3a/3b/3c all pass after the real migrations in order, and 3a/3b checks catch a missing migration", async () => {
  const db = await freshDb(["m1", "m2"]);
  await db.exec(REAL_SETTINGS); await seed(db);
  await db.exec(fs.readFileSync(new URL(`../../../../supabase/${MIGRATIONS.p3a}`, import.meta.url), "utf8"));
  const a = await run(db, "verify_after_3a.sql"); assert.deepEqual(a.filter((r) => r.ok !== true), [], "3a checks");
  // 3b checks must FAIL before 3b is applied
  assert.ok((await run(db, "verify_after_3b.sql")).some((r) => r.ok !== true), "3b checks detect that 3b is missing");
  await db.exec(fs.readFileSync(new URL(`../../../../supabase/${MIGRATIONS.p3b}`, import.meta.url), "utf8"));
  assert.deepEqual((await run(db, "verify_after_3b.sql")).filter((r) => r.ok !== true), [], "3b checks");
  assert.ok((await run(db, "verify_after_3c.sql")).some((r) => r.ok !== true), "3c checks detect columns still present");
  await db.exec(fs.readFileSync(new URL(`../../../../supabase/${MIGRATIONS.p3c}`, import.meta.url), "utf8"));
  assert.deepEqual((await run(db, "verify_after_3c.sql")).filter((r) => r.ok !== true), [], "3c checks");
});
test("verify_after_3a detects tampering (anon granted execute on a service-role function)", async () => {
  const db = await freshDb(["m1", "m2", "p3a"]);
  await db.exec(REAL_SETTINGS); await seed(db);
  await db.exec("grant execute on function public.ingest_digest(jsonb) to anon");
  const bad = (await run(db, "verify_after_3a.sql")).filter((r) => r.ok !== true).map((r) => r.check);
  assert.ok(bad.some((c) => /CANNOT execute/.test(c)), JSON.stringify(bad));
});
