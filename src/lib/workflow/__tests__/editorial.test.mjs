import test from "node:test";
import assert from "node:assert/strict";
import {
  APPROVER_SLACK_IDS, canApprove, contentHash, evaluateDecision, approvalState, approvalsToInvalidate, editionBlockers,
  buildMissingContentRequest, canTransition, canPublish, pickWithdrawTarget, canRollback, canEditStory,
} from "../editorial.ts";
import { flags } from "../../flags.ts";

const NIDHI = { adminId: "a1", role: "admin", slackUserId: "U0B2DH0MZ2A" };
const ANSHIKA = { adminId: "a2", role: "admin", slackUserId: "U0C3CJ4NT52" };
const NOW = new Date("2027-01-02T10:00:00Z");
const ed = { title: "Jan", tagline: "t", intro: "i", cover_image: null, cover_alt: null };
const sec = [{ id: "sec1", section_key: "news", settings: {} }];
const story = (over = {}) => ({ id: "st1", section_id: "sec1", headline: "H", short_description: "S", full_content: null, image_path: null, image_alt: null, external_url: null, event_date_label: null, is_featured: false, display_order: 0, payload: {}, deleted_at: null, ...over });
const H = contentHash(ed, sec, [story()]);
const decide = (over = {}) => evaluateDecision({ decision: "approved", scope: "edition", targetId: "e1", actor: NIDHI, currentHash: H, existing: [], invalidations: [], now: NOW, ...over });

// ── identity ──
test("only the two configured Slack IDs can approve; identity is by ID", () => {
  assert.deepEqual([...APPROVER_SLACK_IDS], ["U0B2DH0MZ2A", "U0C3CJ4NT52"]);
  assert.equal(canApprove(NIDHI).ok, true);
  assert.equal(canApprove(ANSHIKA).ok, true);
  assert.equal(canApprove({ adminId: "x", role: "admin", slackUserId: "U0ARV4NN000" }).code, "NOT_AN_APPROVER");   // the routine's account cannot approve
  assert.equal(canApprove({ adminId: "x", role: "admin", slackUserId: null }).code, "NO_SLACK_IDENTITY");
  assert.equal(canApprove({ adminId: "x", role: "editor", slackUserId: "U0B2DH0MZ2A" }).code, "NOT_FULL_ADMIN");
  assert.equal(canApprove(null).code, "NOT_SIGNED_IN");
  assert.equal(canApprove({ adminId: "x", role: "admin", slackUserId: "Nidhi J", name: "Nidhi J" }).code, "NOT_AN_APPROVER");   // names never count
});

// ── approval records ──
test("an authorised approval is recorded with hash, Slack ID and expiry", () => {
  const r = decide();
  assert.equal(r.ok, true);
  assert.equal(r.record.content_hash, H); assert.equal(r.record.slack_user_id, "U0B2DH0MZ2A");
  assert.equal(new Date(r.record.expires_at).getTime() - NOW.getTime(), 168 * 3600_000);
});
test("rejections and change requests need a reason and carry no expiry", () => {
  assert.equal(decide({ decision: "rejected" }).code, "COMMENT_REQUIRED");
  const r = decide({ decision: "changes_requested", comment: " fix photo " });
  assert.equal(r.record.comments, "fix photo"); assert.equal(r.record.expires_at, null);
});
test("unauthorised actors are refused", () => {
  assert.equal(decide({ actor: { adminId: "x", role: "editor", slackUserId: "U0B2DH0MZ2A" } }).ok, false);
  assert.equal(decide({ actor: null }).ok, false);
});
test("first valid decision wins; a later one on the same content is refused", () => {
  const first = decide().record;
  const existing = [{ ...first, id: "ap1" }];
  assert.equal(decide({ actor: ANSHIKA, decision: "rejected", comment: "no", existing }).code, "ALREADY_DECIDED");
});
test("a decision on a different story or scope does not block", () => {
  const first = { ...decide({ scope: "story", targetId: "st1" }).record, id: "ap1" };
  assert.equal(decide({ scope: "story", targetId: "st2", existing: [first] }).ok, true);
  assert.equal(decide({ scope: "edition", existing: [first] }).ok, true);
});

