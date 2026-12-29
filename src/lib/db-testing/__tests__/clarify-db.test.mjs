// DATABASE tests for proposed migration 3e (clarification answers + proposal-first revisions), in PGlite only.
// Real migrations 1, 2, 3a, 3b, 3d, 3e; real roles, RLS and triggers. Nothing here touches Supabase, Slack or the network.
import test, { before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { freshDb, as, addAdmin, sampleSlot } from "../harness.mjs";

const NIDHI = "U0B2DH0MZ2A", ANSHIKA = "U0C3CJ4NT52", CH = "C0CN3CL9Y1Z", SRC = "C04RK5MMX18";
const sql = (f) => fs.readFileSync(new URL(`../../../../supabase/proposed/${f}`, import.meta.url), "utf8");
let db, adminA, editor, n = 0;
const svc = async (q, p = []) => { await db.exec("set role service_role"); try { return (await db.query(q, p)).rows; } finally { await db.exec("reset role"); } };
const asUser = (u, q, p = []) => as(db, "authenticated", u.userId ?? u, async (d) => (await d.query(q, p)).rows);
const asAnon = (q, p = []) => as(db, "anon", null, async (d) => (await d.query(q, p)).rows);

before(async () => {
  db = await freshDb(["m1", "m2", "p3a", "p3b", "p3d", "p3e"], { sample: true });
  adminA = await addAdmin(db, { role: "admin", slack: ANSHIKA, name: "Anshika" });
  await addAdmin(db, { role: "admin", slack: NIDHI, name: "Nidhi" });
  editor = await addAdmin(db, { role: "editor", slack: null, name: "Editor" });
});

/** An edition with a drafted digest, ONE story that needs the given fields, a request and a SENT outbox message (slack ts 1800000001.000100). */
async function world({ fields = ["publisher", "link"], edStatus = "draft_generated", storyStatus = "draft", december = false } = {}) {
  n++;
  const { year, mo, mm, slug: s } = sampleSlot(n);
  const ed = (await svc("insert into public.newsletter_editions (title, slug, month, year, status) values ($1,$2,$3,$4,'draft') returning id", [`T ${s}`, s, mo, year]))[0];
  const sec = (await svc("select id from public.newsletter_sections where edition_id=$1 and section_key='news'", [ed.id]))[0].id;
  const st = (await svc(`insert into public.newsletter_stories (edition_id, section_id, story_type, headline, short_description, full_content, source_type, editorial_status, content_origin, display_order, missing_info)
    values ($1,$2,'news','Original headline','Original summary text here.','Original body','slack',$3,'ai_generated',1,$4) returning id`,
    [ed.id, sec, storyStatus, JSON.stringify(fields.map((f) => ({ field: f, why: "x", origin: "rule" })))]))[0].id;
  const digestId = `MBD-${year}-${mm}-${year}${mm}01`, root = `18${String(n).padStart(8, "0")}.000100`;
  await svc("insert into public.slack_digests (digest_id, edition_key, edition_id, channel_id, root_ts, poster_user_id, poster_app_id, header, ingest_status) values ($1,$2,$3,$4,$5,'U0ARV4NN000','A08SF47R6P4','{}'::jsonb,'drafted')",
    [digestId, `${year}-${mm}`, ed.id, CH, root]);
  const digestRow = (await svc("select id from public.slack_digests where digest_id=$1", [digestId]))[0].id;
  const ref = `${year}-${mm}-001`, obTs = `1800000001.${String(n).padStart(6, "0")}`;
  await svc("insert into public.digest_items (digest_row_id, ref, section_key, summary_ai, parsed, story_id, processing_status) values ($1,$2,'news','s','{}'::jsonb,$3,'needs_info')", [digestRow, ref, st]);
  const ob = (await svc("insert into public.slack_outbox (kind, dedupe_key, digest_id, channel_id, thread_ts, body) values ('missing_info_request',$1,$2,$3,$4,'x') returning id", [`k${n}`, digestId, CH, root]))[0].id;
  await svc("update public.slack_outbox set status='sending', attempts=1, claimed_at=now() where id=$1", [ob]);
  await svc("update public.slack_outbox set status='sent', slack_ts=$2, sent_at=now() where id=$1", [ob, obTs]);
  const rq = (await svc(`insert into public.missing_content_requests (edition_id, section_id, story_id, request_description, requested_from, fields_needed, digest_id, digest_item_ref, request_key, request_status, outbox_id)
    values ($1,$2,$3,'d','x',$4,$5,$6,$7,'sent',$8) returning id`,
    [ed.id, sec, st, JSON.stringify(fields.map((f) => ({ field: f, why: "x" }))), digestId, ref, `${digestId}:${ref}`, ob]))[0].id;
  if (edStatus !== "draft") await svc("update public.newsletter_editions set status=$1 where id=$2", [edStatus, ed.id]);
  if (december) {   // the outbox guard refuses to queue for december-2026, so the edition is renamed only AFTER the world exists
    await svc("update public.newsletter_editions set slug = 'old-' || $1 where slug='december-2026'", [String(3000 + n)]);
    await svc("update public.newsletter_editions set slug='december-2026' where id=$1", [ed.id]);
  }
  return { edId: ed.id, slug: s, storyId: st, digestId, root, ref, reqId: rq, obId: ob, obTs };
}
let msg = 0;
const mts = () => `1800000${String(100 + ++msg).padStart(3, "0")}.000100`;
const clar = (w, o = {}) => svc("select public.apply_clarification($1::jsonb) as r", [JSON.stringify({
  channel: CH, thread_ts: w.root, message_ts: mts(), user: ANSHIKA, ref: w.ref, field: "publisher", value: "The Example Times", message_at: "2027-01-15T09:00:00Z", ...o })]).then((r) => r[0].r);
const count = async (t, where = "true") => (await svc(`select count(*)::int c from public.${t} where ${where}`))[0].c;
const reason = (r) => `${r.result}:${r.reason ?? ""}`;

// ═════════════════════════ clarification answers ═════════════════════════
test("a valid answer from an approver is stored, audited, and the request moves on only when every answerable field is answered", async () => {
  const w = await world();
  const a = await clar(w);
  assert.deepEqual([a.result, a.all_answered], ["accepted", false]);
  assert.equal((await svc("select request_status from public.missing_content_requests where id=$1", [w.reqId]))[0].request_status, "sent");
  const b = await clar(w, { field: "link", value: "https://example.com/story" });
  assert.deepEqual([b.result, b.all_answered], ["accepted", true]);
  assert.equal((await svc("select request_status, responded_at is not null r from public.missing_content_requests where id=$1", [w.reqId]))[0].request_status, "responded");
  assert.equal(await count("request_responses", `request_id='${w.reqId}'`), 2);
  assert.equal(await count("slack_reply_audit", `digest_id='${w.digestId}' and outcome='accepted'`), 2);
  const st = (await svc("select headline, editorial_status from public.newsletter_stories where id=$1", [w.storyId]))[0];
  assert.deepEqual({ ...st }, { headline: "Original headline", editorial_status: "draft" }, "an answer never edits or approves the story");
});

test("the database refuses every invalid reply, with a reason, and records only reason codes (never the text)", async () => {
  const w = await world({ fields: ["publisher", "link", "student_consent"] });
  const cases = [
    [{ user: "U0STRANGER1" }, "ignored:unauthorised_user"],
    [{ user: "U0ARV4NN000" }, "ignored:unauthorised_user"],                                   // the digest poster is not an approver
    [{ ref: "2099-01-999" }, "ignored:unknown_request"],
    [{ field: "role_and_company", value: "x" }, "ignored:field_not_requested"],
    [{ field: "student_consent", value: "yes" }, "ignored:dashboard_only_field"],
    [{ value: "<@U0B2DH0MZ2A> hi" }, "ignored:invalid_value"],
    [{ value: "x`y" }, "ignored:invalid_value"],
    [{ value: "" }, "ignored:invalid_value"],
    [{ value: "z".repeat(501) }, "ignored:invalid_value"],
    [{ value: null, local_reason: "private_data" }, "ignored:private_data"],
    [{ value: null, local_reason: "suspicious_text" }, "ignored:suspicious_text"],
    [{ value: "ok", local_reason: "Bad Reason!" }, "accepted:"],                              // a malformed reason is not trusted; the value itself is valid
    [{ message_ts: "__OBTS__" }, "ignored:predates_request"],                                 // the request message itself
    [{ message_ts: "1700000000.000100" }, "ignored:predates_request"],
  ];
  for (const [o, want] of cases) assert.equal(reason(await clar(w, o.message_ts === "__OBTS__" ? { ...o, message_ts: w.obTs } : o)), want, JSON.stringify(o));
  const accepted = await count("request_responses");
  assert.equal(accepted >= 1, true);
  const dump = JSON.stringify(await svc("select * from public.slack_reply_audit"));
  for (const secret of ["<@U0B2DH0MZ2A> hi", "The Example Times"]) assert.ok(!dump.includes(secret), "no reply text in the audit");
});

test("wrong channel, wrong thread, unknown digest: refused; #general_mesa_squad can never be audited or answered", async () => {
  const w = await world(); const other = await world();
  assert.equal(reason(await clar(w, { channel: SRC })), "ignored:wrong_channel");
  assert.equal(reason(await clar(w, { channel: "C0OTHER0001" })), "ignored:wrong_channel");
  assert.equal(reason(await clar(w, { thread_ts: "1700000000.000200" })), "ignored:not_a_digest_thread");
  assert.equal(reason(await clar(w, { thread_ts: other.root })), "ignored:unknown_request", "a request cannot be answered from another digest's thread");
  assert.equal(await count("request_responses", `request_id='${w.reqId}'`), 0);
  await assert.rejects(svc(`insert into public.slack_reply_audit (channel_id, thread_ts, message_ts, slack_user_id, outcome, reason) values ('${SRC}','1800000001.000100','1800000002.000100','U1ABC','ignored','x')`), /only_newsletter_channel/);
  await assert.rejects(svc(`insert into public.request_responses (request_id, digest_id, channel_id, thread_ts, message_ts, slack_user_id, field, value) values ('${w.reqId}','${w.digestId}','${SRC}','1.1','1800000002.000100','U1ABC','publisher','x')`), /only_newsletter_channel|violates/);
});

test("duplicates: the same Slack message twice, and a second answer for an already-answered field", async () => {
  const w = await world(); const ts = mts();
  assert.equal((await clar(w, { message_ts: ts })).result, "accepted");
  assert.equal(reason(await clar(w, { message_ts: ts })), "ignored:already_recorded");
  assert.equal(reason(await clar(w, { message_ts: mts(), value: "Different Name" })), "ignored:field_already_answered", "first valid answer wins; corrections are made in the dashboard");
  assert.equal(await count("request_responses", `request_id='${w.reqId}'`), 1);
  assert.equal((await svc("select value from public.request_responses where request_id=$1", [w.reqId]))[0].value, "The Example Times");
});

test("expired, resolved and cancelled requests accept nothing; an expiry is recorded", async () => {
  const w = await world();
  assert.equal(reason(await clar(w, { now: "2027-02-20T00:00:00Z" })), "ignored:request_expired");
  assert.equal((await svc("select request_status from public.missing_content_requests where id=$1", [w.reqId]))[0].request_status, "expired");
  assert.equal(reason(await clar(w)), "ignored:request_not_open:expired");
  for (const st of ["resolved", "responded", "confirmed_no_updates"]) {
    const x = await world(); await svc("update public.missing_content_requests set request_status=$1 where id=$2", [st, x.reqId]);
    assert.equal(reason(await clar(x)), `ignored:request_not_open:${st}`, st);
  }
  const y = await world(); await svc("update public.missing_content_requests set request_status='cancelled' where id=$1", [y.reqId]);
  assert.equal(reason(await clar(y)), "ignored:unknown_request");
});

test("stories and editions that are closed, rejected or protected accept no answers", async () => {
  const rej = await world({ storyStatus: "rejected" });
  assert.equal(reason(await clar(rej)), "ignored:story_not_open");
  const pub = await world(); await svc("update public.newsletter_editions set status='archived' where id=$1", [pub.edId]);
  assert.equal(reason(await clar(pub)), "ignored:edition_closed");
  const dec = await world({ december: true });
  assert.equal(reason(await clar(dec)), "ignored:protected_edition");
  const del = await world(); await svc("update public.newsletter_stories set deleted_at=now() where id=$1", [del.storyId]);
  assert.equal(reason(await clar(del)), "ignored:story_not_open");
});

test("clients cannot call, read or write any of this; admins can only read", async () => {
  const w = await world(); await clar(w);
  for (const [who, run] of [["anon", asAnon], ["editor", (q, p) => asUser(editor, q, p)], ["admin", (q, p) => asUser(adminA, q, p)]]) {
    for (const f of ["apply_clarification('{}'::jsonb)", "list_regeneration_work(5)", "create_revision_proposal('{}'::jsonb)", `record_revision_failure('${w.storyId}', array[]::uuid[], 'x')`, `story_content_hash('${w.storyId}')`])
      await assert.rejects(run(`select public.${f}`), /permission denied/i, `${who} ${f}`);
    for (const t of ["request_responses", "story_revisions", "slack_reply_audit"]) {
      if (who !== "anon") await assert.rejects(run(`insert into public.${t} default values`), /permission denied|row-level|violates|null value/i, `${who} insert ${t}`);
      await assert.rejects(run(`update public.${t} set id = id`), /permission denied|row-level/i, `${who} update ${t}`);
      await assert.rejects(run(`delete from public.${t}`), /permission denied|row-level/i, `${who} delete ${t}`);
    }
  }
  assert.ok((await asUser(adminA, "select count(*)::int c from public.request_responses"))[0].c >= 1, "an admin can read");
  assert.ok((await asUser(editor, "select count(*)::int c from public.request_responses"))[0].c >= 1, "editors are admins for reading");
  const stranger = (await db.query("insert into auth.users (email) values ('nobody@example.test') returning id")).rows[0].id;
  for (const t of ["request_responses", "story_revisions", "slack_reply_audit"]) assert.equal((await asUser(stranger, `select count(*)::int c from public.${t}`))[0].c, 0, `a signed-in non-admin sees nothing in ${t} (RLS)`);
  await assert.rejects(asAnon("select count(*) from public.request_responses"), /permission denied/i);
});

// ═════════════════════════ revision proposals ═════════════════════════
async function answered(opts) { const w = await world(opts); await clar(w); const r = (await svc("select id from public.request_responses where request_id=$1", [w.reqId])).map((x) => x.id); return { ...w, rids: r }; }
const hash = async (id) => (await svc("select public.story_content_hash($1) h", [id]))[0].h;
const propose = async (w, o = {}) => (await svc("select public.create_revision_proposal($1::jsonb) r", [JSON.stringify({
  story_id: w.storyId, base_hash: o.base_hash ?? await hash(w.storyId), response_ids: o.rids ?? w.rids, provider: "mock", headline: "Proposed headline", short_description: "Proposed summary.", full_content: "Proposed body",
  external_url: "https://example.com/story", missing: [], warnings: [], ...o.over })]))[0].r;

test("list_regeneration_work offers a story once per set of answers, and never offers closed or protected work", async () => {
  const w = await answered();
  let work = (await svc("select public.list_regeneration_work(5) r"))[0].r.filter((x) => x.story_id === w.storyId);
  assert.equal(work.length, 1); assert.deepEqual(work[0].answers, [{ field: "publisher", value: "The Example Times" }]); assert.equal(work[0].base_hash, await hash(w.storyId));
  assert.equal((await propose(w)).result, "proposed");
  work = (await svc("select public.list_regeneration_work(50) r"))[0].r.filter((x) => x.story_id === w.storyId);
  assert.equal(work.length, 0, "already has a live proposal for these answers");
  const dec = await answered({ december: true });
  assert.equal((await svc("select public.list_regeneration_work(50) r"))[0].r.filter((x) => x.story_id === dec.storyId).length, 0);
});

test("a proposal is stored BESIDE the story: the story, the edition and every approval are untouched", async () => {
  const w = await answered(); const before = JSON.stringify(await svc("select s.*, e.content_version, e.status es from public.newsletter_stories s join public.newsletter_editions e on e.id=s.edition_id where s.id=$1", [w.storyId]));
  const r = await propose(w);
  assert.deepEqual([r.result, r.revision_no], ["proposed", 1]);
  assert.equal(JSON.stringify(await svc("select s.*, e.content_version, e.status es from public.newsletter_stories s join public.newsletter_editions e on e.id=s.edition_id where s.id=$1", [w.storyId])), before.replace(/"updated_at":"[^"]+"/, (m) => m));
  assert.equal(reason2(await propose(w)), "duplicate", "the same answers never produce a second proposal");
});
const reason2 = (r) => r.result;

test("proposal content is immutable, revisions are never deleted, a decided revision cannot change", async () => {
  const w = await answered(); const r = await propose(w);
  await assert.rejects(svc("update public.story_revisions set proposed_headline='x' where id=$1", [r.revision_id]), /cannot be edited/);
  await assert.rejects(svc("delete from public.story_revisions where id=$1", [r.revision_id]), /never deleted/);
  await svc("update public.story_revisions set status='discarded' where id=$1", [r.revision_id]);
  await assert.rejects(svc("update public.story_revisions set status='proposed' where id=$1", [r.revision_id]), /cannot change/);
});

test("new answers supersede an unreviewed proposal; at most 5 proposals per story", async () => {
  const w = await answered({ fields: ["publisher", "link", "publication_date", "role_and_company", "date_or_timeframe"] });
  const fieldsAndValues = [["link", "https://example.com/a"], ["publication_date", "2027-01-05"], ["role_and_company", "Head at Acme"], ["date_or_timeframe", "January 2027"]];
  const first = await propose(w); assert.equal(first.revision_no, 1);
  const rids = [...w.rids];
  for (const [i, [f, v]] of fieldsAndValues.entries()) {
    assert.equal((await clar(w, { field: f, value: v })).result, "accepted");
    rids.push((await svc("select id from public.request_responses where request_id=$1 and field=$2", [w.reqId, f]))[0].id);
    const r = await propose(w, { rids: [...rids] }); assert.deepEqual([r.result, r.revision_no], ["proposed", i + 2]);
  }
  assert.equal(await count("story_revisions", `story_id='${w.storyId}' and status='proposed'`), 1, "only the newest is open");
  assert.equal(await count("story_revisions", `story_id='${w.storyId}' and status='superseded'`), 4);
  const sixth = await propose(w, { rids: [rids[0]] });
  assert.equal(`${sixth.result}:${sixth.reason}`, "refused:revision_limit_reached");
  assert.equal((await svc("select count(*)::int c from jsonb_array_elements(public.list_regeneration_work(50)) x where x->>'story_id'=$1", [w.storyId]))[0].c, 0, "no further work is offered");
});

test("a proposal made from a stale read, from foreign answers, with markup, or on a closed edition is refused", async () => {
  const w = await answered(); const o = await answered();
  assert.equal((await propose(w, { base_hash: "0".repeat(32) })).result, "stale");
  assert.equal((await propose(w, { rids: o.rids })).reason, "responses_do_not_belong_to_story");
  assert.equal((await propose(w, { over: { headline: "<b>bold</b>" } })).reason, "proposal_not_plain_text");
  assert.equal((await propose(w, { over: { full_content: "```code```" } })).reason, "proposal_not_plain_text");
  assert.equal((await propose(w, { over: { headline: "  " } })).reason, "proposal_not_plain_text");
  await svc("update public.newsletter_editions set status='archived' where id=$1", [w.edId]);
  assert.equal((await propose(w)).reason, "edition_closed");
  const dec = await answered({ december: true });
  assert.equal((await propose(dec)).reason, "protected_edition");
  assert.equal(await count("story_revisions", `story_id in ('${w.storyId}','${dec.storyId}')`), 0);
});

test("regeneration failures are recorded and capped at 3 per set of answers; they never consume a revision number", async () => {
  const w = await answered();
  for (let i = 1; i <= 3; i++) assert.deepEqual({ ...(await svc("select public.record_revision_failure($1,$2::uuid[],$3) r", [w.storyId, w.rids, "provider_error"]))[0].r }, { result: "recorded", failures: i });
  assert.equal((await svc("select public.record_revision_failure($1,$2::uuid[],'provider_error') r", [w.storyId, w.rids]))[0].r.reason, "too_many_failures");
  assert.equal((await svc("select count(*)::int c from jsonb_array_elements(public.list_regeneration_work(50)) x where x->>'story_id'=$1", [w.storyId]))[0].c, 0);
  assert.equal((await svc("select count(*)::int c from public.story_revisions where story_id=$1 and revision_no is not null", [w.storyId]))[0].c, 0);
  const o = await answered();
  assert.equal((await svc("select public.record_revision_failure($1,$2::uuid[],'Bad Code!') r", [o.storyId, o.rids]))[0].r.result, "recorded");
  assert.equal((await svc("select failure_code from public.story_revisions where story_id=$1", [o.storyId]))[0].failure_code, "unknown", "odd codes are normalised, not trusted");
  assert.equal((await svc("select public.record_revision_failure($1,$2::uuid[],'x') r", [o.storyId, []]))[0].r.reason, "no_responses");
});

// ═════════════════════════ human decisions ═════════════════════════
const accept = (u, rid, fields) => asUser(u, "select public.accept_revision($1, $2::text[]) r", [rid, fields]).then((r) => r[0].r);
const story = async (id) => (await svc("select headline, short_description, full_content, external_url, content_origin, editorial_status, missing_info from public.newsletter_stories where id=$1", [id]))[0];

test("only a signed-in full admin can accept or discard; the fields must be named; nothing changes until then", async () => {
  const w = await answered(); const r = await propose(w);
  await assert.rejects(asAnon("select public.accept_revision($1, array['headline'])", [r.revision_id]), /permission denied/i);
  await assert.rejects(asUser(editor, "select public.accept_revision($1, array['headline'])", [r.revision_id]), /only an admin/);
  await assert.rejects(asUser(editor, "select public.discard_revision($1)", [r.revision_id]), /only an admin/);
  await assert.rejects(svc("select public.accept_revision($1, array['headline'])", [r.revision_id]), /only an admin/, "not even the service role: a human must decide");
  await assert.rejects(asUser(adminA, "select public.accept_revision($1, array[]::text[])", [r.revision_id]), /choose which fields/);
  await assert.rejects(asUser(adminA, "select public.accept_revision($1, array['editorial_status'])", [r.revision_id]), /choose which fields/);
  assert.equal((await story(w.storyId)).headline, "Original headline");
});

test("accepting applies ONLY the chosen fields, keeps the old text, marks the story admin-edited, and resolves the request", async () => {
  const w = await answered({ fields: ["publisher"] }); const r = await propose(w);
  const out = await accept(adminA, r.revision_id, ["headline", "external_url"]);
  assert.deepEqual([out.result, out.fields.join()], ["accepted", "headline,external_url"]);
  const s = await story(w.storyId);
  assert.deepEqual({ h: s.headline, d: s.short_description, b: s.full_content, u: s.external_url, o: s.content_origin }, { h: "Proposed headline", d: "Original summary text here.", b: "Original body", u: "https://example.com/story", o: "admin_edited" });
  const v = (await svc("select status, applied_fields, applied_before, decided_by from public.story_revisions where id=$1", [r.revision_id]))[0];
  assert.equal(v.status, "accepted"); assert.equal(v.decided_by, adminA.adminId); assert.equal(v.applied_before.headline, "Original headline");
  assert.equal((await svc("select request_status from public.missing_content_requests where id=$1", [w.reqId]))[0].request_status, "responded", "M2: headline and url cannot answer the publisher gap, so the request stays open");
  await assert.rejects(accept(adminA, r.revision_id, ["headline"]), /already accepted/);
});

test("a request stays open when the proposal still lists one of its fields as missing", async () => {
  const w = await answered({ fields: ["publisher", "link"] });
  const r = await propose(w, { over: { missing: [{ field: "link", why: "x", origin: "rule" }] } });
  await accept(adminA, r.revision_id, ["headline"]);
  assert.equal((await svc("select request_status from public.missing_content_requests where id=$1", [w.reqId]))[0].request_status, "sent");
});

test("STALE conflict: if the story was edited after the proposal, accepting is refused, the admin's edit survives, and the proposal is superseded", async () => {
  const w = await answered(); const r = await propose(w);
  await asUser(adminA, "update public.newsletter_stories set headline='Admin wrote this' where id=$1", [w.storyId]);
  const out = await accept(adminA, r.revision_id, ["headline", "short_description"]);
  assert.equal(out.result, "stale");
  assert.equal((await story(w.storyId)).headline, "Admin wrote this");
  assert.equal((await svc("select status from public.story_revisions where id=$1", [r.revision_id]))[0].status, "superseded");
  const work = (await svc("select public.list_regeneration_work(50) r"))[0].r.filter((x) => x.story_id === w.storyId);
  assert.equal(work.length, 1, "a fresh proposal can now be generated from the same answers");
  const r2 = await propose(w); assert.deepEqual([r2.result, r2.revision_no], ["proposed", 2]);
  await accept(adminA, r2.revision_id, ["external_url"]);
  const s = await story(w.storyId);
  assert.deepEqual([s.headline, s.external_url], ["Admin wrote this", "https://example.com/story"], "unchosen fields keep the admin's wording");
});

test("APPROVAL INVALIDATION: accepting a revision that changes the text withdraws a valid approval; discarding changes nothing", async () => {
  const w = await answered({ fields: ["publisher"], edStatus: "draft_generated", storyStatus: "approved" });
  await svc("update public.missing_content_requests set request_status='resolved' where id=$1", [w.reqId]);
  await svc("update public.newsletter_stories set source_type='admin' where id=$1", [w.storyId]);
  const dec = await svc("select public.apply_slack_decision($1,$2,$3,$4,'approved','',now()+interval '1 minute') r", [CH, w.root, "1800000900.000100", NIDHI]);
  assert.equal(dec[0].r.result, "applied", JSON.stringify(dec[0].r));
  const ed0 = (await svc("select status, content_version from public.newsletter_editions where id=$1", [w.edId]))[0];
  assert.equal(ed0.status, "approved"); assert.equal((await svc("select public.has_valid_edition_approval($1) v", [w.edId]))[0].v, true);
  // a second answer + proposal arrives after approval (request re-opened by the approver's late answer on another request)
  const r = await propose(w);
  await asUser(adminA, "select public.discard_revision($1, 'not now')", [r.revision_id]);
  assert.equal((await svc("select public.has_valid_edition_approval($1) v", [w.edId]))[0].v, true, "discarding is not a content change");
  assert.equal((await svc("select status from public.newsletter_editions where id=$1", [w.edId]))[0].status, "approved");
  const w2 = await propose(w, { rids: w.rids, over: { headline: "Another headline" } });
  assert.equal(w2.result, "duplicate", "discarded answers are not regenerated");
  // new answers -> new proposal -> accept
  await svc("update public.missing_content_requests set request_status='sent' where id=$1", [w.reqId]);
  await svc("update public.slack_outbox set status=status where id=$1", [w.obId]);
  await svc("insert into public.request_responses (request_id, story_id, digest_id, channel_id, thread_ts, message_ts, slack_user_id, field, value) values ($1,$2,$3,$4,$5,'1800000950.000100',$6,'link','https://example.com/x')",
    [w.reqId, w.storyId, w.digestId, CH, w.root, ANSHIKA]);
  const rids = (await svc("select id from public.request_responses where request_id=$1", [w.reqId])).map((x) => x.id);
  const r3 = await propose(w, { rids });
  assert.equal(r3.result, "proposed", JSON.stringify(r3));
  assert.equal((await accept(adminA, r3.revision_id, ["headline"])).result, "accepted");
  const ed1 = (await svc("select status, content_version, approved_by, approved_via_slack_user from public.newsletter_editions where id=$1", [w.edId]))[0];
  assert.equal(ed1.status, "awaiting_admin_approval");
  assert.ok(ed1.content_version > ed0.content_version);
  assert.deepEqual([ed1.approved_by, ed1.approved_via_slack_user], [null, null]);
  assert.equal((await svc("select public.has_valid_edition_approval($1) v", [w.edId]))[0].v, false);
  assert.equal((await svc("select count(*)::int c from public.approval_invalidations"))[0].c >= 1, true);
  assert.equal((await svc("select count(*)::int c from public.newsletter_editions where status='published'"))[0].c, 0, "nothing was published");
});

test("a published edition and the protected December seed can never take a revision", async () => {
  const w = await answered(); const r = await propose(w);
  await svc("update public.newsletter_editions set status='archived' where id=$1", [w.edId]);
  await assert.rejects(accept(adminA, r.revision_id, ["headline"]), /read-only/);
  assert.equal((await story(w.storyId)).headline, "Original headline");
  const dec = await answered({ december: true });
  await svc("insert into public.story_revisions (story_id, edition_id, revision_no, input_key, base_hash, proposed_headline) values ($1,$2,1,'k',$3,'x')", [dec.storyId, dec.edId, await hash(dec.storyId)]);
  const rid = (await svc("select id from public.story_revisions where story_id=$1", [dec.storyId]))[0].id;
  await assert.rejects(accept(adminA, rid, ["headline"]), /protected seed edition/);
});

test("discard records who and why; a discarded revision cannot be accepted", async () => {
  const w = await answered(); const r = await propose(w);
  assert.equal((await asUser(adminA, "select public.discard_revision($1, $2) r", [r.revision_id, "wrong tone"]))[0].r.result, "discarded");
  const v = (await svc("select status, decided_by, decision_reason from public.story_revisions where id=$1", [r.revision_id]))[0];
  assert.deepEqual({ ...v }, { status: "discarded", decided_by: adminA.adminId, decision_reason: "wrong tone" });
  await assert.rejects(accept(adminA, r.revision_id, ["headline"]), /already discarded/);
  assert.equal((await story(w.storyId)).headline, "Original headline");
});

// ═════════════════════════ environment isolation, verify, rollback ═════════════════════════
test("staging/local databases hold only sample editions, so answers and revisions can only ever exist for sample data there", async () => {
  const s = await freshDb(["m1", "m2", "p3a", "p3b", "p3d", "p3e"]);
  await s.exec("update public.automation_settings set environment='staging'");
  await assert.rejects(s.exec("insert into public.newsletter_editions (title, slug, month, year, status) values ('Real','january-2027',1,2027,'draft')"), /not allowed in a staging database/);
  await s.exec("insert into public.newsletter_editions (title, slug, month, year, status) values ('Sample','january-2099',1,2099,'draft')");
  assert.equal((await s.query("select title, is_sample from public.newsletter_editions where year=2099")).rows[0].title.startsWith("[SAMPLE]"), true);
  const p = await freshDb(["m1", "m2", "p3a", "p3b", "p3d", "p3e"]);
  await assert.rejects(p.exec("insert into public.newsletter_editions (title, slug, month, year, status) values ('Sample','january-2099',1,2099,'draft')"), /not allowed in the production database/);
});

test("migration 3e needs 3d first, verify_after_3e is all true, and the rollback restores the exact 3d schema", async () => {
  await assert.rejects(freshDb(["m1", "m2", "p3a", "p3b", "p3e"]), /requires 3a, 3b and 3d/);
  const snap = async (d) => JSON.stringify([
    (await d.query(`select table_name, column_name, data_type, is_nullable from information_schema.columns where table_schema='public' order by 1,2`)).rows,
    (await d.query(`select proname, md5(prosrc) from pg_proc where pronamespace='public'::regnamespace order by 1`)).rows,
    (await d.query(`select tgrelid::regclass::text, tgname from pg_trigger where not tgisinternal order by 1,2`)).rows,
    (await d.query(`select tablename, policyname from pg_policies where schemaname='public' order by 1,2`)).rows,
    (await d.query(`select table_name, grantee, privilege_type from information_schema.role_table_grants where table_schema='public' order by 1,2,3`)).rows]);
  const base = await freshDb(["m1", "m2", "p3a", "p3b", "p3d"]); const want = await snap(base);
  const d = await freshDb(["m1", "m2", "p3a", "p3b", "p3d", "p3e"]);
  assert.notEqual(await snap(d), want);
  const v = (await d.query(sql("verify_after_3e.sql").replace(/^--.*$/gm, ""))).rows;
  assert.deepEqual(v.filter((r) => !r.ok).map((r) => r.check), ["December 2026 still present with 10 stories"], "all pass except December, which this empty test database does not contain");
  const pre = sql("preflight_3e_readonly.sql").replace(/^--.*$/gm, "").split(";").map((x) => x.trim()).filter(Boolean);
  assert.equal(pre.length, 3);
  assert.deepEqual(Object.values((await d.query(pre[0])).rows[0]), [true]);
  assert.equal((await (await freshDb(["m1", "m2", "p3a", "p3b", "p3d"])).query(pre[1])).rows[0].already_exists, 0);
  assert.equal((await d.query(pre[1])).rows[0].already_exists > 0, true, "the preflight notices if 3e already ran");
  await d.exec(sql("down_3e_rollback.sql"));
  assert.equal(await snap(d), want, "rolled back to the exact 3d schema");
});

test("the 3e rollback refuses to destroy recorded answers without an explicit backup confirmation", async () => {
  const d = await freshDb(["m1", "m2", "p3a", "p3b", "p3d", "p3e"], { sample: true });
  await d.exec("insert into public.newsletter_editions (title, slug, month, year, status) values ('T','january-2091',1,2091,'draft')");
  const ed = (await d.query("select id from public.newsletter_editions where year=2091")).rows[0].id;
  await d.exec(`insert into public.slack_digests (digest_id, edition_key, edition_id, channel_id, root_ts, poster_user_id, header, ingest_status) values ('MBD-2091-01-20910101','2091-01','${ed}','${CH}','1800000001.000100','U0ARV4NN000','{}','drafted')`);
  await d.exec("insert into public.slack_reply_audit (channel_id, thread_ts, message_ts, slack_user_id, outcome, reason) values ('C0CN3CL9Y1Z','1800000001.000100','1800000050.000100','U0C3CJ4NT52','ignored','x')");
  await assert.rejects(d.exec(sql("down_3e_rollback.sql")), /take a backup/);
  await d.exec("rollback");
  assert.ok((await d.query("select to_regclass('public.story_revisions') t")).rows[0].t, "nothing was dropped");
  await d.exec("set app.confirm_backup = 'yes'");
  await d.exec(sql("down_3e_rollback.sql"));
  assert.equal((await d.query("select to_regclass('public.story_revisions') t")).rows[0].t, null);
});

// ═════════════════════════ Phase 3: audit log and "is this proposal current?" ═════════════════════════
const audit = (w) => svc("select action, admin_id, detail, revision_id from public.admin_audit_log where story_id=$1 order by created_at, id", [w.storyId]);
const isCurrent = (u, rid) => asUser(u, "select public.revision_is_current($1) r", [rid]).then((r) => r[0].r);

test("AUDIT: accept, discard and a stale refusal each write one append-only row with the admin, the revision and field NAMES only", async () => {
  const w = await answered(); const r = await propose(w);
  await accept(adminA, r.revision_id, ["headline", "external_url"]);
  const w2 = await answered(); const r2 = await propose(w2);
  await asUser(adminA, "select public.discard_revision($1, 'secret reason text')", [r2.revision_id]);
  const w3 = await answered(); const r3 = await propose(w3);
  await asUser(adminA, "update public.newsletter_stories set headline='Admin text' where id=$1", [w3.storyId]);
  await accept(adminA, r3.revision_id, ["headline"]);
  const a1 = await audit(w), a2 = await audit(w2), a3 = await audit(w3);
  assert.deepEqual([a1.length, a1[0].action, a1[0].admin_id, a1[0].detail.fields], [1, "revision_accepted", adminA.adminId, ["headline", "external_url"]]);
  assert.deepEqual([a2.length, a2[0].action, a2[0].detail.has_reason], [1, "revision_discarded", true]);
  assert.equal(JSON.stringify(a2), JSON.stringify(a2).replace("secret reason text", ""), "the discard reason text is not copied into the audit");
  assert.deepEqual([a3.length, a3[0].action], [1, "revision_stale_refused"]);
  assert.ok(!JSON.stringify([a1, a2, a3]).includes("Proposed headline") && !JSON.stringify([a1, a2, a3]).includes("Admin text"), "no story text in the audit");
});

test("AUDIT is append-only, written only by the functions, readable by admins, invisible to non-admins and anon", async () => {
  const w = await answered(); const r = await propose(w); await accept(adminA, r.revision_id, ["headline"]);
  await assert.rejects(svc("update public.admin_audit_log set action='revision_discarded'"), /append-only/);
  await assert.rejects(svc("delete from public.admin_audit_log"), /append-only/);
  await assert.rejects(asUser(adminA, "insert into public.admin_audit_log (action) values ('revision_accepted')"), /permission denied|row-level/i);
  await assert.rejects(asUser(adminA, "update public.admin_audit_log set detail='{}'"), /permission denied|row-level/i);
  await assert.rejects(asAnon("select count(*) from public.admin_audit_log"), /permission denied/i);
  assert.ok((await asUser(adminA, "select count(*)::int c from public.admin_audit_log"))[0].c >= 1);
  const stranger = (await db.query("insert into auth.users (email) values ('nobody2@example.test') returning id")).rows[0].id;
  assert.equal((await asUser(stranger, "select count(*)::int c from public.admin_audit_log"))[0].c, 0);
});

test("a refused accept (not an admin, no fields, wrong status) writes no audit row", async () => {
  const w = await answered(); const r = await propose(w);
  await assert.rejects(asUser(editor, "select public.accept_revision($1, array['headline'])", [r.revision_id]), /only an admin/);
  await assert.rejects(asUser(adminA, "select public.accept_revision($1, array[]::text[])", [r.revision_id]), /choose which fields/);
  assert.equal((await audit(w)).length, 0);
});

test("revision_is_current: true for a fresh proposal, false after the story is edited or the proposal is decided; admins only", async () => {
  const w = await answered(); const r = await propose(w);
  assert.equal(await isCurrent(adminA, r.revision_id), true);
  await asUser(adminA, "update public.newsletter_stories set short_description='Edited by an admin.' where id=$1", [w.storyId]);
  assert.equal(await isCurrent(adminA, r.revision_id), false);
  await assert.rejects(asUser(editor.userId ? { userId: (await db.query("insert into auth.users (email) values ('x9@example.test') returning id")).rows[0].id } : editor, "select public.revision_is_current($1)", [r.revision_id]), /only an admin/);
  await assert.rejects(asAnon("select public.revision_is_current($1)", [r.revision_id]), /permission denied/i);
  assert.equal(await isCurrent(adminA, "00000000-0000-0000-0000-000000000000"), null);
});

// ═════════════════════════ Phase 5 follow-up: blank answers can never move a request on ═════════════════════════
const reqStatus = async (w) => (await svc("select request_status, responded_at is not null r from public.missing_content_requests where id=$1", [w.reqId]))[0];
const BLANKS = ["", " ", "   ", "\t", "\n", " \n\t ", "\u00a0", "\u2003", "\u200b", "\u3000", "\ufeff", " \u00a0 \u2009 ", null];

test("blank, whitespace-only, invisible and missing values are refused by the database and leave the request open", async () => {
  const w = await world({ fields: ["publisher"] });
  for (const v of BLANKS) {
    const r = await clar(w, { field: "publisher", value: v });
    assert.equal(r.result, "ignored", `value ${JSON.stringify(v)} must be ignored`);
    assert.equal(r.reason, "invalid_value", JSON.stringify(v));
  }
  const noValue = await svc("select public.apply_clarification($1::jsonb) as r", [JSON.stringify({ channel: CH, thread_ts: w.root, message_ts: mts(), user: ANSHIKA, ref: w.ref, field: "publisher" })]);
  assert.equal(noValue[0].r.reason, "invalid_value", "a reply with no value key at all");
  assert.equal(await count("request_responses", `request_id='${w.reqId}'`), 0, "nothing stored");
  assert.deepEqual({ ...(await reqStatus(w)) }, { request_status: "sent", r: false }, "still sent, no responded_at");
  assert.equal(await count("slack_reply_audit", `digest_id='${w.digestId}' and outcome='accepted'`), 0, "no accepted audit row");
  assert.equal(await count("slack_reply_audit", `digest_id='${w.digestId}' and outcome='ignored' and reason='invalid_value'`), BLANKS.length + 1, "each refusal is audited as ignored");
});

test("a blank answer does not close the request even when every other field is answered", async () => {
  const w = await world({ fields: ["publisher", "link"] });
  assert.equal((await clar(w, { field: "publisher", value: "The Example Times" })).result, "accepted");
  assert.equal((await clar(w, { field: "link", value: "   " })).reason, "invalid_value");
  assert.equal((await reqStatus(w)).request_status, "sent", "one real answer and one blank: still open");
  const last = await clar(w, { field: "link", value: "https://example.com/real" });
  assert.deepEqual([last.result, last.all_answered], ["accepted", true], "a blank earlier does not use up the field");
  assert.equal((await reqStatus(w)).request_status, "responded");
});

test("only a non-empty valid answer is stored, and it is stored trimmed; a duplicate reply and a second answer for the field are ignored", async () => {
  const w = await world({ fields: ["publisher"] });
  const m = mts();
  const a = await clar(w, { message_ts: m, value: "  The Example Times  " });
  assert.equal(a.result, "accepted");
  assert.equal((await svc("select value from public.request_responses where request_id=$1", [w.reqId]))[0].value, "The Example Times");
  assert.equal(reason(await clar(w, { message_ts: m, value: "  The Example Times  " })), "ignored:already_recorded", "same Slack message again");
  assert.equal(reason(await clar(w, { value: "Another Paper" })), "ignored:request_not_open:responded", "a later different message once the request is responded");
  assert.equal(await count("request_responses", `request_id='${w.reqId}'`), 1);
  assert.equal((await reqStatus(w)).request_status, "responded");
  assert.equal(await count("slack_reply_audit", `digest_id='${w.digestId}' and outcome='accepted'`), 1, "exactly one accepted audit row for the one transition");
});

test("a partial answer leaves the request sent and the story gaps open, and the audit says accepted only for what was recorded", async () => {
  const w = await world({ fields: ["publisher", "link", "role_and_company"] });
  assert.equal((await clar(w, { field: "publisher", value: "The Example Times" })).all_answered, false);
  assert.equal((await reqStatus(w)).request_status, "sent");
  const gaps = (await svc("select missing_info from public.newsletter_stories where id=$1", [w.storyId]))[0].missing_info.map((x) => x.field).sort();
  assert.deepEqual(gaps, ["link", "publisher", "role_and_company"], "an answer never edits the story, so the gaps stay until a revision is accepted");
  assert.equal(await count("slack_reply_audit", `digest_id='${w.digestId}' and outcome='accepted'`), 1);
});

test("dashboard-only facts (consent, photo clearance) cannot be answered in chat and never move a request", async () => {
  const w = await world({ fields: ["student_consent", "photo_clearance"] });
  for (const f of ["student_consent", "photo_clearance"]) assert.equal(reason(await clar(w, { field: f, value: "yes, confirmed" })), "ignored:dashboard_only_field");
  assert.equal((await reqStatus(w)).request_status, "sent");
});

test("an expired request ignores answers, flips to expired once, and stays expired", async () => {
  const w = await world({ fields: ["publisher"] });
  const late = await clar(w, { now: "2027-03-01T00:00:00Z" });
  assert.equal(reason(late), "ignored:request_expired");
  assert.equal((await reqStatus(w)).request_status, "expired");
  assert.equal(reason(await clar(w, { now: "2027-03-01T00:00:00Z" })).startsWith("ignored:request_not_open"), true);
  assert.equal(await count("request_responses", `request_id='${w.reqId}'`), 0);
});
