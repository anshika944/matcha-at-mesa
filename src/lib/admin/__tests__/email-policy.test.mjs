import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { checkAdminInviteEmail, ALLOWED_ADMIN_EMAIL_DOMAINS } from "../email-policy.ts";

test("the only allowed domain is mesaschool.co", () => {
  assert.deepEqual([...ALLOWED_ADMIN_EMAIL_DOMAINS], ["mesaschool.co"]);
});

test("accepts valid @mesaschool.co addresses, normalised to lower case", () => {
  assert.deepEqual(checkAdminInviteEmail("anshika.vishwakarma@mesaschool.co"), { ok: true, email: "anshika.vishwakarma@mesaschool.co" });
  assert.deepEqual(checkAdminInviteEmail("  Nidhi+news@MesaSchool.CO "), { ok: true, email: "nidhi+news@mesaschool.co" });
});

test("rejects consumer and other external domains", () => {
  for (const e of ["a@gmail.com", "a@outlook.com", "a@yahoo.com", "a@hotmail.com", "a@example.org", "a@mesaschool.co.in", "a@mesaschool.com"]) {
    assert.equal(checkAdminInviteEmail(e).ok, false, e);
  }
});

test("rejects subdomains and look-alike domains", () => {
  for (const e of ["a@sub.mesaschool.co", "a@mesaschool.co.evil.com", "a@evilmesaschool.co", "a@mesaschool.co.", "a@-mesaschool.co", "a@mesaschool,co"]) {
    assert.equal(checkAdminInviteEmail(e).ok, false, e);
  }
});

test("rejects tricks with several @ signs, whitespace, quotes and malformed input", () => {
  for (const e of ["a@mesaschool.co@evil.com", "a@evil.com@mesaschool.co", "@mesaschool.co", "mesaschool.co", "a b@mesaschool.co", "\"a@evil.com\"@mesaschool.co",
    "a..b@mesaschool.co", ".a@mesaschool.co", "a.@mesaschool.co", "a@mesaschool.co\n@evil.com", "", "   "]) {
    assert.equal(checkAdminInviteEmail(e).ok, false, JSON.stringify(e));
  }
  for (const e of [undefined, null, 42, {}, []]) assert.equal(checkAdminInviteEmail(e).ok, false);
});

test("rejects overlong addresses", () => {
  assert.equal(checkAdminInviteEmail("a".repeat(250) + "@mesaschool.co").ok, false);
  assert.equal(checkAdminInviteEmail("a".repeat(65) + "@mesaschool.co").ok, false);
  assert.equal(checkAdminInviteEmail("a".repeat(64) + "@mesaschool.co").ok, true); // 64 is the RFC maximum
});

test("a custom list is honoured, so the domain is configured in one place only", () => {
  assert.equal(checkAdminInviteEmail("a@partner.org", ["partner.org"]).ok, true);
  assert.equal(checkAdminInviteEmail("a@mesaschool.co", ["partner.org"]).ok, false);
});

// Domain match must NEVER grant access. M7 uses it only to NARROW access (a second lock behind admin_users), through isAdminAccountEmail.
test("the policy is used as a restriction only: authorisation code never imports the invite check, and never lets a domain match skip admin_users", () => {
  for (const f of ["src/lib/admin/auth.ts", "src/proxy.ts"]) assert.ok(!/email-policy/.test(readFileSync(f, "utf8")), `${f} must not depend on the email policy`);
  for (const f of ["src/app/admin/actions.ts", "src/app/admin/auth/callback/route.ts"]) {
    const t = readFileSync(f, "utf8");
    assert.ok(/isAdminAccountEmail/.test(t), `${f} enforces the domain on the server (M7)`);
    assert.ok(!/checkAdminInviteEmail/.test(t), `${f} uses only the restricting helper`);
  }
  assert.ok(/lookupAdmin/.test(readFileSync("src/app/admin/auth/callback/route.ts", "utf8")), "sign-in still requires an admin_users row");
});

test("the domain string is defined only in the policy file (not hardcoded in scripts or src logic)", () => {
  const hits = [];
  const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) { if (!["node_modules", "__tests__", "seed"].includes(n)) walk(p); } else if (/\.(ts|tsx|mjs)$/.test(n) && !p.endsWith("email-policy.ts") && /["'`]mesaschool\.co["'`]|@mesaschool\.co\b/.test(readFileSync(p, "utf8"))) hits.push(p); } };
  walk("src"); walk("scripts");
  // The login form placeholder is display text only.
  assert.deepEqual(hits.filter((p) => !p.endsWith("login-form.tsx")), []);
});

// ── M7: server-side domain gate for accounts ──
import { isAdminAccountEmail, allowedAccountDomains } from "../email-policy.ts";
const PROD = { NEXT_PUBLIC_SUPABASE_URL: "https://abcd1234.supabase.co" };
const LOCAL = { NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54397" };

test("M7: a real deployment accepts only mesaschool.co accounts", () => {
  assert.equal(isAdminAccountEmail("a@mesaschool.co", PROD), true);
  for (const e of ["a@gmail.com", "a@local.test", "a@sub.mesaschool.co", "a@mesaschool.co.evil.com", "a@mesaschool.co@evil.com", undefined, null, ""]) assert.equal(isAdminAccountEmail(e, PROD), false, String(e));
  assert.deepEqual([...allowedAccountDomains(PROD)], ["mesaschool.co"]);
});

test("M7: local.test is accepted only against the local test backend, and a missing url means strict", () => {
  assert.equal(isAdminAccountEmail("a@local.test", LOCAL), true);
  assert.equal(isAdminAccountEmail("a@local.test", {}), false);
  assert.equal(isAdminAccountEmail("a@local.test", { NEXT_PUBLIC_SUPABASE_URL: "https://127.0.0.1.evil.com" }), false);
  assert.equal(isAdminAccountEmail("a@gmail.com", LOCAL), false);
});
