// PURE tests of the revision-review helpers and a STATIC security check of the dashboard code. No database, no network.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { wordDiff, fieldViews, explainRevision, isSampleYear } from "../revision-diff.ts";
import { normaliseFields, canDecideRevisions, isDashboardOnly, UUID } from "../revisions.ts";

const text = (parts, kind) => parts.filter((p) => p.kind === kind).map((p) => p.text).join("").trim();

test("wordDiff marks only the changed words", () => {
  const d = wordDiff("The cat sat down", "The dog sat down");
  assert.equal(text(d, "del"), "cat"); assert.equal(text(d, "add"), "dog");
  assert.equal(d.map((p) => p.text).filter((_, i) => d[i].kind !== "add").join(""), "The cat sat down");
});
test("wordDiff of identical or empty text has no changes; whole-text fallback for huge input", () => {
  assert.ok(wordDiff("same", "same").every((p) => p.kind === "same"));
  assert.deepEqual(wordDiff(null, null), []);
  const big = "w ".repeat(5000);
  assert.deepEqual(wordDiff(big, big + "x").map((p) => p.kind), ["del", "add"]);
});
test("fieldViews separates original, admin-edited current and proposed", () => {
  const story = { headline: "Edited headline", short_description: "s", full_content: "b", external_url: null, ai_original: { headline: "AI headline", short_description: "s", full_content: "b" } };
  const v = fieldViews(story, { proposed_headline: "New headline", proposed_short_description: "s", proposed_full_content: "b2", proposed_external_url: null });
  const by = Object.fromEntries(v.map((x) => [x.field, x]));
  assert.equal(by.headline.original, "AI headline"); assert.equal(by.headline.current, "Edited headline"); assert.equal(by.headline.proposed, "New headline");
  assert.ok(by.headline.adminEdited && by.headline.changed);
  assert.ok(!by.short_description.changed && !by.short_description.adminEdited);
  assert.ok(by.full_content.changed && !by.full_content.adminEdited);
  assert.ok(!by.external_url.changed);
});
test("explainRevision lists closed, remaining and new gaps and ignores junk warnings", () => {
  const e = explainRevision({ currentMissing: [{ field: "publisher" }, { field: "link" }], proposedMissing: [{ field: "link" }, { field: "role_and_company" }], answers: [{ field: "publisher", value: "X" }], warnings: ["w", 3, null] });
  assert.deepEqual([e.closed, e.stillMissing, e.newlyMissing], [["publisher"], ["link"], ["role_and_company"]]);
  assert.deepEqual(e.warnings, ["w"]);
});
test("sample years start at 2090; January 2027 is NOT a sample year", () => {
  assert.ok(isSampleYear(2090) && isSampleYear(2095)); assert.ok(!isSampleYear(2089) && !isSampleYear(2027) && !isSampleYear(null));
});
test("normaliseFields keeps only real fields, once each; ids must be uuids", () => {
  assert.deepEqual(normaliseFields(["headline", "headline", "bogus", "full_content", 5, "status"]), ["headline", "full_content"]);
  assert.deepEqual(normaliseFields(null), []);
  assert.ok(UUID.test("123e4567-e89b-12d3-a456-426614174000")); assert.ok(!UUID.test("1; drop table"));
});
test("only a full admin may decide; editors and anonymous may not", () => {
  assert.equal(canDecideRevisions({ id: "1", name: "a", email: "a@x", role: "admin", slack_user_id: null }).ok, true);
  assert.equal(canDecideRevisions({ id: "2", name: "e", email: "e@x", role: "editor", slack_user_id: null }).ok, false);
  assert.equal(canDecideRevisions(null).ok, false);
});
test("consent and photo clearance are dashboard-only", () => {
  for (const f of ["student_consent", "photo_clearance", "mentor_consent"]) assert.ok(isDashboardOnly(f));
  for (const f of ["publisher", "link", "publication_date"]) assert.ok(!isDashboardOnly(f));
});

// ── static security checks ──
const read = (p) => fs.readFileSync(new URL(p, import.meta.url), "utf8");
const root = "../../../";
test("accept and discard actions require a full admin, a confirmation field and never use the service role", () => {
  const a = read(root + "app/admin/revisions/actions.ts");
  assert.equal((a.match(/requireFullAdmin\(\)/g) ?? []).length, 2);
  assert.ok(a.includes('"accept"') && a.includes('"discard"'));
  assert.ok(!/service|SERVICE|SECRET/.test(a));
  assert.ok(!/publish|slack/i.test(a.replace(/Nothing here approves or publishes anything\./, "")));
});
test("no dashboard code writes automation_settings, the outbox or Slack; none reads secrets", () => {
  const files = ["lib/workflow/revisions.ts", "app/admin/revisions/actions.ts", "components/admin/edition-nav.tsx", "components/admin/overview-cards.tsx"];
  const pages = ["clarifications", "revisions", "revisions/[id]", "activity"].map((n) => `app/admin/(protected)/editions/[slug]/${n}/page.tsx`);
  for (const f of [...files, ...pages]) {
    const s = read(root + f);
    assert.ok(!/from\("automation_settings"\)\s*\.(update|upsert|insert|delete)/.test(s), f);
    assert.ok(!/slack_outbox|SLACK_BOT_TOKEN|SUPABASE_SECRET_KEY|ANTHROPIC_API_KEY|process\.env/.test(s), f);
    assert.ok(!/\.from\("(story_revisions|request_responses|admin_audit_log)"\)\s*\.(update|upsert|insert|delete)/.test(s), `${f} must change revisions only through the database functions`);
  }
  const home = read(root + "app/admin/(protected)/page.tsx");
  assert.ok(!/automation_settings"\)\s*\.(update|upsert|insert|delete)/.test(home));
  assert.ok(!/<form/.test(home), "the protected-settings panel is read only");
});
test("the review page offers accept and discard only behind a full-admin check and a stale check", () => {
  const s = read(root + "app/admin/(protected)/editions/[slug]/revisions/[id]/page.tsx");
  assert.ok(s.includes("canDecideRevisions") && s.includes("stale") && s.includes("confirm-accept") && s.includes("confirm-discard"));
});
