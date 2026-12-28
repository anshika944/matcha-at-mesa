import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const digestDir = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const srcRoot = join(digestDir, "..", "..", "..");           // .../src
const parserSource = readFileSync(join(digestDir, "parse-digest.ts"), "utf8");

const walk = (dir) =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });

test("the parser imports nothing except zod (no Slack, Supabase, Next, fs, network or relative modules)", () => {
  const imports = [...parserSource.matchAll(/^\s*import\s[^;]*?from\s+["']([^"']+)["']/gm)].map((m) => m[1]);
  assert.deepEqual(imports, ["zod"]);
  assert.ok(!/\brequire\(|import\(/.test(parserSource), "no dynamic imports");
});

test("the parser touches no environment, network, filesystem or database APIs", () => {
  const code = parserSource.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
  for (const banned of ["process.env", "fetch(", "XMLHttpRequest", "WebSocket", "node:fs", "node:http", "slack.com/api", "SLACK_BOT_TOKEN", "supabase", "createClient", "next/", "server-only"]) {
    assert.ok(!code.includes(banned), `parser must not reference "${banned}"`);
  }
});

test("no production source file imports the fixtures or tests", () => {
  const offenders = [];
  for (const file of walk(srcRoot)) {
    const rel = relative(srcRoot, file).split(sep).join("/");
    if (rel.includes("__tests__/") || rel.includes("__fixtures__/")) continue;
    if (!/\.(ts|tsx|js|jsx|mjs|css)$/.test(file)) continue;
    const text = readFileSync(file, "utf8");
    if (/__fixtures__|__tests__|digest-fixtures/.test(text)) offenders.push(rel);
  }
  assert.deepEqual(offenders, []);
});

test("only the ingestion module imports the parser; routes, components and the Supabase layer do not", () => {
  // Ingestion (src/lib/slack/ingest/) and the pipeline (src/lib/pipeline/) are the approved consumers. Anything else importing the parser is a new, unreviewed path.
  const importers = [];
  for (const file of walk(srcRoot)) {
    const rel = relative(srcRoot, file).split(sep).join("/");
    if (rel.startsWith("lib/slack/digest/") || rel.startsWith("lib/slack/ingest/") || rel.startsWith("lib/pipeline/")) continue;
    if (!/\.(ts|tsx|mjs|js)$/.test(file)) continue;
    if (/parse-digest/.test(readFileSync(file, "utf8"))) importers.push(rel);
  }
  // Direct collection (reviewed 28 Dec 2026) shares the item types and small helpers, but must never parse a digest itself.
  assert.deepEqual(importers, ["lib/collect/collect.ts"]);
  assert.doesNotMatch(readFileSync(join(srcRoot, "lib/collect/collect.ts"), "utf8"), /\bparseDigest\w*/);
});

test("every fixture digest id is explicitly marked unless built unmarked in memory", () => {
  const fixtures = readFileSync(join(digestDir, "__fixtures__", "digest-fixtures.mjs"), "utf8");
  assert.match(fixtures, /FIXTURE-MBD-2027-01-20261220/);
  assert.match(fixtures, /test: true/);
  // no fixture file may hold real Slack identifiers of people or the real routine's output
  for (const real of ["U0B2DH0MZ2A", "U0C3CJ4NT52"]) assert.ok(!fixtures.includes(real), `fixtures must not embed real approver id ${real}`);
});
