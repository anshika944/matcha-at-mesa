// End-to-end admin auth test in headless Chrome against http://localhost:3000. Temporary users are removed at the end.
//   node scripts/e2e-admin.mjs     (dev server must be running)
// RETIRED: it signs in with a password, which the app no longer has. The same checks run locally in scripts/browser-test.mjs.
console.error("Retired: sign-in is by emailed link now. Use: npm run test:browser"); process.exit(1);
import { createClient } from "@supabase/supabase-js";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { env } from "./_env.mjs";

const BASE = "http://localhost:3000", CHROME = process.env.CHROME ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const svc = createClient(env("NEXT_PUBLIC_SUPABASE_URL"), env("SUPABASE_SECRET_KEY"), { auth: { persistSession: false } });
let pass = 0, fail = 0; const ok = (n, c, w = "") => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (c ? "" : "  → " + w)); };
const mk = async (tag) => { const email = `zz-${tag}-${randomBytes(3).toString("hex")}@example.invalid`, password = randomBytes(12).toString("base64url");
  const { data, error } = await svc.auth.admin.createUser({ email, password, email_confirm: true }); if (error) throw error; return { id: data.user.id, email, password }; };

const users = []; let chrome, profile;
try {
  const admin = await mk("e2eadmin"), nobody = await mk("e2enobody"); users.push(admin.id, nobody.id);
  await svc.from("admin_users").insert({ auth_user_id: admin.id, name: "E2E Admin", email: admin.email, role: "admin" });

  // 1. server-side redirects, no browser involved
  for (const p of ["/admin", "/admin/preview/december-2026"]) {
    const r = await fetch(BASE + p, { redirect: "manual" });
    ok(`unauthenticated ${p} → redirected to /admin/login`, r.status >= 300 && r.status < 400 && (r.headers.get("location") ?? "").includes("/admin/login"), `${r.status} ${r.headers.get("location")}`);
  }
  const pub = await fetch(BASE + "/", { redirect: "manual" });
  ok("public home is untouched by the admin proxy (200, no redirect)", pub.status === 200);
  ok("admin login page is noindex", /noindex/i.test(await (await fetch(BASE + "/admin/login")).text()));

  // 2. drive a real browser over CDP
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-"));
  chrome = spawn(CHROME, ["--headless=new", "--disable-gpu", `--user-data-dir=${profile}`, "--remote-debugging-port=9340", "--window-size=1280,900", "about:blank"], { stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 4000));
  const tab = (await (await fetch("http://localhost:9340/json")).json()).find((t) => t.type === "page");
  const ws = new WebSocket(tab.webSocketDebuggerUrl); let id = 0; const pend = {};
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend[m.id]) pend[m.id](m.result); };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (x) => (await send("Runtime.evaluate", { returnByValue: true, awaitPromise: true, expression: x })).result.value;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const go = async (p) => { await send("Page.navigate", { url: BASE + p }); await wait(2500); };
  const waitFor = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(fn)) return true; await wait(250); } return false; };
  await new Promise((r) => (ws.onopen = r)); await send("Page.enable");
  const login = async (u, pw) => {
    await go("/admin/login");
    await ev(`(()=>{const set=(n,v)=>{const i=document.querySelector('input[name=${"${n}"}]');const d=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value');d.set.call(i,v);i.dispatchEvent(new Event('input',{bubbles:true}))};set('email',${JSON.stringify(u)});set('password',${JSON.stringify(pw)});document.querySelector('form button[type=submit]').click()})()`.replaceAll("${n}", "' + n + '"));
  };
  // (simpler, explicit setter)
  const fill = async (email, password) => {
    await go("/admin/login");
    await ev(`(()=>{const d=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value');
      for (const [n,v] of [['email',${JSON.stringify(email)}],['password',${JSON.stringify(password)}]]) { const i=document.querySelector('input[name='+n+']'); d.set.call(i,v); i.dispatchEvent(new Event('input',{bubbles:true})); }
      document.querySelector('form button[type=submit]').click(); })()`);
  };
  void login;

  await fill(admin.email, "wrong-password");
  ok("wrong password → generic error, stays on login", await waitFor(`document.querySelector('[role=alert]')?.textContent.includes('Invalid email or password')`));

  await fill(nobody.email, nobody.password);
  ok("valid Supabase account that is NOT an admin → refused", await waitFor(`document.querySelector('[role=alert]')?.textContent.includes('not authorised')`));
  await go("/admin");
  ok("…and cannot reach /admin afterwards", (await ev("location.pathname")).startsWith("/admin/login"));

  await fill(admin.email, admin.password);
  ok("admin signs in and lands on /admin", await waitFor(`location.pathname==='/admin' && document.body.innerText.includes('Editions')`));
  ok("dashboard shows the December draft", await ev(`document.body.innerText.includes('Matcha at Mesa — December 2026') && document.body.innerText.includes('Draft')`));
  ok("dashboard shows the admin's role", await ev(`document.body.innerText.toLowerCase().includes('admin') && document.body.innerText.includes('E2E Admin')`));

  await go("/admin/preview/december-2026");
  ok("draft preview renders for the admin (banner says NOT public)", await ev(`document.body.innerText.includes('Admin preview') && document.body.innerText.includes('NOT public')`));
  ok("preview shows the DB-driven content (lead story + student)", await ev(`document.body.innerText.includes('Mesa raises ₹110 crore') && document.body.innerText.includes('Vishrut Ashish')`));
  ok("preview keeps the Matcha masthead", await ev(`document.querySelector('h1')?.textContent.includes('Matcha')`));
  const h = await ev("document.documentElement.scrollHeight");
  for (let y = 0; y < h; y += 400) { await ev("window.scrollTo(0," + y + ")"); await wait(150); }   // trigger lazy images
  await wait(1500);
  const imgs = await ev(`[...document.images].filter(i=>decodeURIComponent(i.src).includes('supabase.co/storage/v1/object/public/newsletter-media/')).map(i=>({ok:i.complete&&i.naturalWidth>0,w:i.naturalWidth}))`);
  ok("images are requested from Supabase Storage and decode correctly", imgs.length >= 3 && imgs.every((i) => i.ok), JSON.stringify(imgs));
  ok("placeholders preserved (mentor role / quote still editable placeholders)", await ev(`document.body.innerText.includes('Role to be added') && document.body.innerText.includes('Why this mentor stands out')`));
  await go("/admin/preview/does-not-exist");
  ok("unknown preview slug → 404, not a crash", await ev(`document.body.innerText.includes('404') || document.body.innerText.toLowerCase().includes('could not be found') || document.body.innerText.includes("couldn't find")`));

  await go("/admin");
  await ev(`[...document.querySelectorAll('button')].find(b=>b.textContent.includes('Sign out')).click()`);
  ok("sign out → back to login", await waitFor(`location.pathname==='/admin/login'`));
  await go("/admin/preview/december-2026");
  ok("after sign out the preview is protected again", (await ev("location.pathname")).startsWith("/admin/login"));
  ws.close();
} catch (e) { fail++; console.error("SCRIPT ERROR:", e.message); }
finally {
  chrome?.kill();
  for (const u of users) await svc.auth.admin.deleteUser(u);
  const left = (await svc.auth.admin.listUsers({ perPage: 200 })).data?.users.filter((u) => u.email?.startsWith("zz-")).length;
  console.log(`\nleftover test users: ${left}\n${pass} passed, ${fail} failed`);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  process.exit(fail ? 1 : 0);
}
