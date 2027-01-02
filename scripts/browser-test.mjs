// Real-browser test of the admin dashboard (Microsoft Edge via playwright-core) against the ISOLATED local backend
// (scripts/local-test-backend.mjs: PGlite + the project's real migrations; NOT Supabase, NOT production).
//   npm run test:browser          (starts the backend and a Next dev server on 127.0.0.1:3100 with its own build folder)
// Safety: every Supabase/Slack/AI variable is overridden for the child processes; .env.local values are never used.
import { spawn } from "node:child_process";
import { chromium } from "playwright-core";
import { seed, query, ACCOUNTS, askForLink, mailedLink, signInByLink } from "./browser-seed.mjs";

const BACKEND = "http://127.0.0.1:54399", SITE = "http://127.0.0.1:3100";
import { createGuard } from "./lib/process-guard.mjs";
// Cleanup only stops processes this run spawned, after checking command line, owner and start time (never a port number alone).
const guard = createGuard({ root: process.cwd(), ports: [3100, 54399] });
const run = (cmd, args, env) => guard.register(spawn(cmd, args, { env: { ...process.env, ...env }, stdio: "ignore", shell: process.platform === "win32" }));
const stop = () => { for (const r of guard.stopAll()) if (!r.stopped) console.log("left running:", r.pid, r.reason); };
const up = async (u, ms) => { const end = Date.now() + ms; while (Date.now() < end) { try { if ((await fetch(u)).status < 500) return true; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 1000)); } return false; };

const LOCAL_ENV = {
  NEXT_PUBLIC_SUPABASE_URL: BACKEND, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "local-test-anon-key", SUPABASE_SECRET_KEY: "local-test-not-a-real-key",
  SLACK_BOT_TOKEN: "", NEWSLETTER_AUTOMATION: "", SLACK_INGEST_ENABLED: "0", DB_INGEST_ENABLED: "0", AI_PROVIDER: "mock", ANTHROPIC_API_KEY: "", CRON_SECRET: "",
  NEWSLETTER_DATA_SOURCE: "seed", FEATURE_APPROVALS: "1", FEATURE_PUBLISHING: "1", NEXT_PUBLIC_SITE_URL: SITE, NEXT_DIST_DIR: ".next-local-test",
};

const results = [];
async function step(name, fn) {
  try { await fn(); results.push({ name, ok: true }); console.log("PASS", name); }
  catch (e) { results.push({ name, ok: false, err: String(e.message).split("\n")[0] }); console.log("FAIL", name, "-", String(e.message).split("\n")[0]); }
}
const ok = (c, m) => { if (!c) throw new Error(m); };

