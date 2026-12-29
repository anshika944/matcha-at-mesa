// ROLLBACK test (disposable PGlite only; never touches Supabase). Applies 3a+3b+3c on top of the live schema (1+2),
// runs supabase/proposed/down_3a_3b_3c_rollback.sql, then proves the schema is back to the live shape and that
// unrelated data (a December-2026-like seed edition) is byte-identical.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { freshDb } from "../harness.mjs";

const DOWN = fs.readFileSync(new URL("../../../../supabase/proposed/down_3a_3b_3c_rollback.sql", import.meta.url), "utf8");

/** Structural fingerprint of the public schema: columns, constraints (by definition), indexes, triggers, functions, policies, RLS flags. */
async function schema(db) {
  const q = async (sql) => (await db.query(sql)).rows.map((r) => Object.values(r).join("|"));
  return {
    columns: await q(`select table_name, column_name, data_type, is_nullable, coalesce(column_default,'') from information_schema.columns where table_schema='public' order by 1,2`),
    constraints: await q(`select conrelid::regclass::text, contype, pg_get_constraintdef(oid) from pg_constraint where connamespace='public'::regnamespace and contype in ('c','u','f','p') order by 1,2,3`),
    indexes: await q(`select tablename, regexp_replace(indexdef, 'INDEX \\S+ ', 'INDEX ') from pg_indexes where schemaname='public' order by 1,2`),
    triggers: await q(`select tgrelid::regclass::text, tgname from pg_trigger where not tgisinternal order by 1,2`),
    functions: await q(`select proname, md5(prosrc), prosecdef from pg_proc where pronamespace='public'::regnamespace order by 1,2`),
    policies: await q(`select tablename, policyname, cmd, coalesce(qual,''), coalesce(with_check,'') from pg_policies where schemaname='public' order by 1,2`),
    rls: await q(`select relname, relrowsecurity from pg_class where relnamespace='public'::regnamespace and relkind='r' order by 1`),
  };
}

async function seedUnrelated(db) {
  await db.exec(`
    insert into public.newsletter_editions (title, slug, month, year, status) values ('Matcha at Mesa — December 2026','december-2026',12,2026,'draft');
    insert into public.newsletter_stories (edition_id, section_id, story_type, headline, source_type, editorial_status, display_order)
      select e.id, s.id, 'news', 'Seed story ' || g, 'seed', 'approved', g
      from public.newsletter_editions e join public.newsletter_sections s on s.edition_id = e.id and s.section_key = 'news', generate_series(1,3) g
      where e.slug = 'december-2026';
    insert into public.missing_content_requests (edition_id, request_status, requested_from, request_description)
      select id, 'pending', 'someone', 'need a photo' from public.newsletter_editions where slug='december-2026';`);
}
const december = async (db) => JSON.stringify((await db.query(`
  select (select to_jsonb(e) - 'content_version' - 'content_changed_at' - 'approved_via_slack_user' from public.newsletter_editions e where slug='december-2026') as ed,
         (select coalesce(jsonb_agg(to_jsonb(s) order by s.display_order), '[]') from public.newsletter_stories s join public.newsletter_editions e on e.id=s.edition_id where e.slug='december-2026') as stories,
         (select coalesce(jsonb_agg(to_jsonb(s) order by s.section_key), '[]') from public.newsletter_sections s join public.newsletter_editions e on e.id=s.edition_id where e.slug='december-2026') as sections`)).rows[0]);

test("rollback script restores the live (migration 1+2) schema exactly and leaves unrelated data untouched", async () => {
  // Reference: the live shape, built from migrations 1+2 only.
  const live = await freshDb(["m1", "m2"]);
  const want = await schema(live);

  const db = await freshDb(["m1", "m2"]);
  await seedUnrelated(db);
  const before = await december(db);
  assert.ok(before.includes("Seed story 3"));
  const settingsBefore = JSON.stringify((await db.query("select request_channel_id, approval_channel_id from public.automation_settings")).rows);

  const { MIGRATIONS } = await import("../harness.mjs");
  for (const k of ["p3a", "p3b", "p3c"]) await db.exec(fs.readFileSync(new URL(`../../../../supabase/${MIGRATIONS[k]}`, import.meta.url), "utf8"));
  const migrated = await schema(db);
  assert.notDeepEqual(migrated.columns, want.columns, "sanity: migrations changed the schema");
  assert.notEqual(await december(db), "", "sanity");

  await db.exec(DOWN);

  const got = await schema(db);
  for (const k of Object.keys(want)) assert.deepEqual(got[k], want[k], `schema part '${k}' differs after rollback`);
  assert.equal(await december(db), before, "December seed edition, sections and stories are identical after migrate + rollback");
  assert.equal(JSON.stringify((await db.query("select request_channel_id, approval_channel_id from public.automation_settings")).rows), settingsBefore);
  const s = (await db.query("select admin_slack_ids from public.automation_settings where id=1")).rows[0];
  assert.deepEqual(s.admin_slack_ids, []);
});