// ── invalidation + expiry ──
test("content change invalidates the approval (hash no longer matches)", () => {
  const rec = { ...decide().record, id: "ap1" };
  const H2 = contentHash(ed, sec, [story({ headline: "Changed" })]);
  assert.equal(approvalState(rec, H, [], NOW), "valid");
  assert.equal(approvalState(rec, H2, [], NOW), "stale");
  assert.deepEqual(approvalsToInvalidate([rec], H2, [], NOW), [{ approval_id: "ap1", reason: "content_changed" }]);
  assert.equal(decide({ currentHash: H2, existing: [rec] }).ok, true);          // a fresh approval of the new content is allowed
});
test("approvals expire", () => {
  const rec = { ...decide({ expiryHours: 1 }).record, id: "ap1" };
  const later = new Date(NOW.getTime() + 2 * 3600_000);
  assert.equal(approvalState(rec, H, [], later), "expired");
  assert.equal(approvalsToInvalidate([rec], H, [], later)[0].reason, "expired");
});
test("an explicitly invalidated approval no longer blocks or counts", () => {
  const rec = { ...decide().record, id: "ap1" };
  const inv = [{ approval_id: "ap1", reason: "withdrawn" }];
  assert.equal(approvalState(rec, H, inv, NOW), "invalidated");
  assert.equal(decide({ existing: [rec], invalidations: inv }).ok, true);
});
test("content hash ignores status/ordering noise but reflects every visible field", () => {
  assert.equal(H, contentHash(ed, sec, [story(), story({ id: "st0", deleted_at: "2027-01-01" })]));          // deleted stories do not count
  assert.equal(contentHash(ed, sec, [story({ id: "b" }), story({ id: "a" })]), contentHash(ed, sec, [story({ id: "a" }), story({ id: "b" })]));
  for (const change of [{ headline: "x" }, { short_description: "x" }, { full_content: "x" }, { image_path: "x.jpg" }, { image_alt: "x" }, { external_url: "https://x.y" }, { payload: { a: 1 } }, { display_order: 3 }, { is_featured: true }]) {
    assert.notEqual(contentHash(ed, sec, [story(change)]), H, JSON.stringify(change));
  }
  assert.notEqual(contentHash({ ...ed, intro: "new" }, sec, [story()]), H);
  assert.equal(contentHash(ed, sec, [story({ payload: { b: 1, a: 2 } })]), contentHash(ed, sec, [story({ payload: { a: 2, b: 1 } })]));   // key order is irrelevant
});

// ── edition blockers ──
test("edition approval is blocked by pending stories, uncleared images, unverified sources and open requests", () => {
  const ok = { id: "1", headline: "A", editorial_status: "approved", deleted_at: null, image_path: null, imageCleared: null, sourcesVerified: true };
  assert.deepEqual(editionBlockers([ok], []), []);
  assert.match(editionBlockers([], [])[0], /No story has been approved/);
  assert.ok(editionBlockers([ok, { ...ok, id: "2", editorial_status: "awaiting_review" }], []).some((b) => /awaiting review/.test(b)));
  assert.ok(editionBlockers([{ ...ok, image_path: "x.jpg", imageCleared: false }], []).some((b) => /not cleared/.test(b)));
  assert.ok(editionBlockers([{ ...ok, sourcesVerified: false }], []).some((b) => /not verified/.test(b)));
  assert.ok(editionBlockers([ok], [{ id: "r", request_status: "pending" }]).some((b) => /missing-content/.test(b)));
  assert.deepEqual(editionBlockers([ok, { ...ok, id: "3", editorial_status: "rejected" }], [{ id: "r", request_status: "resolved" }]), []);
});

// ── missing content ──
test("missing-content requests are structured, linked, addressed by Slack ID and only DRAFTED", () => {
  const r = buildMissingContentRequest({ editionId: "e1", sectionId: "sec1", storyId: "st1", headline: "Priya wins", missing: [{ field: "student_consent", why: "Need consent" }] });
  assert.equal(r.request_status, "pending"); assert.equal(r.story_id, "st1");
  assert.equal(r.requested_from, "U0B2DH0MZ2A,U0C3CJ4NT52");
  assert.match(r.draft_message, /Priya wins/);
  assert.equal(r.fields_needed[0].field, "student_consent");
});
test("missing-content state machine: pending -> responded -> resolved; 'sent' is never entered", () => {
  assert.equal(canTransition("pending", "responded"), true);
  assert.equal(canTransition("responded", "resolved"), true);
  assert.equal(canTransition("pending", "resolved"), false);
  assert.equal(canTransition("resolved", "pending"), false);
  assert.equal(canTransition("pending", "sent"), false);
});

