// TEST-ONLY harness: an in-process Postgres (PGlite) with just enough of Supabase's auth/storage/roles stubbed
// to run the project's real migrations. It never connects to any real database or network.
import fs from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const root = new URL("../../../supabase/", import.meta.url);
const read = (rel) => fs.readFileSync(new URL(rel, root), "utf8");

const STUBS = `
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth; create schema storage;
create table auth.users (id uuid primary key default gen_random_uuid(), email text);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid);
alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language sql as $$ select string_to_array(name, '/') $$;
grant usage on schema public, auth, storage to anon, authenticated, service_role;
grant select on all tables in schema storage to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
`;

export const MIGRATIONS = {
  m1: "migrations/20261215000001_core_schema.sql",
  m2: "migrations/20261215000002_security_rls_storage.sql",
  p3a: "proposed/20261216000003a_digest_ingestion_additive.sql",
  p3b: "proposed/20261216000003b_content_invalidation_and_rollback.sql",
  p3c: "proposed/20261216000003c_drop_redundant_channel_columns.sql",
  p3d: "proposed/20261221000003d_automation_outbox.sql",
  p3e: "proposed/20261222000003e_clarifications_and_revisions.sql",
  p3f: "proposed/20261223000003f_attestations_gates_reconciliation.sql",
  p3g: "proposed/20261224000003g_consent_binding_and_reconcile_controls.sql",
  p3j: "proposed/20261228000003j_review_buttons_and_loopholes.sql",
  p3k: "proposed/20261229000003k_names_and_rewrites.sql",
  p3l: "proposed/20261229000003l_channel_setup.sql",
};

/** Fresh database with migrations 1 and 2 (the LIVE state), plus any proposed ones asked for. */
export async function freshDb(upTo = ["m1", "m2"], { sample = false } = {}) {
  const db = new PGlite();
  await db.exec(STUBS);
  for (const k of upTo) await db.exec(read(MIGRATIONS[k]));
  if (sample) await enableSampleEnvironment(db);
  return db;
}

/** Run one statement as a role, optionally as a signed-in user (sets auth.uid()). Always resets afterwards. */
export async function as(db, role, userId, fn) {
  await db.exec(`set role ${role}`);
  if (userId) await db.exec(`select set_config('request.jwt.claim.sub','${userId}',false)`);
  try { return await fn(db); }
  finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false)`); }
}

export async function addAdmin(db, { role = "admin", slack = null, name = "Test Admin" } = {}) {
  const u = await db.query("insert into auth.users (email) values ($1) returning id", [`${name.replace(/\W/g, "").toLowerCase()}${Math.random().toString(16).slice(2, 6)}@example.test`]);
  const a = await db.query("insert into public.admin_users (auth_user_id,name,email,role,slack_user_id) values ($1,$2,$3,$4,$5) returning id,auth_user_id", [u.rows[0].id, name, `${u.rows[0].id}@example.test`, role, slack]);
  return { adminId: a.rows[0].id, userId: a.rows[0].auth_user_id };
}

/**
 * Sample-data policy (Phase 5): every synthetic edition fixture uses a SAMPLE year (2090 to 2100, the database's upper limit) and runs in a
 * non-production database. This switches a PGlite database to the 'local' environment, which the owner/migration role may do. The
 * only fixtures allowed below 2090 are the protected real slugs (december-2026, january-2027) used to test their protection, and
 * the publish-path tests, because the database refuses to publish a sample edition (see tests/fixture-policy).
 */
export async function enableSampleEnvironment(db) {
  await db.exec("update public.automation_settings set environment = 'local' where id = 1");
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
/** The n-th unique sample edition slot: years 2090 to 2100 (11 years) times 12 months, so a test can create up to 132 distinct sample editions. */
export function sampleSlot(n) {
  const year = 2090 + (n % 11), mo = 1 + (Math.floor(n / 11) % 12), mm = String(mo).padStart(2, "0");
  return { year, mo, mm, name: MONTHS[mo - 1], slug: `${MONTHS[mo - 1]}-${year}` };
}