test("rollback of 3a refuses (and changes nothing) once Slack-only approvals exist", async () => {
  const db = await freshDb(["m1", "m2", "p3a", "p3b"]);
  await db.exec(`insert into public.newsletter_editions (title, slug, month, year, status) values ('T','may-2094',5,2094,'draft')`);
  await db.exec(`insert into public.story_approvals (edition_id, action, channel, slack_message_ts, slack_user_id, slack_channel_id, slack_thread_ts, expires_at)
                 select id,'approved','slack','1.1','U0B2DH0MZ2A','C0CN3CL9Y1Z','1.0', now()+interval '1 day' from public.newsletter_editions where slug='may-2094'`);
  await assert.rejects(() => db.exec(DOWN));
  await db.exec("rollback").catch(() => {});
  assert.equal((await db.query("select count(*)::int n from public.story_approvals")).rows[0].n, 1, "approval history is preserved");
  assert.equal((await db.query("select to_regclass('public.slack_digests') is not null as t")).rows[0].t, true, "3a objects still present");
});

// ── M10: rollback safety with dependent data ──────────────────────────────────────────────────────────────────────
const sqlp = (f) => fs.readFileSync(new URL(`../../../../supabase/proposed/${f}`, import.meta.url), "utf8");
const seedResolved = async (db) => {
  await db.exec(`insert into public.newsletter_editions (title, slug, month, year, status) values ('T','may-2094',5,2094,'draft');
    insert into public.missing_content_requests (edition_id, request_status, requested_from, request_description)
      select id, 'pending', 'someone', 'need a photo' from public.newsletter_editions where slug='may-2094';
    update public.missing_content_requests set request_status = 'resolved', resolved_at = now(), resolution_note = 'done by hand';`);
};

test("M10: rollback of 3a no longer dies on resolved requests; it needs a backup confirmation, keeps them and restores the old list", async () => {
  const db = await freshDb(["m1", "m2", "p3a", "p3b"]);
  await seedResolved(db);
  await assert.rejects(() => db.exec(DOWN), /take a backup/);
  await db.exec("rollback").catch(() => {});
  assert.equal((await db.query("select request_status s from public.missing_content_requests")).rows[0].s, "resolved", "nothing changed by the refusal");
  await db.exec("set app.confirm_backup = 'yes'");
  await db.exec(DOWN);
  assert.equal((await db.query("select request_status s from public.missing_content_requests")).rows[0].s, "responded");
  const b = (await db.query("select request_status, resolution_note from public.rollback_resolved_requests_backup")).rows;
  assert.deepEqual(b, [{ request_status: "resolved", resolution_note: "done by hand" }], "the original status and note are kept");
  await assert.rejects(() => db.exec("insert into public.missing_content_requests (edition_id, request_status, requested_from, request_description) select id,'resolved','x','y' from public.newsletter_editions"), /check/i);
});

test("M10: rollback of 3a refuses while 3d, 3e, 3f or 3g is still applied, and names the order", async () => {
  const db = await freshDb(["m1", "m2", "p3a", "p3b", "p3d"], { sample: true });
  await assert.rejects(() => db.exec(DOWN), /roll those back first, newest first/);
  await db.exec("rollback").catch(() => {});
  assert.equal((await db.query("select to_regclass('public.slack_digests') is not null t")).rows[0].t, true, "3a objects untouched");
});

test("M10: the whole chain 3i, 3h, 3g, 3f, 3e, 3d, 3a rolls back with 3e data present and ends on the live schema", async () => {
  const live = await freshDb(["m1", "m2"]);
  const want = await schema(live);
  const db = await freshDb(["m1", "m2", "p3a", "p3b", "p3d", "p3e", "p3f", "p3g", "p3h", "p3i"], { sample: true });
  await seedResolved(db);
  await db.exec("set app.confirm_backup = 'yes'");
  for (const f of ["down_3i_rollback.sql", "down_3h_rollback.sql", "down_3g_rollback.sql", "down_3f_rollback.sql", "down_3e_rollback.sql", "down_3d_rollback.sql"]) await db.exec(sqlp(f));
  await db.exec(DOWN);
  await db.exec("drop table if exists public.rollback_resolved_requests_backup, public.rollback_3h_outbox_backup, public.rollback_3h_source_backup");
  const got = await schema(db);
  for (const k of ["columns", "constraints", "indexes", "triggers", "policies", "rls"]) assert.deepEqual(got[k], want[k], `schema part '${k}' differs after the full chain`);
});
