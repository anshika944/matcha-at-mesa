// ROLLBACK + VERIFY test for proposed migration 3d (disposable PGlite only). Proves the down script restores the exact 3a+3b schema,
// refuses to destroy sent-message history without an explicit backup confirmation, and that verify_after_3d / preflight behave.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { freshDb } from "../harness.mjs";

const sql = (f) => fs.readFileSync(new URL(`../../../../supabase/proposed/${f}`, import.meta.url), "utf8");
async function schema(db) {
  const q = async (s) => (await db.query(s)).rows.map((r) => Object.values(r).join("|"));
  return {
    columns: await q(`select table_name, column_name, data_type, is_nullable, coalesce(column_default,'') from information_schema.columns where table_schema='public' order by 1,2`),
    constraints: await q(`select conrelid::regclass::text, contype, pg_get_constraintdef(oid) from pg_constraint where connamespace='public'::regnamespace and contype in ('c','u','f','p') order by 1,2,3`),
    indexes: await q(`select tablename, regexp_replace(indexdef, 'INDEX \\S+ ', 'INDEX ') from pg_indexes where schemaname='public' order by 1,2`),
    triggers: await q(`select tgrelid::regclass::text, tgname from pg_trigger where not tgisinternal order by 1,2`),
    functions: await q(`select proname, md5(prosrc), prosecdef from pg_proc where pronamespace='public'::regnamespace order by 1,2`),
    policies: await q(`select tablename, policyname, cmd, coalesce(qual,''), coalesce(with_check,'') from pg_policies where schemaname='public' order by 1,2`),
    rls: await q(`select relname, relrowsecurity from pg_class where relnamespace='public'::regnamespace and relkind='r' order by 1`),
    grants: await q(`select table_name, grantee, privilege_type from information_schema.role_table_grants where table_schema='public' order by 1,2,3`),
  };
}
const december = async (db) => JSON.stringify((await db.query(`select (select to_jsonb(e) from public.newsletter_editions e where slug='december-2026') ed,
  (select coalesce(jsonb_agg(to_jsonb(s) order by s.display_order),'[]') from public.newsletter_stories s join public.newsletter_editions e on e.id=s.edition_id where e.slug='december-2026') st`)).rows[0]);
async function seed(db) {
  await db.exec(`alter table public.newsletter_stories disable trigger stories_lock; alter table public.newsletter_stories disable trigger stories_bump_ins;
    insert into public.newsletter_editions (title, slug, month, year, status) values ('Matcha at Mesa — December 2026','december-2026',12,2026,'draft');
    insert into public.newsletter_stories (edition_id, section_id, story_type, headline, source_type, editorial_status, display_order)
      select e.id, s.id, 'news', 'Seed '||g, 'seed','approved', g from public.newsletter_editions e join public.newsletter_sections s on s.edition_id=e.id and s.section_key='news', generate_series(1,3) g where e.slug='december-2026';
    alter table public.newsletter_stories enable trigger stories_lock; alter table public.newsletter_stories enable trigger stories_bump_ins;`);
}
const DIGEST = `insert into public.slack_digests (digest_id, edition_key, channel_id, root_ts, poster_user_id, header, ingest_status) values ('MBD-2027-01-20261221','2027-01','C0CN3CL9Y1Z','1800000001.000100','U0ARV4NN000','{}','drafted')`;

test("the down script restores the exact 3a+3b schema and leaves December untouched", async () => {
  const ref = await freshDb(["m1", "m2", "p3a", "p3b"]); const want = await schema(ref);
  const db = await freshDb(["m1", "m2", "p3a", "p3b"]); await seed(db); const before = await december(db);
  await db.exec(sql("20261221000003d_automation_outbox.sql"));
  assert.notDeepEqual((await schema(db)).columns, want.columns, "sanity: 3d changed the schema");
  await db.exec(DIGEST);
  await db.exec("insert into public.slack_outbox (kind, dedupe_key, digest_id, channel_id, thread_ts, body) values ('missing_info_request','k','MBD-2027-01-20261221','C0CN3CL9Y1Z','1800000001.000100','queued only')");
  await db.exec(sql("down_3d_rollback.sql"));
  const got = await schema(db);
  for (const k of Object.keys(want)) assert.deepEqual(got[k], want[k], `schema part '${k}' differs after rollback`);
  assert.equal(await december(db), before);
  assert.equal((await db.query("select count(*)::int c from public.slack_digests")).rows[0].c, 1, "unrelated 3a data is kept");
});

