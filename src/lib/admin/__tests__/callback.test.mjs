import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { confirmPageHtml, sameOrigin, usableLink, escapeHtml } from "../callback.ts";

test("L7: the confirmation page posts the token back and never contains a script", () => {
  const html = confirmPageHtml({ tokenHash: "abcdef123456", type: "email" });
  assert.match(html, /<form method="post" action="\/admin\/auth\/callback"/);
  assert.match(html, /name="token_hash" value="abcdef123456"/);
  assert.match(html, /name="type" value="email"/);
  assert.ok(!/<script/i.test(html));
});

test("L7: malformed or unexpected link values are refused, and values are HTML-escaped", () => {
  assert.equal(usableLink({ tokenHash: "abcdef123456", type: "email" }), true);
  assert.equal(usableLink({ tokenHash: "abcdef123456", type: "recovery" }), false);
  assert.equal(usableLink({ tokenHash: "x", type: "email" }), false);
  assert.equal(usableLink({ tokenHash: "\"><script>alert(1)</script>", type: "email" }), false);
  assert.equal(usableLink({ code: "abcdef123456" }), true);
  assert.equal(usableLink({}), false);
  assert.equal(escapeHtml(`"><&'`), "&quot;&gt;&lt;&amp;&#39;");
});

test("L7: the POST must come from this site", () => {
  const h = (o) => new Headers(o);
  assert.equal(sameOrigin(h({ host: "app.example.com", origin: "https://app.example.com" })), true);
  assert.equal(sameOrigin(h({ host: "app.example.com", origin: "https://evil.example.com" })), false);
  assert.equal(sameOrigin(h({ host: "app.example.com", referer: "https://app.example.com/admin/auth/callback?x=1" })), true);
  assert.equal(sameOrigin(h({ host: "app.example.com", referer: "https://evil.example.com/" })), false);
  assert.equal(sameOrigin(h({ host: "app.example.com" })), false, "neither Origin nor Referer");
  assert.equal(sameOrigin(h({ host: "app.example.com", origin: "null" })), false);
  assert.equal(sameOrigin(h({ origin: "https://app.example.com" })), false, "no host to compare with");
  assert.equal(sameOrigin(h({ host: "internal:3000", "x-forwarded-host": "app.example.com", origin: "https://app.example.com" })), true, "behind a proxy");
  assert.equal(sameOrigin(h({ host: "app.example.com", origin: "https://app.example.com.evil.com" })), false);
});

test("L7: the route's GET handler never exchanges the token; only POST does", () => {
  const src = fs.readFileSync("src/app/admin/auth/callback/route.ts", "utf8");
  const get = src.slice(src.indexOf("export async function GET"), src.indexOf("export async function POST"));
  assert.ok(!/verifyOtp|exchangeCodeForSession|createSupabaseServerClient/.test(get), "GET must not touch the token or Auth");
  const post = src.slice(src.indexOf("export async function POST"));
  assert.ok(/verifyOtp/.test(post) && /sameOrigin/.test(post) && /isAdminAccountEmail/.test(post) && /lookupAdmin/.test(post));
  assert.ok(!/"no-referrer" }/.test(src), "with no-referrer a browser may send Origin: null, and the button would be refused");
});
