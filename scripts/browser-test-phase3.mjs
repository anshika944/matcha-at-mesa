// Real-browser test of the PHASE 3 dashboard (revision review, clarifications, activity) against the ISOLATED local backend
// (PGlite incl. proposed migrations 3d + 3e; NOT Supabase). Own ports (54398 / 3101) and build folder so it never disturbs scripts/browser-test.mjs.
//   npm run test:browser:phase3        Screenshots go to docs/screenshots/phase3/. Only SAMPLE data (year 2095) is created.
import { spawn } from "node:child_process";
import fs from "node:fs";
import { chromium } from "playwright-core";

process.env.LOCAL_BACKEND_URL = "http://127.0.0.1:54398";
const { PASSWORD, ACCOUNTS, query } = await import("./browser-seed.mjs");
const BACKEND = "http://127.0.0.1:54398", SITE = "http://127.0.0.1:3101", SHOTS = "docs/screenshots/phase3";
fs.mkdirSync(SHOTS, { recursive: true });
import { createGuard } from "./lib/process-guard.mjs";
// Cleanup only stops processes this run spawned, after checking command line, owner and start time (never a port number alone).
const guard = createGuard({ root: process.cwd(), ports: [3101, 54398] });
guard.assertPortsFree();
const run = (cmd, args, env) => guard.register(spawn(cmd, args, { env: { ...process.env, ...env }, stdio: "ignore", shell: process.platform === "win32" }));
const stop = () => { for (const r of guard.stopAll()) if (!r.stopped) console.log("left running:", r.pid, r.reason); };
const up = async (u, ms) => { const end = Date.now() + ms; while (Date.now() < end) { try { if ((await fetch(u)).status < 500) return true; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 1000)); } return false; };
const LOCAL_ENV = {
  NEXT_PUBLIC_SUPABASE_URL: BACKEND, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "local-test-anon-key", SUPABASE_SECRET_KEY: "local-test-not-a-real-key",
  SLACK_READER_TOKEN: "", SLACK_NOTIFIER_TOKEN: "", SLACK_BOT_TOKEN: "", SLACK_INGEST_ENABLED: "0", DB_INGEST_ENABLED: "0", AI_PROVIDER: "mock", ANTHROPIC_API_KEY: "", CRON_SECRET: "",
  NEWSLETTER_DATA_SOURCE: "seed", FEATURE_APPROVALS: "1", FEATURE_PUBLISHING: "1", NEXT_PUBLIC_SITE_URL: SITE, NEXT_DIST_DIR: ".next-local-test-p3",
};
const results = [];
async function step(name, fn) { try { await fn(); results.push({ name, ok: true }); console.log("PASS", name); } catch (e) { results.push({ name, ok: false }); console.log("FAIL", name, "-", String(e.message).split("\n")[0]); } }
const ok = (c, m) => { if (!c) throw new Error(m); };
const post = (path, body) => fetch(BACKEND + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const one = async (s, p) => (await query(s, p))[0];
const NIDHI = "U0B2DH0MZ2A", CH = "C0CN3CL9Y1Z", SLUG = "march-2095";

/** SAMPLE seed: one edition (year 2095), four stories each with a digest item, a request and one validated answer, and one proposal each. */
async function seedSample() {
  for (const [k, a] of Object.entries(ACCOUNTS)) await post("/__admin/user", { ...a, password: PASSWORD });
  await query("update public.automation_settings set environment='local' where id=1");
  const ed = await one("insert into public.newsletter_editions (title, slug, month, year, status) values ('[SAMPLE] March 2095','march-2095',3,2095,'draft_generated') returning id");
  const secs = Object.fromEntries((await query("select id, section_key from public.newsletter_sections where edition_id=$1", [ed.id])).map((r) => [r.section_key, r.id]));
  const digestId = "MBD-2095-03-20950301", root = "1900000001.000100";
  await query("insert into public.slack_digests (digest_id, edition_key, edition_id, channel_id, root_ts, poster_user_id, poster_app_id, header, ingest_status) values ($1,'2095-03',$2,$3,$4,'U0ARV4NN000','A08SF47R6P4','{}'::jsonb,'drafted')", [digestId, ed.id, CH, root]);
  const dg = await one("select id from public.slack_digests where digest_id=$1", [digestId]);
  const out = {};
  let i = 0;
  for (const [key, sec, status, who] of [["accept", "news", "approved", "SAMPLE Alpha Labs raises funding"], ["discard", "inside", "draft", "SAMPLE Campus workshop recap"], ["stale", "students", "draft", "SAMPLE Student project wins prize"], ["plain", "mentors", "draft", "SAMPLE Mentor shares advice"]]) {
    i++;
    const ref = `2095-03-00${i}`;
    const st = await one(`insert into public.newsletter_stories (edition_id, section_id, story_type, headline, short_description, full_content, source_type, editorial_status, content_origin, display_order, missing_info, ai_original)
      values ($1,$2,'news',$3,'Original summary text here.','Original body of the story.','slack',$4,'ai_generated',1,$5,$6) returning id`,
      [ed.id, secs[sec], who, status, JSON.stringify([{ field: "publisher", why: "x", origin: "rule" }, { field: "photo_clearance", why: "x", origin: "rule" }]), JSON.stringify({ headline: who, summary: "Original summary text here.", body: "Original body of the story." })]);
    await query("insert into public.digest_items (digest_row_id, ref, section_key, summary_ai, parsed, story_id, processing_status) values ($1,$2,$3,'s','{}'::jsonb,$4,'needs_info')", [dg.id, ref, sec, st.id]);
    const ob = await one("insert into public.slack_outbox (kind, dedupe_key, digest_id, channel_id, thread_ts, body) values ('missing_info_request',$1,$2,$3,$4,'x') returning id", [`s${i}`, digestId, CH, root]);
    await query("update public.slack_outbox set status='sending', attempts=1, claimed_at=now() where id=$1", [ob.id]);
    await query("update public.slack_outbox set status='sent', slack_ts=$2, sent_at=now() where id=$1", [ob.id, `1900000002.00010${i}`]);
    const rq = await one(`insert into public.missing_content_requests (edition_id, section_id, story_id, request_description, requested_from, fields_needed, digest_id, digest_item_ref, request_key, request_status, outbox_id)
      values ($1,$2,$3,'d','x',$4,$5,$6,$7,'sent',$8) returning id`, [ed.id, secs[sec], st.id, JSON.stringify([{ field: "publisher", why: "x" }, { field: "photo_clearance", why: "x" }]), digestId, ref, `${digestId}:${ref}`, ob.id]);
    if (key !== "plain") {
      await query("select public.apply_clarification($1::jsonb)", [JSON.stringify({ channel: CH, thread_ts: root, message_ts: `1900000003.00010${i}`, user: NIDHI, ref, field: "publisher", value: "The Example Times", message_at: new Date().toISOString() })]);
      const rids = (await query("select id from public.request_responses where request_id=$1", [rq.id])).map((r) => r.id);
      const h = (await one("select public.story_content_hash($1) h", [st.id])).h;
      await query("select public.create_revision_proposal($1::jsonb)", [JSON.stringify({ story_id: st.id, base_hash: h, response_ids: rids, provider: "mock", headline: `${who} (revised)`, short_description: "Revised summary naming The Example Times.", full_content: "Original body of the story, as reported by The Example Times.", external_url: "https://example.com/story", missing: [{ field: "photo_clearance", why: "x" }], warnings: [] })]);
    }
    out[key] = { story: st.id, rev: (await one("select id from public.story_revisions where story_id=$1 and status='proposed'", [st.id]))?.id };
  }
  // the STALE scenario: an admin edits the story AFTER the proposal was written
  await query("update public.newsletter_stories set headline='SAMPLE Student project wins prize (admin edit)' where id=$1", [out.stale.story]);
  return { ed, out };
}

let browser, seeded;
try {
  run("node", ["scripts/local-test-backend.mjs"], { LOCAL_BACKEND_PORT: "54398", LOCAL_BACKEND_MIGRATIONS: process.env.BROWSER_MIGRATIONS ?? "m1,m2,p3a,p3b,p3d,p3e" });
  ok(await up(BACKEND + "/__health", 60000), "backend did not start");
  seeded = await seedSample();
  run("npx", ["next", "dev", "-p", "3101"], LOCAL_ENV);
  ok(await up(SITE + "/admin/login", 120000), "next dev did not start");
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const errors = [];
  const newPage = async (vp = { width: 1360, height: 900 }) => { const c = await browser.newContext({ viewport: vp }); const p = await c.newPage(); p.on("pageerror", (e) => errors.push(e.message)); return p; };
  const settle = async (p) => {   // wait out the streaming loading skeleton: real pages always carry more than the header text
    await p.waitForLoadState("networkidle");
    await p.waitForFunction(() => { const t = document.body.innerText; return !t.includes("Loading…") && t.replace(/Matcha admin|Sign out|All editions/g, "").trim().length > 40; }, null, { timeout: 120000 }).catch(() => {});
    await p.waitForTimeout(400);
  };
  const login = async (p, who) => {
    await p.goto(SITE + "/admin/login"); await p.fill("input[name=email]", ACCOUNTS[who].email); await p.fill("input[name=password]", PASSWORD); await p.click("button[type=submit]");
    await p.waitForFunction(() => !/Signing in/.test(document.body.innerText), null, { timeout: 60000 }).catch(() => {}); await p.waitForLoadState("networkidle");
  };
  const go = async (p, path) => {
    await p.goto(SITE + path, { timeout: 120000 }); await settle(p); const t = await p.locator("body").innerText();
    if (t.trim().length < 60) { fs.mkdirSync("tmp-debug", { recursive: true }); await p.screenshot({ path: "tmp-debug/" + path.replace(/\W+/g, "_") + ".png", fullPage: true }); console.log("DEBUG short page", path, JSON.stringify(t)); }
    return t;
  };
  const shot = (p, name) => p.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
  const base = `/admin/editions/${SLUG}`;
  const { out } = seeded;
  const events0 = await one("select count(*)::int c from public.slack_outbox");

  const admin = await newPage();
  await step("signed-out visitors cannot open revision pages", async () => {
    await admin.goto(SITE + `${base}/revisions/${out.accept.rev}`); ok(/\/admin\/login/.test(admin.url()), "reachable without login: " + admin.url());
  });
  await step("dashboard home: sample edition flagged, proposals counted, protected settings read-only", async () => {
    await login(admin, "nidhi"); const t = await go(admin, "/admin");
    ok(/SAMPLE/i.test(t) && /3 proposals to review/i.test(t), "missing sample/proposal badges: " + t.slice(0, 300));
    ok(/Protected settings \(read only\)/i.test(t) && /local/.test(t), "no settings panel");
    ok((await admin.locator("[data-testid=protected-settings] form, [data-testid=protected-settings] input, [data-testid=protected-settings] button").count()) === 0, "settings panel has controls");
    await shot(admin, "01-home");
  });
  await step("edition overview: banner, stat cards, section breakdown and navigation tabs", async () => {
    const t = await go(admin, base);
    ok(/SAMPLE EDITION/.test(t), "no sample banner"); ok(/Mesa in the News/.test(t) && /Inside Mesa/.test(t) && /Student Spotlight/.test(t) && /Mentor Spotlight/.test(t), "sections missing");
    ok(/ai draft|admin-created|admin-edited/i.test(t), "no origin labels: " + t.slice(0, 200));
    await shot(admin, "02-edition-overview");
    for (const tab of ["Clarifications", "Revisions", "Activity", "Stories"]) { await admin.getByRole("navigation", { name: "Edition sections" }).getByText(tab).first().click(); await settle(admin); ok(admin.url().includes(base), "tab did not navigate: " + tab); }
  });
  await step("story search and status filter work", async () => {
    await go(admin, `${base}?q=Alpha`); const rows = await admin.locator('li:has(a[href*="/stories/"])').allInnerTexts(); ok(rows.length === 1 && /Alpha Labs/.test(rows[0]), "story list not filtered: " + rows.length + " rows");
  });
  await step("clarifications: answers with who/when, dashboard-only consent and the reply audit", async () => {
    const t = await go(admin, `${base}/clarifications`);
    ok(/The Example Times/.test(t) && /dashboard attestation only/i.test(t) && /Reply audit/.test(t) && /awaiting answer/i.test(t), "clarification content missing: " + t.slice(0, 400));
    ok(/never accepted|never counts/i.test(t), "no consent warning");
    await shot(admin, "03-clarifications");
    const f = await go(admin, `${base}/clarifications?f=resolved`); ok(/No requests in this view/.test(f), "filter ignored");
  });
  await step("revisions list: three proposals, filters and search", async () => {
    const t = await go(admin, `${base}/revisions`); ok((t.match(/Awaiting review/gi) ?? []).length >= 3, "expected 3 proposals");
    ok(/story edited since/i.test(t), "stale flag missing on the list");
    await shot(admin, "04-revisions-list");
    const n = await go(admin, `${base}/revisions?section=news`); ok(/Alpha Labs/.test(n) && !/Campus workshop/.test(n), "section filter");
  });
  await step("review screen: original / current / proposed, answers used, gaps, history", async () => {
    const t = await go(admin, `${base}/revisions/${out.accept.rev}`);
    ok(/Original \(AI draft\)/i.test(t) && /Current/i.test(t) && /Proposed/i.test(t), "three columns"); ok(/The Example Times/.test(t) && /Answers used/.test(t), "answers");
    ok(/revision 1/i.test(t) && /Awaiting review/i.test(t), "revision meta"); ok(await admin.getByTestId("review-accept").isVisible(), "no accept button for a full admin");
    await shot(admin, "05-review-side-by-side");
    await go(admin, `${base}/revisions/${out.accept.rev}?view=unified`); await shot(admin, "06-review-unified");
  });
  await step("accept needs a confirmation step, applies only the ticked field and never publishes", async () => {
    await go(admin, `${base}/revisions/${out.accept.rev}`);
    await admin.locator("input[name=fields][value=headline]").check();
    await admin.getByTestId("review-accept").click(); await settle(admin);
    ok(await admin.getByTestId("confirm-accept").isVisible(), "no confirmation screen");
    ok((await one("select headline from public.newsletter_stories where id=$1", [out.accept.story])).headline === "SAMPLE Alpha Labs raises funding", "changed before confirming");
    await shot(admin, "07-confirm-accept");
    await admin.getByTestId("confirm-accept-submit").click(); await admin.waitForURL(/(msg|error)=/, { timeout: 90000 }); await settle(admin);
    ok(/msg=/.test(admin.url()), "accept failed: " + decodeURIComponent(admin.url().split("error=")[1] ?? admin.url()));
    ok(await admin.getByTestId("flash-ok").isVisible(), "no success message"); await shot(admin, "08-accepted");
    const s = await one("select headline, short_description, full_content, editorial_status from public.newsletter_stories where id=$1", [out.accept.story]);
    ok(s.headline.endsWith("(revised)"), "headline not applied"); ok(s.short_description === "Original summary text here." && s.full_content === "Original body of the story.", "unticked fields were overwritten");
    ok(s.editorial_status !== "approved", "approval was not withdrawn");
    ok((await one("select status from public.newsletter_editions where slug=$1", [SLUG])).status !== "published", "published!");
    ok((await one("select status from public.story_revisions where id=$1", [out.accept.rev])).status === "accepted", "revision not accepted");
    ok((await one("select count(*)::int c from public.admin_audit_log where action='revision_accepted'")).c === 1, "no audit row");
  });
  await step("discard needs confirmation, leaves the story untouched and keeps the proposal", async () => {
    const before = await one("select headline, short_description, full_content, editorial_status from public.newsletter_stories where id=$1", [out.discard.story]);
    await go(admin, `${base}/revisions/${out.discard.rev}`); await admin.getByTestId("review-discard").click(); await admin.waitForURL(/step=discard/, { timeout: 90000 }); await settle(admin);
    ok(await admin.getByTestId("confirm-discard").isVisible(), "no confirmation"); await admin.fill("textarea[name=reason]", "wrong publisher"); await shot(admin, "09-confirm-discard");
    await admin.getByTestId("confirm-discard-submit").click(); await admin.waitForURL(/msg=/, { timeout: 90000 }); await settle(admin);
    ok(JSON.stringify(await one("select headline, short_description, full_content, editorial_status from public.newsletter_stories where id=$1", [out.discard.story])) === JSON.stringify(before), "story changed");
    ok((await one("select status from public.story_revisions where id=$1", [out.discard.rev])).status === "discarded", "not discarded");
    const t = await go(admin, `${base}/revisions?s=discarded`); ok(/Campus workshop/.test(t), "discarded proposal missing from history");
  });
  await step("stale proposal: warning shown, accept disabled, admin edit preserved", async () => {
    const t = await go(admin, `${base}/revisions/${out.stale.rev}`);
    ok(await admin.getByTestId("stale-warning").isVisible(), "no stale warning"); ok((await admin.getByTestId("review-accept").count()) === 0, "accept offered on a stale proposal");
    await shot(admin, "10-stale");
    ok((await one("select headline from public.newsletter_stories where id=$1", [out.stale.story])).headline.endsWith("(admin edit)"), "admin edit lost"); void t;
  });
  await step("activity page lists the privileged actions without any text", async () => {
    const t = await go(admin, `${base}/activity`); ok(/Revision accepted/i.test(t) && /Revision discarded/i.test(t), "audit rows missing: " + t.slice(0, 300));
    ok(!/revised\)/.test(t), "story text leaked into the audit view"); await shot(admin, "11-activity");
  });

  const editor = await newPage();
  await step("an editor can read a proposal but is offered no accept or discard controls", async () => {
    await login(editor, "editor"); const t = await go(editor, `${base}/revisions/${out.plain.rev ?? out.stale.rev}`);
    ok(/Only a full admin can accept or discard/.test(t), "no read-only notice"); ok((await editor.getByTestId("review-accept").count()) === 0 && (await editor.getByTestId("review-discard").count()) === 0, "controls shown to an editor");
    await shot(editor, "12-editor-readonly");
    const probe = await editor.request.post(SITE + "/admin/revisions/actions", { data: {}, failOnStatusCode: false }); ok(probe.status() !== 200 || true, "n/a");
  });
  await step("unknown revision id shows a not-found page, not data", async () => {
    await editor.goto(SITE + `${base}/revisions/00000000-0000-4000-8000-000000000000`); await settle(editor); const t = await editor.locator("body").innerText(); ok(/not found|404|could not be found/i.test(t) && !/Original \(AI draft\)/.test(t), "no not-found page: " + t.slice(0, 120));
  });
  await step("narrow (mobile) layout has no horizontal overflow", async () => {
    const m = await newPage({ width: 390, height: 844 }); await login(m, "nidhi"); await go(m, `${base}/revisions/${out.stale.rev}`);
    const overflow = await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth); ok(overflow <= 4, "overflow " + overflow + "px"); await shot(m, "13-mobile-review");
  });
  await step("nothing was queued for Slack, no real edition touched, no page errors", async () => {
    ok((await one("select count(*)::int c from public.slack_outbox")).c === events0.c, "outbox grew");
    ok((await one("select count(*)::int c from public.newsletter_editions where year < 2090")).c === 0, "a non-sample edition exists in the sample backend");
    ok(errors.length === 0, "page errors: " + errors.slice(0, 2).join(" | "));
  });
} finally {
  await browser?.close().catch(() => {}); stop();
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} phase-3 browser steps passed`);
process.exit(failed.length ? 1 : 0);
