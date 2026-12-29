// Real-browser test of the PHASE 5 consent and reconciliation dashboard against the ISOLATED local backend
// (PGlite incl. proposed migrations 3d, 3e, 3f and 3g; NOT Supabase; fake Slack data only). Own ports (54397 / 3102) and build folder.
//   npm run test:browser:phase5        Screenshots go to docs/screenshots/phase5/. Only SAMPLE data (year 2096) is created.
import { spawn } from "node:child_process";
import fs from "node:fs";
import { chromium } from "playwright-core";

process.env.LOCAL_BACKEND_URL = "http://127.0.0.1:54397";
const { PASSWORD, ACCOUNTS, query } = await import("./browser-seed.mjs");
const BACKEND = "http://127.0.0.1:54397", SITE = "http://127.0.0.1:3102", SHOTS = "docs/screenshots/phase5";
fs.mkdirSync(SHOTS, { recursive: true });
import { createGuard } from "./lib/process-guard.mjs";
// Cleanup only stops processes this run spawned, after checking command line, owner and start time (never a port number alone).
const guard = createGuard({ root: process.cwd(), ports: [3102, 54397] });
guard.assertPortsFree();
const run = (cmd, args, env) => guard.register(spawn(cmd, args, { env: { ...process.env, ...env }, stdio: "ignore", shell: process.platform === "win32" }));
const stop = () => { for (const r of guard.stopAll()) if (!r.stopped) console.log("left running:", r.pid, r.reason); };
const up = async (u, ms) => { const end = Date.now() + ms; while (Date.now() < end) { try { if ((await fetch(u)).status < 500) return true; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 1000)); } return false; };
const LOCAL_ENV = {
  NEXT_PUBLIC_SUPABASE_URL: BACKEND, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "local-test-anon-key", SUPABASE_SECRET_KEY: "local-test-not-a-real-key",
  SLACK_READER_TOKEN: "", SLACK_NOTIFIER_TOKEN: "", SLACK_BOT_TOKEN: "", SLACK_INGEST_ENABLED: "0", DB_INGEST_ENABLED: "0", AI_PROVIDER: "mock", ANTHROPIC_API_KEY: "", CRON_SECRET: "",
  NEWSLETTER_DATA_SOURCE: "seed", FEATURE_APPROVALS: "1", FEATURE_PUBLISHING: "1", NEXT_PUBLIC_SITE_URL: SITE, NEXT_DIST_DIR: ".next-local-test-p5",
};
const results = [];
async function step(name, fn) { try { await fn(); results.push({ name, ok: true }); console.log("PASS", name); } catch (e) { results.push({ name, ok: false }); console.log("FAIL", name, "-", String(e.message).split("\n")[0]); } }
const ok = (c, m) => { if (!c) throw new Error(m); };
const post = (path, body) => fetch(BACKEND + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const one = async (s, p) => (await query(s, p))[0];
const CH = "C0CN3CL9Y1Z", SLUG = "march-2096", ROOT = "1790000001.000100";
const STUDENT_TEXT = 'Priya Nair, a second year BBA student, built a recycling programme. She said "we started with three bins and ended with forty" about it.';
const MENTOR_TEXT = 'Prof. Rao, a visiting mentor, said "mentoring changed how I work with the whole team" at the workshop.';

async function seedSample() {
  for (const a of Object.values(ACCOUNTS)) await post("/__admin/user", { ...a, password: PASSWORD });
  await query("update public.automation_settings set environment='local' where id=1");
  const ed = await one("insert into public.newsletter_editions (title, slug, month, year, status) values ('[SAMPLE] March 2096','march-2096',3,2096,'draft_generated') returning id");
  const secs = Object.fromEntries((await query("select id, section_key from public.newsletter_sections where edition_id=$1", [ed.id])).map((r) => [r.section_key, r.id]));
  const adm = await one("select id from public.admin_users limit 1");
  await query("insert into public.media_assets (bucket, path, cleared_for_external_use, cleared_by, cleared_at) values ('b','img/sample-2096.png',true,$1,now())", [adm.id]);
  const mk = async (sec, type, head, text, image) => (await one(`insert into public.newsletter_stories (edition_id, section_id, story_type, headline, full_content, source_type, editorial_status, display_order, image_path)
    values ($1,$2,$3,$4,$5,'admin','approved',1,$6) returning id`, [ed.id, secs[sec], type, head, text, image ?? null])).id;
  const student = await mk("students", "student", "SAMPLE Student recycling project", STUDENT_TEXT, "img/sample-2096.png");
  const mentor = await mk("mentors", "mentor", "SAMPLE Mentor workshop", MENTOR_TEXT);
  await query("insert into public.slack_digests (digest_id, edition_key, edition_id, channel_id, root_ts, poster_user_id, poster_app_id, header, ingest_status) values ('MBD-2096-03-20960301','2096-03',$1,$2,$3,'U0ARV4NN000','A08SF47R6P4','{}'::jsonb,'drafted')", [ed.id, CH, ROOT]);
  const ob = [];
  for (const k of ["a", "b"]) {
    const o = await one("insert into public.slack_outbox (kind, dedupe_key, digest_id, channel_id, thread_ts, body) values ('missing_info_request',$1,'MBD-2096-03-20960301',$2,$3,'SAMPLE reminder for the approvers') returning id", [`p5${k}`, CH, ROOT]);
    await query("update public.slack_outbox set status='sending', attempts=1, claimed_at=now() where id=$1", [o.id]);
    await query("update public.slack_outbox set status='failed', last_error_code='ambiguous_send' where id=$1", [o.id]);
    ob.push(o.id);
  }
  return { ed, student, mentor, ob };
}

let browser, seeded;
try {
  run("node", ["scripts/local-test-backend.mjs"], { LOCAL_BACKEND_PORT: "54397", LOCAL_BACKEND_MIGRATIONS: "m1,m2,p3a,p3b,p3d,p3e,p3f,p3g" });
  ok(await up(BACKEND + "/__health", 60000), "backend did not start");
  seeded = await seedSample();
  run("npx", ["next", "dev", "-p", "3102"], LOCAL_ENV);
  ok(await up(SITE + "/admin/login", 120000), "next dev did not start");
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const errors = [];
  const newPage = async (vp = { width: 1360, height: 900 }) => { const c = await browser.newContext({ viewport: vp }); const p = await c.newPage(); p.on("pageerror", (e) => errors.push(e.message)); return p; };
  const settle = async (p) => {
    await p.waitForLoadState("networkidle");
    await p.waitForFunction(() => { const t = document.body.innerText; return !t.includes("Loading…") && t.replace(/Matcha admin|Sign out|All editions/g, "").trim().length > 40; }, null, { timeout: 120000 }).catch(() => {});
    await p.waitForTimeout(400);
  };
  const login = async (p, who) => {
    await p.goto(SITE + "/admin/login"); await p.fill("input[name=email]", ACCOUNTS[who].email); await p.fill("input[name=password]", PASSWORD); await p.click("button[type=submit]");
    await p.waitForFunction(() => !/Signing in/.test(document.body.innerText), null, { timeout: 60000 }).catch(() => {}); await p.waitForLoadState("networkidle");
  };
  const go = async (p, path) => { for (let i = 0; i < 3; i++) { await p.goto(SITE + path, { timeout: 120000 }); await settle(p); const t = await p.locator("body").innerText(); if (t.trim().length > 60 || i === 2) return t; await p.waitForTimeout(3000); } };
  const shot = (p, name) => p.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
  const base = `/admin/editions/${SLUG}`;
  const { student, mentor, ob } = seeded;
  const outbox0 = (await one("select count(*)::int c from public.slack_outbox")).c;
  const row = (p, kind) => p.locator(`[data-testid=consent-row][data-kind=${kind}]`);
  const submitted = async (p) => { await p.waitForURL(/(msg|error)=/, { timeout: 90000 }); await settle(p); return decodeURIComponent(p.url().split(/(?:msg|error)=/)[1] ?? ""); };
  const fillRecord = async (r, f) => { for (const [k, v] of Object.entries(f)) { const el = r.locator(`[name=${k}]`).first(); if ((await el.evaluate((n) => n.tagName)) === "SELECT") await el.selectOption(v); else await el.fill(v); } };

  const admin = await newPage();
  await step("signed-out visitors cannot open the consent or notification pages", async () => {
    await admin.goto(SITE + `${base}/consent`); ok(/\/admin\/login/.test(admin.url()), "consent reachable: " + admin.url());
    await admin.goto(SITE + `${base}/notifications`); ok(/\/admin\/login/.test(admin.url()), "notifications reachable: " + admin.url());
  });
  await step("edition page explains exactly why it cannot be approved or published (missing consent, ambiguous sends, switches)", async () => {
    await login(admin, "nidhi"); const t = await go(admin, base);
    ok(/Why this edition cannot be approved or published/.test(t), "no panel: " + t.slice(0, 200));
    ok(/no recorded student consent/.test(t) && /no recorded photo clearance/.test(t) && /no recorded mentor consent/.test(t), "missing-consent reasons absent: " + t.slice(t.indexOf("Why this")).slice(0, 700));
    ok(/2 notification\(s\) have an unknown outcome/.test(t), "ambiguous reason absent"); ok(/Approvals are switched off in the database/.test(t) && /sample edition/i.test(t), "gate reasons absent");
    ok((await admin.getByRole("navigation", { name: "Edition sections" }).getByText("Consent").count()) > 0, "no Consent tab");
    await shot(admin, "01-edition-blockers");
  });
  await step("clarifications page: misleading instructions are gone, real controls are linked, blockers shown", async () => {
    const t = await go(admin, `${base}/clarifications`);
    ok(!/request panel of the Stories tab/.test(t) && !/confirm this on the story page/.test(t), "old consent instructions still present");
    ok(/Consent tab/.test(t) && /Why this edition cannot be approved or published/.test(t), "no link or panel");
    await admin.getByRole("link", { name: "Consent tab" }).first().click().catch(() => {}); await shot(admin, "02-clarifications");
  });
  await step("consent page lists all three needs as missing", async () => {
    const t = await go(admin, `${base}/consent`);
    ok((await admin.getByTestId("consent-row").count()) === 3, "expected 3 rows, got " + (await admin.getByTestId("consent-row").count()));
    ok((await admin.locator("[data-testid=consent-row][data-state=missing]").count()) === 3, "not all missing"); ok(/Student consent/.test(t) && /Mentor consent/.test(t) && /Photo clearance/.test(t), "labels");
    await shot(admin, "03-consent-missing");
  });
  await step("recording without the confirmation is refused on the server (checkbox bypassed)", async () => {
    await go(admin, `${base}/consent`); const r = row(admin, "student_consent"); await r.locator("summary").first().click();
    await fillRecord(r, { scope: "name_and_quote", person: "Priya Nair", attribution: "second year BBA student", evidence: "signed form on file, ref A1" });
    await r.evaluate((n) => n.querySelectorAll("input[name=confirm]").forEach((c) => { c.required = false; c.checked = false; }));
    await r.getByRole("button", { name: "Record", exact: true }).click(); const m = await submitted(admin);
    ok(/Tick the confirmation box/.test(m), "message: " + m); ok((await one("select count(*)::int c from public.consent_attestations")).c === 0, "recorded without confirmation");
  });
  await step("name-only is refused when the story contains a quotation, with a plain message", async () => {
    await go(admin, `${base}/consent`); const r = row(admin, "student_consent"); await r.locator("summary").first().click();
    await fillRecord(r, { scope: "name_only", person: "Priya Nair", attribution: "second year BBA student", evidence: "signed form on file, ref A1" });
    await r.locator("input[name=confirm]").check(); await r.getByRole("button", { name: "Record", exact: true }).click(); const m = await submitted(admin);
    ok(/too narrow/.test(m), "message: " + m);
  });
  await step("student consent, mentor consent and photo clearance are recorded with confirmation; history shows who and what", async () => {
    for (const [kind, f] of [["student_consent", { scope: "name_and_quote", person: "Priya Nair", attribution: "second year BBA student", evidence: "signed form on file, ref A1" }],
      ["mentor_consent", { scope: "name_and_quote", person: "Prof. Rao", attribution: "visiting mentor", evidence: "email approval saved in drive, ref M1" }],
      ["photo_clearance", { person: "Priya Nair at the recycling stall", evidence: "photo release on file, ref P1" }]]) {
      await go(admin, `${base}/consent`); const r = row(admin, kind); await r.locator("summary").first().click(); await fillRecord(r, f);
      await r.locator("input[name=confirm]").check(); await r.getByRole("button", { name: "Record", exact: true }).click(); const m = await submitted(admin); ok(/recorded/i.test(m), kind + ": " + m);
    }
    const t = await go(admin, `${base}/consent`); ok((await admin.locator("[data-testid=consent-row][data-state=valid]").count()) === 3, "not all valid: " + t.slice(0, 300));
    ok(/Nidhi/.test(t) && /Recorded/.test(t), "history lacks the actor"); await shot(admin, "04-consent-valid");
    const rows = await query("select kind, scope, status, attested_by is not null a, bound_hash is not null h from public.consent_attestations order by kind");
    ok(rows.length === 3 && rows.every((x) => x.status === "active" && x.a && x.h), "database rows: " + JSON.stringify(rows));
    ok((await one("select status from public.newsletter_editions where slug=$1", [SLUG])).status !== "published", "published!");
  });
  await step("a minor edit keeps consent valid; a changed quotation moves it to requires review and the edition page says why", async () => {
    await query("update public.newsletter_stories set full_content=$2 where id=$1", [student, STUDENT_TEXT + " Thanks to everyone who helped."]);
    await go(admin, `${base}/consent`); ok((await row(admin, "student_consent").getAttribute("data-state")) === "valid", "minor edit invalidated consent");
    await query("update public.newsletter_stories set full_content=$2, editorial_status='approved' where id=$1", [student, STUDENT_TEXT.replace("forty", "forty-five")]);
    const t = await go(admin, `${base}/consent`); ok((await row(admin, "student_consent").getAttribute("data-state")) === "requires_review", "not flagged");
    ok(/a quotation was added or changed/.test(t), "no reason shown"); await shot(admin, "05-consent-requires-review");
    const e = await go(admin, base); ok(/student consent that requires review/.test(e), "edition page does not say why: " + e.slice(e.indexOf("Why this")).slice(0, 500));
  });
  await step("replacing the record clears the review state and keeps the old one in the history", async () => {
    await go(admin, `${base}/consent`); const r = row(admin, "student_consent"); await r.locator("summary", { hasText: "Replace" }).click();
    await r.locator("form:has(input[name=attestationId]) input[name=evidence]").first().fill("student re-confirmed the new quote by email, ref A2");
    await r.locator("form:has(button:text('Replace record')) input[name=confirm]").check(); await r.getByRole("button", { name: "Replace record" }).click(); const m = await submitted(admin); ok(/replaced/i.test(m), m);
    ok((await row(admin, "student_consent").getAttribute("data-state")) === "valid", "not valid after replace");
    ok((await one("select count(*)::int c from public.consent_attestations where kind='student_consent'")).c === 2, "old record not kept");
    const t = await admin.getByTestId("consent-history").innerText(); ok(/Replaced/.test(t) && /Flagged/.test(t), "history: " + t);
  });
  await step("revoking needs a reason and confirmation, blocks the edition and shows as revoked", async () => {
    await go(admin, `${base}/consent`); const r = row(admin, "mentor_consent"); await r.locator("summary", { hasText: "Revoke" }).click();
    await r.locator("input[name=reason]").fill("mentor asked us to wait"); await r.locator("form:has(button:text('Revoke')) input[name=confirm]").check(); await r.getByRole("button", { name: "Revoke", exact: true }).click();
    const m = await submitted(admin); ok(/revoked/i.test(m), m);
    ok((await row(admin, "mentor_consent").getAttribute("data-state")) === "revoked", "state not revoked");
    const e = await go(admin, base); ok(/revoked mentor consent/.test(e), "edition page lacks the revoked reason"); await shot(admin, "06-consent-revoked");
  });
  await step("notifications page lists unknown-outcome sends with digest and thread, and sends nothing", async () => {
    await go(admin, `${base}/notifications`); await admin.getByTestId("ambiguous-row").first().waitFor({ timeout: 60000 }); ok((await admin.getByTestId("ambiguous-row").count()) === 2, "expected 2 rows"); const t = await admin.locator("body").innerText();
    ok(/MBD-2096-03-20960301/.test(t) && new RegExp(ROOT.replace(".", "\\.")).test(t) && /may have received the message/i.test(t), "digest, thread or reason missing: " + t.slice(0, 400));
    await shot(admin, "07-notifications");
  });
  await step("confirm delivered needs a valid timestamp and confirmation; the row leaves the list and nothing is sent again", async () => {
    await go(admin, `${base}/notifications`); const r = admin.getByTestId("ambiguous-row").first(); const id = ob[1];
    await r.locator("input[name=slackTs]").evaluate((n) => n.removeAttribute("pattern")); await r.locator("input[name=slackTs]").fill("not-a-timestamp");
    await r.locator("form:has(button:text('Confirm delivered')) input[name=confirm]").check(); await r.getByRole("button", { name: "Confirm delivered" }).click();
    ok(/timestamp/i.test(await submitted(admin)), "bad timestamp accepted");
    await go(admin, `${base}/notifications`); const r2 = admin.getByTestId("ambiguous-row").first(); const ts = `${Math.floor(Date.now() / 1000) + 2}.000100`;
    await r2.locator("input[name=slackTs]").fill(ts); await r2.locator("form:has(button:text('Confirm delivered')) input[name=confirm]").check(); await r2.getByRole("button", { name: "Confirm delivered" }).click();
    ok(/delivered/i.test(await submitted(admin)), "not recorded");
    ok((await admin.getByTestId("ambiguous-row").count()) === 1, "row still listed");
    ok((await one("select count(*)::int c from public.slack_outbox where status='sent'")).c === 1, "sent count"); void id;
    ok((await one("select count(*)::int c from public.outbox_reconciliations where action='confirmed_delivered'")).c === 1, "history row");
  });
  await step("confirm not delivered needs a note, requeues once, and a second failure offers no second requeue", async () => {
    await go(admin, `${base}/notifications`); const r = admin.getByTestId("ambiguous-row").first(); const id = ob.find(Boolean);
    await r.locator("form:has(button:text('Confirm not delivered')) input[name=note]").fill("looked in the thread, nothing there");
    await r.locator("form:has(button:text('Confirm not delivered')) input[name=confirm]").check(); await r.getByRole("button", { name: "Confirm not delivered" }).click();
    ok(/requeued once/i.test(await submitted(admin)), "not requeued");
    const q = await one("select status from public.slack_outbox where status='queued'"); ok(q?.status === "queued", "not queued");
    await query("update public.slack_outbox set status='sending', attempts=2, claimed_at=now() where status='queued'");
    await query("update public.slack_outbox set status='failed', last_error_code='network_error' where status='sending'");
    const t = await go(admin, `${base}/notifications`); ok(/already requeued once/.test(t) && (await admin.getByRole("button", { name: "Confirm not delivered" }).count()) === 0, "second requeue offered");
    ok(/Confirmed delivered/.test(t) && /Confirmed not delivered/.test(t), "history incomplete"); await shot(admin, "08-reconciliation-history"); void id;
  });
  await step("Revisions and Activity tabs show the Consent and Notifications badges", async () => {
    // Put the edition back into a state with open consent needs and ambiguous sends is not needed: earlier steps leave both counts above zero or at zero,
    // so read the Consent page's own count and require the other two tabs to show the same numbers.
    const nav = (pg) => pg.getByRole("navigation", { name: "Edition sections" });
    const tab = async (pg, name) => (await nav(pg).getByRole("link", { name }).first().innerText()).replace(/\s+/g, " ").trim();
    const fromEdition = await go(admin, base); void fromEdition;
    const want = { consent: await tab(admin, "Consent"), notifications: await tab(admin, "Notifications") };
    for (const path of ["revisions", "activity"]) {
      await go(admin, `${base}/${path}`);
      const got = { consent: await tab(admin, "Consent"), notifications: await tab(admin, "Notifications") };
      ok(got.consent === want.consent, path + ": Consent tab shows '" + got.consent + "', edition page shows '" + want.consent + "'");
      ok(got.notifications === want.notifications, path + ": Notifications tab shows '" + got.notifications + "', edition page shows '" + want.notifications + "'");
    }
    ok(/Consent \d+/.test(want.consent) && /Notifications \d+/.test(want.notifications), "both badges should carry a number at this point: " + JSON.stringify(want));
    await go(admin, `${base}/activity`); await shot(admin, "11-activity-badges");
  });
  await step("security headers are sent (CSP, framing, sniffing, referrer, permissions) and the pages still work under them", async () => {
    const r = await admin.request.get(SITE + base);
    const h = r.headers();
    ok(/frame-ancestors 'none'/.test(h["content-security-policy"] ?? ""), "no CSP frame-ancestors: " + (h["content-security-policy"] ?? "missing"));
    ok(/object-src 'none'/.test(h["content-security-policy"]) && /form-action 'self'/.test(h["content-security-policy"]), "CSP incomplete");
    ok(h["x-frame-options"] === "DENY" && h["x-content-type-options"] === "nosniff" && !!h["referrer-policy"] && !!h["permissions-policy"], "a header is missing: " + JSON.stringify(Object.keys(h)));
    ok(!h["strict-transport-security"], "HSTS must not be sent by the local test (development) server");
  });
  await step("the emailed link only shows a confirmation page on GET, and a POST from elsewhere is refused", async () => {
    const anon = await newPage();
    await anon.goto(SITE + "/admin/auth/callback?token_hash=abcdef123456&type=recovery"); await anon.waitForLoadState("networkidle");
    ok(/\/admin\/auth\/callback/.test(anon.url()), "GET redirected away without showing the page: " + anon.url());
    ok((await anon.getByTestId("confirm-link-button").count()) === 1, "no Continue button");
    await anon.goto(SITE + "/admin/auth/callback?token_hash=%22%3E%3Cscript%3E&type=recovery"); await anon.waitForLoadState("networkidle");
    ok(/error=link/.test(anon.url()), "a malformed token is not offered a button: " + anon.url());
    await anon.goto(SITE + "/admin/auth/callback?token_hash=abcdef123456&type=recovery");
    await anon.getByTestId("confirm-link-button").click(); await anon.waitForURL(/error=link/, { timeout: 60000 });
    const forged = await anon.request.post(SITE + "/admin/auth/callback", { form: { token_hash: "abcdef123456", type: "recovery" }, headers: { origin: "https://evil.example.com" }, maxRedirects: 0 });
    ok(forged.status() === 403, "cross-site POST status " + forged.status());
  });
  const editor = await newPage();
  await step("an editor can read both pages but is offered no controls", async () => {
    await login(editor, "editor");
    for (const p of ["consent", "notifications"]) { const t = await go(editor, `${base}/${p}`); ok(/Only full admins can/.test(t), p + ": no read-only notice"); ok((await editor.locator("main form").count()) === 0, p + ": forms shown to an editor"); }
    await shot(editor, "09-editor-readonly");
  });
  await step("narrow (mobile) layout has no horizontal overflow", async () => {
    const m = await newPage({ width: 390, height: 844 }); await login(m, "nidhi");
    for (const p of ["consent", "notifications", ""]) { await go(m, `${base}/${p}`); const o = await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth); ok(o <= 4, p + " overflow " + o + "px"); }
    await shot(m, "10-mobile-consent");
  });
  await step("no new Slack messages queued, nothing approved or published, no page errors", async () => {
    ok((await one("select count(*)::int c from public.slack_outbox")).c === outbox0, "outbox grew");
    ok((await one("select count(*)::int c from public.story_approvals where action='approved'")).c === 0, "an approval exists");
    ok((await one("select count(*)::int c from public.publish_events")).c === 0, "a publish event exists");
    ok((await one("select count(*)::int c from public.newsletter_editions where year < 2090")).c === 0, "a non-sample edition exists");
    ok(errors.length === 0, "page errors: " + errors.slice(0, 2).join(" | "));
  });
} finally {
  await browser?.close().catch(() => {}); stop();
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} phase-5 browser steps passed`);
process.exit(failed.length ? 1 : 0);
