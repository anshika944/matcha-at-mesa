// The dashboard's publish action against the combined 3a+3b+3d+3e+3f database (PGlite, local only): with 3f the app publishes through the
// database function publish_edition(), the database gate can refuse it, and a refused publish leaves no event behind.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { addAdmin } from "../../db-testing/harness.mjs";
import { createIsolatedProductionDb } from "../../db-testing/isolation.mjs";
import { pgliteSupabase } from "../../db-testing/pglite-supabase.mjs";
import * as svc from "../../workflow/service.ts";

process.env.FEATURE_APPROVALS = "1"; process.env.FEATURE_PUBLISHING = "1";
const ANSHIKA = "U0C3CJ4NT52";
const opened = [];
afterEach(async () => { for (const d of opened.splice(0)) await d.closeIsolated(); });   // destroys the database and fails the test if anything external was attempted

test("publishEdition uses publish_edition(): refused while the database gate is off (no event), works once the service role enables it, records one event", async () => {
  // Real year (2044) on purpose: a sample edition can never be published. Disposable, in-memory, production-equivalent, network blocked.
  const db = await createIsolatedProductionDb(["m1", "m2", "p3a", "p3b", "p3d", "p3e", "p3f"]);
  opened.push(db);
  const a = await addAdmin(db, { role: "admin", slack: ANSHIKA, name: "Anshika" });
  const sb = pgliteSupabase(db, { role: "authenticated", userId: a.userId });
  const admin = { id: a.adminId, name: "Anshika", email: "a@example.test", role: "admin", slack_user_id: ANSHIKA };
  const slug = "march-2044";
  await db.exec(`insert into public.newsletter_editions (title, slug, month, year, status) values ('T','${slug}',3,2044,'draft')`);
  await db.exec(`insert into public.newsletter_stories (edition_id, section_id, story_type, headline, source_type, editorial_status, display_order)
                 select e.id, s.id, 'news', 'A synthetic story', 'admin', 'approved', 1 from public.newsletter_editions e join public.newsletter_sections s on s.edition_id=e.id and s.section_key='news' where e.slug='${slug}'`);
  // approvals are disabled in the database: the dashboard decision is refused by the database, not only by the flag
  const refusedApproval = await svc.decideEdition(sb, admin, slug, "approved", "");
  assert.equal(refusedApproval.ok, false);
  await db.exec("update public.automation_settings set approvals_enabled = true");
  assert.equal((await svc.decideEdition(sb, admin, slug, "approved", "")).ok, true);
  assert.equal((await db.query(`select status from public.newsletter_editions where slug='${slug}'`)).rows[0].status, "approved");
  // publishing gate OFF in the database although the application flag is on
  const off = await svc.publishEdition(sb, admin, slug, slug);
  assert.equal(off.ok, false);
  assert.match(off.error, /publishing is disabled in the database/);
  assert.equal((await db.query("select count(*)::int c from public.publish_events")).rows[0].c, 0);
  assert.equal((await db.query(`select status from public.newsletter_editions where slug='${slug}'`)).rows[0].status, "approved");
  await db.exec("update public.automation_settings set publishing_enabled = true");
  const on = await svc.publishEdition(sb, admin, slug, slug);
  assert.equal(on.ok, true, on.error);
  assert.equal((await db.query(`select status from public.newsletter_editions where slug='${slug}'`)).rows[0].status, "published");
  const ev = (await db.query("select action, admin_id from public.publish_events")).rows;
  assert.deepEqual(ev.map((r) => ({ ...r })), [{ action: "publish", admin_id: a.adminId }]);
});