// ── publishing ──
const approvedRec = () => ({ ...decide().record, id: "ap1" });
const pub = (over = {}) => ({ edition: { id: "e1", slug: "january-2027", status: "approved" }, actor: NIDHI, publishingEnabled: true, currentHash: H, editionApprovals: [approvedRec()], invalidations: [], now: NOW, confirmSlug: "january-2027", ...over });
test("publishing succeeds only when approved, current, confirmed, enabled and by a full admin", () => {
  assert.equal(canPublish(pub()).ok, true);
  assert.equal(canPublish(pub({ publishingEnabled: false })).code, "PUBLISHING_DISABLED");
  assert.equal(canPublish(pub({ actor: { ...NIDHI, role: "editor" } })).code, "NOT_FULL_ADMIN");
  assert.equal(canPublish(pub({ actor: null })).code, "NOT_SIGNED_IN");
  assert.equal(canPublish(pub({ confirmSlug: "" })).code, "CONFIRMATION_MISMATCH");
  assert.equal(canPublish(pub({ edition: { id: "e1", slug: "january-2027", status: "draft_generated" } })).code, "NOT_APPROVED");
  assert.equal(canPublish(pub({ editionApprovals: [] })).code, "APPROVAL_NOT_CURRENT");
});
test("publishing refuses stale or expired approvals", () => {
  assert.equal(canPublish(pub({ currentHash: "different" })).code, "APPROVAL_NOT_CURRENT");
  assert.equal(canPublish(pub({ now: new Date(NOW.getTime() + 200 * 3600_000) })).code, "APPROVAL_NOT_CURRENT");
  assert.equal(canPublish(pub({ invalidations: [{ approval_id: "ap1", reason: "withdrawn" }] })).code, "APPROVAL_NOT_CURRENT");
});
test("the December 2026 seed edition is protected from publish and edit", () => {
  assert.equal(canPublish(pub({ edition: { id: "d", slug: "december-2026", status: "approved" }, confirmSlug: "december-2026" })).code, "PROTECTED_EDITION");
  assert.equal(canEditStory({ actor: NIDHI, editionSlug: "december-2026", editionStatus: "published" }).code, "PROTECTED_EDITION");
});
test("rollback withdraws the most recent non-protected published edition and never December 2026", () => {
  const live = [
    { edition_id: "dec", slug: "december-2026", published_at: "2026-12-05" },
    { edition_id: "jan", slug: "january-2027", published_at: "2027-01-05" },
    { edition_id: "feb", slug: "february-2027", published_at: "2027-02-05" },
  ];
  assert.equal(pickWithdrawTarget(live).id, "feb");
  assert.equal(pickWithdrawTarget([live[0]]).code, "NOTHING_TO_ROLL_BACK");
  assert.equal(pickWithdrawTarget([]).code, "NOTHING_TO_ROLL_BACK");
  assert.equal(canRollback({ actor: NIDHI, publishingEnabled: false }).code, "PUBLISHING_DISABLED");
  assert.equal(canRollback({ actor: { ...NIDHI, role: "editor" }, publishingEnabled: true }).code, "NOT_FULL_ADMIN");
});
test("published and archived editions cannot be edited", () => {
  assert.equal(canEditStory({ actor: NIDHI, editionSlug: "january-2027", editionStatus: "published" }).code, "EDITION_LOCKED");
  assert.equal(canEditStory({ actor: NIDHI, editionSlug: "january-2027", editionStatus: "draft_generated" }).ok, true);
});

// ── feature flags ──
test("every integration flag is off by default and only '1'/'true' turns it on", () => {
  assert.deepEqual([flags.slackIngest({}), flags.dbIngest({}), flags.approvals({}), flags.publishing({}), flags.notifyQueue({}), flags.clarifyReplies({}), flags.aiProvider({})], [false, false, false, false, false, false, "mock"]);
  assert.equal(flags.publishing({ FEATURE_PUBLISHING: "1" }), true);
  assert.equal(flags.publishing({ FEATURE_PUBLISHING: "yes" }), false);
  assert.equal(flags.aiProvider({ AI_PROVIDER: "anthropic" }), "anthropic");
});

test("contentHash ignores status, version and timestamps even when a whole database row is passed", async () => {
  const { contentHash } = await import("../editorial.ts");
  const base = { title: "T", tagline: null, intro: null, cover_image: null, cover_alt: null };
  const a = contentHash(base, [], []);
  const row = { ...base, status: "approved", content_version: 7, updated_at: "2027-01-01", approved_by: "x", approved_at: "2027-01-02", content_changed_at: "2027-01-03" };
  assert.equal(contentHash(row, [], []), a);
  assert.notEqual(contentHash({ ...base, title: "T2" }, [], []), a);
});

test("Phase 5: an expired request still blocks approval (as in migration 3f) until a person re-opens or cancels it", () => {
  const ok = { id: "1", headline: "H", editorial_status: "approved", deleted_at: null, image_path: null, imageCleared: null, sourcesVerified: true };
  assert.deepEqual(editionBlockers([ok], [{ id: "r", request_status: "cancelled" }]), []);
  assert.match(editionBlockers([ok], [{ id: "r", request_status: "expired" }])[0], /1 missing-content request\(s\) are still open/);
  assert.equal(canTransition("expired", "cancelled"), true);
  assert.equal(canTransition("expired", "pending"), true);
  assert.equal(canTransition("expired", "resolved"), false);
  assert.equal(canTransition("cancelled", "pending"), false);
});
