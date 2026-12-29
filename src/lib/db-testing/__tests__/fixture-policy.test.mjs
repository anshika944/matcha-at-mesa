// Phase 5 regression: the sample-data policy for test and browser fixtures.
//   * Every synthetic edition fixture uses a SAMPLE year (2090 to 2100).
//   * Years 2028 to 2089 never appear in an edition fixture, except in the files listed in REAL_YEAR_FILES, which must publish an edition
//     (the database refuses to publish a sample edition, so a publish-path test needs a real-year edition in a production-equivalent database).
//     Those files may build such a database ONLY through src/lib/db-testing/isolation.mjs (in memory, network blocked, environment and credentials checked, destroyed after each test).
//   * The real protected slugs (december-2026, january-2027) and their digests appear only in PROTECTED_FILES, which test their protection or the real pipeline.
// Static scan only: nothing here runs a database or touches the network.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = new URL("../../../../", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const REAL_YEAR_FILES = new Set([
  "src/lib/db-testing/__tests__/phase5-step2-db.test.mjs",
  "src/lib/pipeline/__tests__/slack-approval-e2e.test.mjs",
  "src/lib/db-testing/__tests__/outbox.test.mjs",
  "src/lib/pipeline/__tests__/publish-3f-e2e.test.mjs",
  "src/lib/db-testing/__tests__/isolation.test.mjs",
  "src/lib/pipeline/__tests__/full-workflow-e2e.test.mjs",
  "src/lib/pipeline/__tests__/source-workflow-e2e.test.mjs",   // the source-channel workflow, through to publication
]);
const PROTECTED_FILES = new Set([
  "src/lib/db-testing/__tests__/phase5-step2-db.test.mjs", "src/lib/db-testing/__tests__/phase5-step1-db.test.mjs", "src/lib/db-testing/__tests__/outbox.test.mjs",
  "src/lib/db-testing/__tests__/clarify-db.test.mjs", "src/lib/db-testing/__tests__/rollback-3d.test.mjs", "src/lib/db-testing/__tests__/fixture-policy.test.mjs",
  "src/lib/pipeline/__tests__/e2e.test.mjs", "src/lib/pipeline/__tests__/clarify-e2e.test.mjs", "src/lib/pipeline/__tests__/notify-e2e.test.mjs", "src/lib/pipeline/__tests__/publish-3f-e2e.test.mjs",
]);
const MONTH = "(?:january|february|march|april|may|june|july|august|september|october|november|december)";
// the places an edition year is written in a fixture: a slug, a digest id, an edition key, a year column or variable
const YEAR_PATTERNS = [
  new RegExp(`\\b${MONTH}-(20\\d\\d)\\b`, "g"), /\bMBD-(20\d\d)-/g, /['"`](20\d\d)-\d\d['"`]/g, /\byear\s*[=:]\s*(20\d\d)\b/g, /\bmonth,\s*year[^)]*\)\s*values[^)]*,\s*(20\d\d)\s*,/g,
  /,\s*(20\d\d),\s*'(?:draft|published|approved)/g, /\b(20\d\d)\s*\+\s*(?:n|Math)/g,
];

function files() {
  const out = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== "node_modules" && !e.name.startsWith(".")) walk(p); } else if (/\.mjs$/.test(e.name) && (/__tests__/.test(p) || /scripts[\\/]browser-/.test(p))) out.push(p); } };
  walk(path.join(ROOT, "src")); walk(path.join(ROOT, "scripts"));
  return out;
}
const years = (txt) => { const found = []; for (const re of YEAR_PATTERNS) for (const m of txt.matchAll(re)) found.push(Number(m[1])); return [...new Set(found)]; };

test("fixture policy: no edition fixture uses a year between 2028 and 2089, except the publish-path files", () => {
  const bad = [];
  for (const f of files()) {
    const rel = path.relative(ROOT, f).replaceAll("\\", "/");
    if (REAL_YEAR_FILES.has(rel) || rel.endsWith("fixture-policy.test.mjs")) continue;
    const low = years(fs.readFileSync(f, "utf8")).filter((y) => y >= 2028 && y <= 2089);
    if (low.length) bad.push(`${rel}: ${[...new Set(low)].join(", ")}`);
  }
  assert.deepEqual(bad, []);
});

test("fixture policy: the real protected slugs and digests appear only in the files that test their protection or the real pipeline", () => {
  const bad = [];
  for (const f of files()) {
    const rel = path.relative(ROOT, f).replaceAll("\\", "/");
    if (PROTECTED_FILES.has(rel)) continue;
    const txt = fs.readFileSync(f, "utf8");
    if (!/freshDb\(|scripts[\\/]browser-/.test(f + txt)) continue;      // pure parser and unit tests carry no database fixture
    if (/january-2027|MBD-2027-01|'2027-01'/.test(txt)) bad.push(rel);
  }
  assert.deepEqual(bad, [], "January 2027 must never be used as sample data");
});

test("fixture policy: browser suites seed sample years only (2090 and later)", () => {
  for (const f of files().filter((x) => /scripts[\\/]browser-/.test(x))) {
    const ys = years(fs.readFileSync(f, "utf8")).filter((y) => y < 2090 && y !== 2026);
    assert.deepEqual(ys, [], path.basename(f));
  }
});

test("fixture policy: the allowlists name files that exist (a rename cannot silently widen the exception)", () => {
  for (const rel of [...REAL_YEAR_FILES, ...PROTECTED_FILES]) assert.ok(fs.existsSync(path.join(ROOT, rel)), rel);
});

test("fixture policy: the scanner itself catches a bad fixture", () => {
  assert.deepEqual(years("slug = 'march-2044'; MBD-2051-01-2051; year = 2060 + n; ok march-2095").sort(), [2044, 2051, 2060, 2095]);
  assert.deepEqual(years("nothing here, 2031 in prose"), []);
});

test("fixture policy: every real-year file builds its publish databases only through the isolation module, and always destroys them", () => {
  for (const rel of REAL_YEAR_FILES) {
    const txt = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.match(txt, /createIsolatedProductionDb/, `${rel} must use the isolated production database`);
    if (rel.endsWith("isolation.test.mjs")) continue;   // it names fake service endpoints on purpose, to prove they are refused
    assert.match(txt, /afterEach\(|t\.after\(destroyAll\)/, `${rel} must destroy what it created`);
    assert.match(txt, /closeIsolated\(\)/, `${rel} must call closeIsolated`);
    assert.ok(!/\bfetch\(|https?:\/\/(?!127\.0\.0\.1|localhost)[a-z0-9.-]+\.(com|co|io|app)/i.test(txt.replace(/MBD-|example\.(test|com)|mesaschool/g, "")), `${rel} must not reach for the network`);
    assert.ok(!/SUPABASE_URL|SLACK_BOT_TOKEN|ANTHROPIC_API_KEY/.test(txt.replace(/process\.env\.FEATURE_[A-Z]+/g, "")), `${rel} must not configure services`);
  }
  assert.ok(fs.existsSync(path.join(ROOT, "src/lib/db-testing/isolation.mjs")));
});