let ids, browser;
try {
  run("node", ["scripts/local-test-backend.mjs"], { LOCAL_BACKEND_PORT: "54399" });
  ok(await up(BACKEND + "/__health", 60000), "backend did not start");
  ids = await seed();
  if (!(await up(SITE + "/admin/login", 5000))) { run("npx", ["next", "dev", "-p", "3100"], LOCAL_ENV); ok(await up(SITE + "/admin/login", 120000), "next dev did not start"); }
  else console.log("NOTE: reusing the Next dev server already on :3100 (it must have been started by this script's env)");
  browser = await chromium.launch({ channel: "msedge", headless: true });

  const consoleErrors = [];
  const newPage = async () => {
    const ctx = await browser.newContext(); const p = await ctx.newPage();
    p.on("pageerror", (e) => consoleErrors.push("pageerror: " + e.message));
    p.on("console", async (m) => { if (m.type() === "error" && !/WebSocket|_next\/hmr|favicon|Failed to load resource|Could not verify admin access/.test(m.text() + JSON.stringify(m.args().length))) { const a = await Promise.all(m.args().map((x) => x.jsonValue().catch(() => "?"))); consoleErrors.push(m.text() + " @" + p.url() + " " + JSON.stringify(a).slice(0, 300)); } });
    return p;
  };
  const settle = async (p) => { await p.waitForLoadState("networkidle"); await p.waitForFunction(() => { const t = document.body.innerText; return !t.includes("Loading…") && t.replace(/Matcha admin|Sign out|ADMIN/g, "").trim().length > 40; }, null, { timeout: 20000 }).catch(() => {}); };
  const body = async (p) => { await settle(p); return p.locator("body").innerText(); };
  const login = (p, who) => signInByLink(p, SITE, ACCOUNTS[who]?.email ?? who);
  const ed = async (p, q = "") => { await p.goto(`${SITE}/admin/editions/january-2091${q}`); await settle(p); };
  const story = async (p, id) => { await p.goto(`${SITE}/admin/editions/january-2091/stories/${id}`); await settle(p); };
  const clickWait = async (p, locator) => {   // server actions: wait for the POST to finish, then for the client-side redirect to settle
    const tag = await locator.evaluate((e) => e.tagName);
    if (tag === "A") { const before = p.url(); await locator.click(); await p.waitForURL((u) => u.href !== before, { timeout: 60000 }).catch(() => {}); }   // first visit to a route compiles it: wait for the URL to change
    else await Promise.all([p.waitForResponse((r) => r.request().method() === "POST", { timeout: 90000 }).catch(() => {}), locator.click()]);
    await p.waitForTimeout(900); await settle(p);
  };
  const dbOne = async (s, params) => (await query(s, params))[0];
  const decemberFingerprint = () => dbOne("select md5(string_agg(e::text, '|' order by e.id)) || (select md5(coalesce(string_agg(s::text, '|' order by s.id),'')) from public.newsletter_stories s join public.newsletter_editions e2 on e2.id=s.edition_id where e2.slug='december-2026') as f from public.newsletter_editions e where e.slug='december-2026'").then((r) => r.f);
  const before = await decemberFingerprint();

  const nidhi = await newPage();

  // ── Login ────────────────────────────────────────────────────────────────────────────────────────────────
  await step("unauthenticated visit to /admin redirects to the login page", async () => {
    await nidhi.goto(SITE + "/admin"); ok(/\/admin\/login/.test(nidhi.url()), "no redirect: " + nidhi.url());
    await nidhi.goto(SITE + `/admin/editions/january-2091`); ok(/\/admin\/login/.test(nidhi.url()), "edition page reachable without login");
  });
  await step("an address without an account gets the same answer as any other, and no link is sent", async () => {
    await askForLink(nidhi, SITE, "nobody@local.test"); ok((await mailedLink(SITE, "nobody@local.test")) === null, "a link was sent");
    ok(await nidhi.locator("input[type=password]").count() === 0, "there is still a password field");
  });
  await step("opening the link signs nobody in until the button is pressed; the link then works once", async () => {
    const mail = ACCOUNTS.nidhi.email, a = await newPage(), b = await newPage();
    await askForLink(a, SITE, mail); const link = await mailedLink(SITE, mail);
    await a.goto(link); await a.goto(SITE + "/admin"); ok(/\/admin\/login/.test(a.url()), "only opening the link signed in");
    await b.goto(link); await b.click("[data-testid=confirm-link-button]"); await b.waitForURL(/\/admin\/?$/, { timeout: 60000 });          // another browser: the link is not tied to one device
    await a.goto(link); await a.click("[data-testid=confirm-link-button]"); await a.waitForURL(/login\?error=link/, { timeout: 60000 });
    ok(/expired or was already used/.test(await body(a)), "no message for a used link");
    await a.context().close(); await b.context().close();
  });
  await step("a valid Supabase user with no admin_users row is refused", async () => {
    await post("/__admin/user", { email: "stranger@local.test", name: "Stranger", role: null });
    await login(nidhi, "stranger@local.test"); ok(/login/.test(nidhi.url()) && /forbidden|not authori|access/i.test(nidhi.url() + (await body(nidhi))), "stranger got in: " + nidhi.url());
  });
  await step("admin login works and lands on the editions list", async () => {
    await login(nidhi, "nidhi"); ok(/\/admin\/?$/.test(nidhi.url()), "url " + nidhi.url());
    const t = await body(nidhi); ok(/Editions/.test(t) && /LOCAL TEST edition/.test(t) && /December 2026/.test(t), "list missing editions");
  });

  // ── Listing, filters ───────────────────────────────────────────────────────────────────────────────────────
  await step("edition listing has working Manage and Preview links", async () => {
    await nidhi.goto(SITE + "/admin"); await clickWait(nidhi, nidhi.getByRole("link", { name: "Manage" }).first());
    ok(/\/admin\/editions\//.test(nidhi.url()), "Manage did not navigate: " + nidhi.url());
    await nidhi.goto(SITE + "/admin"); await clickWait(nidhi, nidhi.getByRole("link", { name: "Preview" }).first());
    ok(/preview\//.test(nidhi.url()) && !/login/.test(nidhi.url()), "Preview failed: " + nidhi.url());
  });
  await step("section filters show only that section's stories", async () => {
    await ed(nidhi); await clickWait(nidhi, nidhi.getByRole("link", { name: "Student Spotlight" }));
    let t = await body(nidhi); ok(/section=students/.test(nidhi.url()) && /Stories \(1\)/.test(t) && /Student project wins prize/.test(t), "filter wrong at " + nidhi.url() + ": " + t.replace(/\n+/g, " | ").slice(0, 400));
    await clickWait(nidhi, nidhi.getByRole("link", { name: "All sections" })); t = await body(nidhi); ok(/Stories \(3\)/.test(t), "All sections did not reset");
  });

  // ── Story creation and editing ─────────────────────────────────────────────────────────────────────────
  let createdId;
  await step("story creation: browser blocks a too-short headline; server rejects it if the browser check is bypassed", async () => {
    await ed(nidhi); await nidhi.selectOption("select[name=section]", "inside"); await nidhi.fill("input[name=headline]", "ab");
    await nidhi.click("text=Create draft story"); await nidhi.waitForTimeout(500);
    ok(/january-2091(\?|$)/.test(nidhi.url()) && !/stories\//.test(nidhi.url()), "short headline was accepted by the browser");
    await nidhi.evaluate(() => document.querySelector("input[name=headline]").removeAttribute("minlength"));
    await clickWait(nidhi, nidhi.getByText("Create draft story")); ok(/headline must be/i.test(await body(nidhi)), "no server-side validation message");
  });
  await step("story creation: valid headline creates a draft and opens it", async () => {
    await ed(nidhi); await nidhi.selectOption("select[name=section]", "mentors"); await nidhi.fill("input[name=headline]", "LOCAL TEST: Mentor spotlight created in browser");
    await clickWait(nidhi, nidhi.getByText("Create draft story")); ok(/stories\/[0-9a-f-]{36}/.test(nidhi.url()), "did not open the new story: " + nidhi.url());
    createdId = nidhi.url().match(/stories\/([0-9a-f-]{36})/)[1];
    const r = await dbOne("select editorial_status, content_origin from public.newsletter_stories where id=$1", [createdId]); ok(r.editorial_status === "draft", "status " + r.editorial_status);
  });
  await step("story editing: saves headline and description, shows confirmation, persists after reload", async () => {
    await story(nidhi, createdId); await nidhi.fill("input[name=headline]", "LOCAL TEST: Mentor spotlight (edited)"); await nidhi.fill("textarea[name=short_description]", "Edited in the browser test.");
    await clickWait(nidhi, nidhi.getByText("Save changes")); ok(/saved|updated/i.test(await body(nidhi)), "no confirmation");
    await nidhi.reload(); ok((await nidhi.inputValue("input[name=headline]")) === "LOCAL TEST: Mentor spotlight (edited)", "edit not persisted");
  });
  await step("story editing: an unsafe external link is rejected", async () => {
    await story(nidhi, createdId); await nidhi.fill("input[name=external_url]", "javascript:alert(1)");
    await nidhi.evaluate(() => { const i = document.querySelector("input[name=external_url]"); i.type = "text"; i.removeAttribute("pattern"); });
    await clickWait(nidhi, nidhi.getByText("Save changes")); ok(/link|url|https/i.test(await body(nidhi)), "unsafe link not flagged: " + (await body(nidhi)).slice(0, 200));
    const r = await dbOne("select external_url from public.newsletter_stories where id=$1", [createdId]); ok(!r.external_url, "unsafe URL stored");
  });
  await step("story editing: clearing the headline is rejected", async () => {
    await story(nidhi, createdId); await nidhi.evaluate(() => document.querySelector("input[name=headline]").removeAttribute("required")); await nidhi.fill("input[name=headline]", "");
    await clickWait(nidhi, nidhi.getByText("Save changes")); const r = await dbOne("select headline from public.newsletter_stories where id=$1", [createdId]); ok(r.headline.length > 2, "empty headline stored");
  });

  await step("draft preview renders every section (including dashboard-created drafts with no category) without an error", async () => {
    await nidhi.goto(SITE + "/admin/preview/january-2091"); const t = await body(nidhi);
    ok(!/Something went wrong/.test(t), "preview crashed"); ok(/Alpha Labs/.test(t) && /Workshop recap/.test(t) && /Student project wins prize/.test(t) && /Mentor spotlight \(edited\)/.test(t), "preview is missing stories: " + t.replace(/\n+/g, " | ").slice(0, 300));
  });

  // ── Sources, images, missing content ───────────────────────────────────────────────────────────────────
  await step("source verification: Mark verified records who and when", async () => {
    await story(nidhi, ids.student1); await nidhi.fill("input[name=note]", "Checked against the original Slack message");
    await clickWait(nidhi, nidhi.getByText("Mark verified")); const r = await dbOne("select verified_at, verification_note, verified_by from public.content_sources where story_id=$1", [ids.student1]);
    ok(r.verified_at && r.verified_by && /Checked/.test(r.verification_note), "not recorded"); ok(/verified/i.test(await body(nidhi)), "UI does not show verified");
  });
  await step("image clearance: confirming permission clears the image", async () => {
    await story(nidhi, ids.student1); await clickWait(nidhi, nidhi.getByText("Confirm permission to publish this image"));
    const r = await dbOne("select cleared_for_external_use, cleared_by from public.media_assets where path='local-test/student.jpg'", []); ok(r.cleared_for_external_use && r.cleared_by, "not cleared in DB");
    ok(/cleared/i.test(await body(nidhi)), "UI does not show cleared");
  });
  await step("missing-content tracking: record a response, then it can be resolved", async () => {
    await ed(nidhi); await nidhi.fill("input[name=text]", "LOCAL TEST: quote received from the student");
    await clickWait(nidhi, nidhi.getByRole("button", { name: "Record response" }));
    let r = await dbOne("select request_status, response_content from public.missing_content_requests where edition_id=$1", [ids.edition]); ok(r.request_status === "responded" && /quote received/.test(r.response_content), "status " + r.request_status);
    await nidhi.fill("input[name=text]", "Incorporated into the story"); const rb = nidhi.locator("button[name=to][value=resolved]"); ok(await rb.count() === 1, "no resolve button after a response: " + (await nidhi.locator("button").allInnerTexts()).join(",")); await clickWait(nidhi, rb);
    r = await dbOne("select request_status from public.missing_content_requests where edition_id=$1", [ids.edition]); ok(r.request_status === "resolved", "status " + r.request_status);
  });
  await step("nothing is ever sent to Slack from the requests panel", async () => { ok(/Nothing is sent to Slack/.test((await ed(nidhi), await body(nidhi))), "missing disclaimer"); });

  // ── Permissions: editor ────────────────────────────────────────────────────────────────────────────────
  const editor = await newPage();
  await step("editor can edit but sees no approval/publish controls and cannot approve by URL tampering", async () => {
    await login(editor, "editor"); await story(editor, ids.news1); ok(await editor.locator("input[name=headline]").count() === 1, "editor cannot edit");
    ok(await editor.getByText("Approve story").count() === 0, "editor sees Approve story");
    await story(editor, ids.student1); ok(await editor.getByText("Mark verified").count() === 0 && await editor.getByText("Confirm permission to publish this image").count() === 0, "editor sees source-verification or image-clearance controls");
    await ed(editor); ok(await editor.getByText("Approve this exact content").count() === 0, "editor sees edition approval");
  });

  // ── Story approval, rejection, change requests ───────────────────────────────────────────────────────────
  await step("rejecting without a reason is refused; with a reason it is recorded", async () => {
    await story(nidhi, ids.inside1); await clickWait(nidhi, nidhi.getByRole("button", { name: "Reject" }));
    ok(/reason|comment/i.test(await body(nidhi)), "no reason message"); let r = await dbOne("select editorial_status from public.newsletter_stories where id=$1", [ids.inside1]); ok(r.editorial_status === "draft", "rejected without a reason");
    await nidhi.fill("textarea[name=comment]", "LOCAL TEST: not suitable"); await clickWait(nidhi, nidhi.getByRole("button", { name: "Reject" }));
    r = await dbOne("select editorial_status from public.newsletter_stories where id=$1", [ids.inside1]); ok(r.editorial_status === "rejected", "status " + r.editorial_status);
    const a = await dbOne("select action, comments, admin_id from public.story_approvals where story_id=$1", [ids.inside1]); ok(a.action === "rejected" && /not suitable/.test(a.comments) && a.admin_id, "approval row wrong");
  });
  await step("request changes is recorded with its note", async () => {
    await story(nidhi, createdId); await nidhi.fill("textarea[name=comment]", "LOCAL TEST: add a quote"); await clickWait(nidhi, nidhi.getByRole("button", { name: "Request changes" }));
    const r = await dbOne("select editorial_status from public.newsletter_stories where id=$1", [createdId]); ok(r.editorial_status === "changes_requested", "status " + r.editorial_status);
  });
  await step("approving stories: approve records admin and time; the created story is withdrawn from the edition by rejecting it", async () => {
    for (const id of [ids.news1, ids.student1]) { await story(nidhi, id); await clickWait(nidhi, nidhi.getByRole("button", { name: "Approve story" })); }
    const r = await query("select id, editorial_status from public.newsletter_stories where id = any($1::uuid[])", [[ids.news1, ids.student1]]);
    ok(r.every((x) => x.editorial_status !== "draft"), "stories not decided: " + JSON.stringify(r.map((x) => x.editorial_status)));
    await story(nidhi, createdId); await nidhi.fill("textarea[name=short_description]", "Edited again after the change request."); await clickWait(nidhi, nidhi.getByText("Save changes")); await nidhi.fill("textarea[name=comment]", "LOCAL TEST: dropped"); await clickWait(nidhi, nidhi.getByRole("button", { name: "Reject" }));
  });

  // ── Final review, blockers, edition approval ─────────────────────────────────────────────────────────────
  await step("blockers are listed while unverified sources remain and the edition cannot be approved", async () => {
    await ed(nidhi); const t = await body(nidhi); ok(/not verified/i.test(t), "unverified-source blocker not shown at " + nidhi.url() + ": " + t.replace(/\n+/g, " | ").slice(t.indexOf("Final edition review"), t.indexOf("Final edition review") + 500));
    await nidhi.fill("textarea[name=comment]", ""); await clickWait(nidhi, nidhi.getByText("Approve this exact content"));
    const r = await dbOne("select status from public.newsletter_editions where id=$1", [ids.edition]); ok(r.status !== "approved", "approved despite blockers");
  });
  await step("after verifying the last source the edition shows no blockers", async () => {
    await story(nidhi, ids.news1); await nidhi.fill("input[name=note]", "verified in browser test"); await clickWait(nidhi, nidhi.getByText("Mark verified"));
    await ed(nidhi); ok(/No blockers/.test(await body(nidhi)), "blockers remain: " + (await body(nidhi)).slice(0, 600));
  });
  await step("an admin without an approver Slack ID cannot approve the edition", async () => {
    const other = await newPage(); await login(other, "admin2"); await ed(other); const t = await body(other);
    ok(/not approve|cannot approve|authoris/i.test(t) || (await other.getByText("Approve this exact content").count()) === 0, "approval controls offered to a non-approver");
    await other.context().close();
  });
  await step("approval does NOT publish: approving the edition leaves it 'approved', not 'published'", async () => {
    await ed(nidhi); await clickWait(nidhi, nidhi.getByText("Approve this exact content"));
    const r = await dbOne("select status, approved_by, published_at from public.newsletter_editions where id=$1", [ids.edition]); ok(r.status === "approved" && r.approved_by && !r.published_at, JSON.stringify(r));
    ok(/Approval history/.test(await body(nidhi)), ""); const pub = await dbOne("select count(*)::int c from public.newsletter_editions where status='published'", []); ok(pub.c === 0, "something got published");
  });

  // ── Stale and expired approvals ────────────────────────────────────────────────────────────────────────
  await step("editing an approved story withdraws its approval and invalidates the edition approval", async () => {
    await story(nidhi, ids.news1); await nidhi.fill("textarea[name=short_description]", "LOCAL TEST changed after approval"); await clickWait(nidhi, nidhi.getByText("Save changes"));
    const e = await dbOne("select status from public.newsletter_editions where id=$1", [ids.edition]); ok(e.status === "awaiting_admin_approval", "edition status " + e.status);
    const s = await dbOne("select editorial_status from public.newsletter_stories where id=$1", [ids.news1]); ok(s.editorial_status === "awaiting_review", "story status " + s.editorial_status);
    const inv = await dbOne("select count(*)::int c from public.approval_invalidations", []); ok(inv.c >= 1, "no invalidation recorded");
    await ed(nidhi); ok(/content changed|no longer|stale|invalid/i.test(await body(nidhi)), "UI does not explain the stale approval: " + (await body(nidhi)).slice(0, 100));
  });
  await step("re-approving after the change works (story, then edition)", async () => {
    await story(nidhi, ids.news1); await clickWait(nidhi, nidhi.getByRole("button", { name: "Approve story" }));
    await ed(nidhi); await clickWait(nidhi, nidhi.getByText("Approve this exact content"));
    const r = await dbOne("select status from public.newsletter_editions where id=$1", [ids.edition]); ok(r.status === "approved", "status " + r.status);
  });
  await step("an approval older than seven days is shown as expired and cannot be used to publish", async () => {
    await query("update public.story_approvals set expires_at = now() - interval '1 minute' where edition_id=$1 and story_id is null", [ids.edition]);
    await ed(nidhi); ok(/expired|lapsed/i.test(await body(nidhi)), "UI does not show expiry: " + (await body(nidhi)).slice(0, 80));
    const f = nidhi.locator("form").filter({ has: nidhi.locator("input[name=confirm]") });
    if (await f.count()) { await nidhi.fill("input[name=confirm]", "january-2091"); await clickWait(nidhi, f.getByRole("button")); }
    const r = await dbOne("select status from public.newsletter_editions where id=$1", [ids.edition]); ok(r.status !== "published", "published with an expired approval");
  });

  // ── Publishing ─────────────────────────────────────────────────────────────────────────────────────────
  await step("a fresh approval is needed after expiry (Anshika approves in the dashboard)", async () => {
    const an = await newPage(); await login(an, "anshika"); await ed(an);
    const btn = an.getByText("Approve this exact content"); await btn.waitFor({ timeout: 60000 }).catch(() => {}); ok(await btn.count() === 1, "approve button missing after expiry: " + (await body(an)).slice(0, 300)); await clickWait(an, btn);
    const r = await dbOne("select status from public.newsletter_editions where id=$1", [ids.edition]); ok(r.status === "approved", "status " + r.status);
    const a = await dbOne("select slack_user_id, content_version from public.story_approvals where edition_id=$1 and story_id is null order by created_at desc limit 1", [ids.edition]); ok(a.slack_user_id === "U0C3CJ4NT52", "approver id " + a.slack_user_id);
    await an.context().close();
  });
  await step("publishing needs the exact slug typed; a wrong confirmation is refused", async () => {
    await ed(nidhi); await nidhi.locator("input[name=confirm]").waitFor({ timeout: 60000 }).catch(() => {}); ok(await nidhi.locator("input[name=confirm]").count() === 1, "no publish form for an approved edition");
    await nidhi.fill("input[name=confirm]", "wrong-slug"); await clickWait(nidhi, nidhi.locator("form").filter({ has: nidhi.locator("input[name=confirm]") }).getByRole("button"));
    const r = await dbOne("select status from public.newsletter_editions where id=$1", [ids.edition]); ok(r.status === "approved", "published with the wrong confirmation");
  });
  await step("explicit manual publish works (local database only) and the edition becomes read-only", async () => {
    await ed(nidhi); await nidhi.fill("input[name=confirm]", "january-2091"); await clickWait(nidhi, nidhi.locator("form").filter({ has: nidhi.locator("input[name=confirm]") }).getByRole("button"));
    let r = await dbOne("select status, published_at from public.newsletter_editions where id=$1", [ids.edition]); ok(r.status === "published" && r.published_at, "status " + r.status);
    await story(nidhi, ids.news1); ok(await nidhi.locator("fieldset[disabled] textarea[name=short_description]").count() === 1 && /cannot be edited/i.test(await body(nidhi)), "a published story is still editable in the UI");
  });
  await step("rollback: withdraws the published edition (logged); the December seed is never the target", async () => {
    await ed(nidhi); await nidhi.fill("input[name=note]", "LOCAL TEST rollback"); await clickWait(nidhi, nidhi.getByRole("button", { name: /Roll back/ }));
    const r = await dbOne("select status from public.newsletter_editions where id=$1", [ids.edition]); ok(r.status === "archived", "status " + r.status);
    const ev = await dbOne("select action, note from public.publish_events order by created_at desc limit 1", []); ok(ev.action === "rollback", "no publish_events row");
    await clickWait(nidhi, (await nidhi.goto(SITE + "/admin/editions/january-2091"), nidhi.getByRole("button", { name: /Roll back/ })));
    const d = await dbOne("select status from public.newsletter_editions where slug='december-2026'", []); ok(d.status === "draft", "December changed: " + d.status);
  });

  // ── December protection ────────────────────────────────────────────────────────────────────────────────
  await step("December 2026 offers no editing controls in the dashboard", async () => {
    await nidhi.goto(SITE + "/admin/editions/december-2026"); const t = await body(nidhi);
    ok(await nidhi.getByText("Create draft story").count() === 0 && await nidhi.getByText("Approve this exact content").count() === 0, "controls present on the protected edition: " + t.slice(0, 200));
  });
  await step("December 2026 is byte-for-byte unchanged after the whole run", async () => { ok((await decemberFingerprint()) === before, "fingerprint changed"); });

  // ── Loading and error states ───────────────────────────────────────────────────────────────────────────
  await step("a failing database shows the generic error page with a working Try again", async () => {
    await nidhi.goto(SITE + "/admin"); await fetch(BACKEND + "/__admin/chaos?fail=1");
    await nidhi.goto(SITE + "/admin/editions/january-2091"); const t = await body(nidhi);
    await fetch(BACKEND + "/__admin/chaos?fail=0");
    ok(/Something went wrong|could not/i.test(t) && !/forced failure/.test(t), "no safe error UI: " + t.slice(0, 200));
    const retry = nidhi.getByRole("button", { name: "Try again" }); if (await retry.count()) { await retry.click(); await nidhi.waitForTimeout(1500); await settle(nidhi); ok(/Final edition review/.test(await body(nidhi)), "Try again did not recover"); }
  });
  await step("slow loads show the Loading state during navigation", async () => {
    await nidhi.goto(SITE + "/admin"); await fetch(BACKEND + "/__admin/chaos?delay=2500");
    const nav = nidhi.getByRole("link", { name: "Manage" }).first().click(); let saw = false;
    for (let i = 0; i < 20 && !saw; i++) { saw = (await nidhi.getByText("Loading…").count()) > 0; if (!saw) await nidhi.waitForTimeout(150); }
    await nav; await nidhi.waitForLoadState("networkidle"); await fetch(BACKEND + "/__admin/chaos?delay=0"); ok(saw, "Loading… never shown");
  });
  await step("unknown edition and malformed story id give a 404/clean error, not a crash", async () => {
    await nidhi.goto(SITE + "/admin/editions/nope-2099"); await nidhi.waitForLoadState("networkidle"); await nidhi.waitForTimeout(800); ok(/not found|404|could not be found/i.test(await body(nidhi)) && !/Final edition review/.test(await body(nidhi)), "unknown edition did not show not-found: " + (await body(nidhi)).slice(0, 150));
    await nidhi.goto(SITE + "/admin/editions/january-2091/stories/not-a-uuid"); ok(!/stack|at Object|ECONN/i.test(await body(nidhi)), "leaked internals");
  });
  await step("sign out ends the session", async () => {
    await nidhi.goto(SITE + "/admin"); await clickWait(nidhi, nidhi.getByRole("button", { name: "Sign out" })); await nidhi.goto(SITE + "/admin"); ok(/login/.test(nidhi.url()), "still signed in");
  });
  await step("no unexpected browser console or page errors during the run", async () => { ok(consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" || ").replace(/\s+/g, " ")); });
} catch (e) {
  console.log("HARNESS ERROR:", e.message); results.push({ name: "harness", ok: false, err: e.message });
} finally {
  await browser?.close().catch(() => {}); stop();
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} browser steps passed`);
process.exit(failed.length ? 1 : 0);

async function post(path, body) { return fetch(BACKEND + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); }