test("the down script refuses to destroy sent-message history without an explicit backup confirmation", async () => {
  const db = await freshDb(["m1", "m2", "p3a", "p3b"]); await db.exec(sql("20261221000003d_automation_outbox.sql")); await db.exec(DIGEST);
  await db.exec(`insert into public.slack_outbox (kind, dedupe_key, digest_id, channel_id, thread_ts, body) values ('missing_info_request','k','MBD-2027-01-20261221','C0CN3CL9Y1Z','1800000001.000100','b');
    update public.slack_outbox set status='sending'; update public.slack_outbox set status='sent', slack_ts='1800000002.000100', sent_at=now();`);
  await assert.rejects(db.exec(sql("down_3d_rollback.sql")), /take a backup/);
  await db.exec("rollback");     // a failed script leaves its transaction open; the SQL editor would end the session
  assert.equal((await db.query("select count(*)::int c from public.slack_outbox")).rows[0].c, 1, "nothing was dropped");
  await db.exec("set app.confirm_backup = 'yes'");
  await db.exec(sql("down_3d_rollback.sql"));
  assert.equal((await db.query("select to_regclass('public.slack_outbox') is null as gone")).rows[0].gone, true);
});

test("3d refuses to run without 3a and 3b", async () => {
  await assert.rejects((await freshDb(["m1", "m2"])).exec(sql("20261221000003d_automation_outbox.sql")), /requires 3a and 3b/);
  await assert.rejects((await freshDb(["m1", "m2", "p3a"])).exec(sql("20261221000003d_automation_outbox.sql")), /requires 3a and 3b/);
});

test("3d can be applied after 3c (the full 3a, 3b, 3c, 3d order)", async () => {
  const db = await freshDb(["m1", "m2", "p3a", "p3b", "p3c", "p3d"]);
  assert.equal((await db.query("select count(*)::int c from information_schema.columns where table_name='slack_outbox'")).rows[0].c > 5, true);
});

test("verify_after_3d: all checks pass after 3d, fail before it, and catch tampering", async () => {
  const db = await freshDb(["m1", "m2", "p3a", "p3b"]); await seed(db);
  await db.exec("alter table public.newsletter_stories disable trigger stories_lock");
  await db.exec(`insert into public.newsletter_stories (edition_id, section_id, story_type, headline, source_type, editorial_status, display_order)
    select e.id, s.id, 'news', 'S'||g, 'seed','approved', g+10 from public.newsletter_editions e join public.newsletter_sections s on s.edition_id=e.id and s.section_key='news', generate_series(1,7) g where e.slug='december-2026'`);
  await db.exec("alter table public.newsletter_stories enable trigger stories_lock");
  await assert.rejects(db.query(sql("verify_after_3d.sql")), /slack_outbox|does not exist/);       // not applied: the query itself cannot run
  await db.exec(sql("20261221000003d_automation_outbox.sql"));
  assert.deepEqual((await db.query(sql("verify_after_3d.sql"))).rows.filter((r) => r.ok !== true), []);
  await db.exec("grant execute on function public.claim_outbox(int, timestamptz) to anon");
  assert.ok((await db.query(sql("verify_after_3d.sql"))).rows.some((r) => r.ok !== true && /CANNOT execute/.test(r.check)));
});

test("preflight_3d_readonly: statements run on a 3a+3b database and report the expected values", async () => {
  const db = await freshDb(["m1", "m2", "p3a", "p3b"]);
  const stmts = sql("preflight_3d_readonly.sql").split(/;\s*\n/).map((x) => x.replace(/^(\s*--.*\n)+/g, "").trim()).filter((x) => /^select/i.test(x));
  const out = []; for (const s of stmts) out.push((await db.query(s)).rows[0]);
  assert.equal(out.length, 5);   // Phase 5 added an informational 5th statement (are the 3c columns still present?)
  assert.deepEqual(out.slice(0, 4).map((r) => Object.values(r)[0]), [true, 0, 1, 0]);
  assert.ok(["request_channel_id", "approval_channel_id"].includes(out[4].column_name), "informational check lists the old channel columns on a live-shaped database");
  await db.exec(sql("20261221000003d_automation_outbox.sql"));
  assert.ok(Number(Object.values((await db.query(stmts[1])).rows[0])[0]) > 0, "check 2 detects an already-applied 3d");
});
