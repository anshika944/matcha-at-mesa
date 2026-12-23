import test from "node:test";
import assert from "node:assert/strict";
import { buildCsp, securityHeaders, imageRemotePatterns, supabaseOrigin } from "../headers.ts";

const PROD = { NODE_ENV: "production", NEXT_PUBLIC_SUPABASE_URL: "https://abcd1234.supabase.co" };
const get = (h, k) => h.find((x) => x.key === k)?.value;

test("M5: production headers include CSP, framing, sniffing, referrer, permissions and HSTS", () => {
  const h = securityHeaders(PROD);
  for (const k of ["Content-Security-Policy", "X-Frame-Options", "X-Content-Type-Options", "Referrer-Policy", "Permissions-Policy", "Strict-Transport-Security"])
    assert.ok(get(h, k), `${k} is set`);
  assert.equal(get(h, "X-Frame-Options"), "DENY");
  assert.equal(get(h, "X-Content-Type-Options"), "nosniff");
  assert.match(get(h, "Strict-Transport-Security"), /max-age=\d{7,}/);
  assert.match(get(h, "Permissions-Policy"), /camera=\(\)/);
});

test("M5: the CSP forbids framing, plugins and foreign form or base targets, and allows only this site and the pinned Supabase project", () => {
  const csp = buildCsp(PROD);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /base-uri 'self'/);
  assert.match(csp, /form-action 'self'/);
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /connect-src 'self' https:\/\/abcd1234\.supabase\.co wss:\/\/abcd1234\.supabase\.co/);
  assert.match(csp, /upgrade-insecure-requests/);
  assert.ok(!/unsafe-eval/.test(csp), "no eval in production");
  assert.ok(!/\*\.supabase\.co|\bhttps:\s|\s\*\s/.test(csp), "no wildcard sources");
});

test("M5: development adds eval and local sockets only, and never HSTS", () => {
  const dev = { NODE_ENV: "development", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54399" };
  assert.match(buildCsp(dev), /unsafe-eval/);
  assert.ok(!get(securityHeaders(dev), "Strict-Transport-Security"));
  assert.ok(!/upgrade-insecure-requests/.test(buildCsp(dev)));
});

test("M5: without a Supabase url the CSP still holds and names no foreign origin", () => {
  const csp = buildCsp({ NODE_ENV: "production" });
  assert.ok(!/https?:\/\//.test(csp));
});

test("L6: the image host is pinned to the configured project, not every supabase.co project", () => {
  assert.deepEqual(imageRemotePatterns(PROD), [{ protocol: "https", hostname: "abcd1234.supabase.co", pathname: "/storage/v1/object/public/**" }]);
  assert.ok(imageRemotePatterns(PROD).every((p) => !p.hostname.includes("*")));
});

test("L6: plain http is accepted only for the local test backend, and a missing or invalid url gives no pattern", () => {
  assert.deepEqual(imageRemotePatterns({ NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54397" }), [{ protocol: "http", hostname: "127.0.0.1", port: "54397", pathname: "/storage/v1/object/public/**" }]);
  assert.deepEqual(imageRemotePatterns({ NEXT_PUBLIC_SUPABASE_URL: "http://evil.example.com" }), []);
  assert.deepEqual(imageRemotePatterns({}), []);
  assert.deepEqual(imageRemotePatterns({ NEXT_PUBLIC_SUPABASE_URL: "not a url" }), []);
  assert.equal(supabaseOrigin({ NEXT_PUBLIC_SUPABASE_URL: "javascript:alert(1)" }), null);
});

test("M5/L6: next.config.ts wires both in", async () => {
  const prev = { ...process.env };
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "https://abcd1234.supabase.co", NODE_ENV: "production" });
  try {
    const cfg = (await import("../../../../next.config.ts")).default;
    const rules = await cfg.headers();
    assert.equal(rules[0].source, "/:path*");
    assert.ok(rules[0].headers.some((h) => h.key === "Content-Security-Policy"));
    assert.equal(cfg.images.remotePatterns[0].hostname, "abcd1234.supabase.co");
  } finally { for (const k of Object.keys(process.env)) if (!(k in prev)) delete process.env[k]; Object.assign(process.env, prev); }
});

test("M5: a local production build against an http backend is not forced onto https", () => {
  assert.ok(!/upgrade-insecure-requests/.test(buildCsp({ NODE_ENV: "production", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:1" })));
});
