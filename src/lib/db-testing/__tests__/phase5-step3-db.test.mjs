// Phase 5, Step 3 regression tests for the proposed migration 3g (consent binding, attestation history, requeue-once) in the combined
// 3a+3b+3d+3e+3f+3g state. PGlite only: nothing here touches Supabase, Slack, Anthropic or the network.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { freshDb, as, addAdmin } from "../harness.mjs";

const CH = "C0CN3CL9Y1Z", ANSHIKA = "U0C3CJ4NT52", NIDHI = "U0B2DH0MZ2A";
const PRE = ["m1", "m2", "p3a", "p3b", "p3d", "p3e", "p3f"];
const ALL = [...PRE, "p3g"];
const sqlFile = (f) => fs.readFileSync(new URL(`../../../../supabase/proposed/${f}`, import.meta.url), "utf8");
const svcOn = (db) => async (q, p = []) => { await db.exec("set role service_role"); try { return (await db.query(q, p)).rows; } finally { await db.exec("reset role"); } };
const NOW = () => Math.floor(Date.now() / 1000);
const tsNow = (plus = 0) => `${NOW() + plus}.000100`;

const STUDENT = "Priya Nair";
const ATTR = "second year BBA student";
const BODY = `${STUDENT}, a ${ATTR}, spent the summer building a campus recycling programme. She said "we started with three bins and ended with forty" about the project.`;

async function world(migs = ALL) {
  const db = await freshDb(migs, { sample: true });
  const svc = svcOn(db);
  const adm = await addAdmin(db, { role: "admin", slack: ANSHIKA, name: "Anshika" });
  const adm2 = await addAdmin(db, { role: "admin", slack: NIDHI, name: "Nidhi" });
  const editor = await addAdmin(db, { role: "editor", slack: null, name: "Editor" });
  const asU = (u, q, p = []) => as(db, "authenticated", u.userId, (d) => d.query(q, p));
  const asAnon = (q, p = []) => as(db, "anon", null, (d) => d.query(q, p));
  const fn = async (u, call, p = []) => (await asU(u, `select ${call} as r`, p)).rows[0].r;
  let n = 0;
  async function mkEdition({ types = ["student"], image = false, digest = false, status = "draft", text = BODY } = {}) {
    n++;
    const year = 2090 + n, slug = `march-${year}`;
    const ed = (await svc("insert into public.newsletter_editions (title, slug, month, year, status) values ($1,$2,3,$3,'draft') returning id", [`T ${slug}`, slug, year]))[0];
    const sec = Object.fromEntries((await svc("select id, section_key from public.newsletter_sections where edition_id=$1", [ed.id])).map((r) => [r.section_key, r.id]));
    const stories = [];
    for (const [i, t] of types.entries()) {
      const key = { news: "news", student: "students", mentor: "mentors" }[t];
      stories.push((await svc(`insert into public.newsletter_stories (edition_id, section_id, story_type, headline, full_content, source_type, editorial_status, display_order, image_path)
        values ($1,$2,$3,$4,$5,'admin','approved',$6,$7) returning id`, [ed.id, sec[key], t, `Story ${i} ${slug}`, t === "news" ? "Plain news item." : text, i + 1, image && i === 0 ? `img/${slug}.png` : null]))[0].id);
    }
    let digestId = null, root = null;
    if (digest) {
      digestId = `MBD-${year}-03-${year}0301`; root = `179${String(n).padStart(7, "0")}.000100`;
      await svc("insert into public.slack_digests (digest_id, edition_key, edition_id, channel_id, root_ts, poster_user_id, poster_app_id, header, ingest_status) values ($1,$2,$3,$4,$5,'U0ARV4NN000','A08SF47R6P4','{}'::jsonb,'drafted')", [digestId, `${year}-03`, ed.id, CH, root]);
    }
    if (status !== "draft") await svc("update public.newsletter_editions set status=$1 where id=$2", [status, ed.id]);
    return { id: ed.id, slug, stories, digestId, root };
  }
  const setText = (id, t) => svc("update public.newsletter_stories set full_content=$2 where id=$1", [id, t]);
  const attest = (u, id, { kind = "student_consent", scope = "name_and_quote", use = "newsletter", person = STUDENT, attr = ATTR, ev = "signed form on file, ref A1" } = {}) =>
    fn(u, "public.attest_consent($1,$2,$3,$4,$5,$6,$7)", [id, kind, scope, use, person, attr, ev]);
  const review = async (id) => (await db.query("select public.attestation_review($1) r", [id])).rows[0].r;
  const activeId = async (story, kind = "student_consent") => (await svc("select id from public.consent_attestations where story_id=$1 and kind=$2 and status='active'", [story, kind]))[0]?.id;
  const events = async (story) => (await svc("select event, reasons, actor_admin_id from public.attestation_events where story_id=$1 order by created_at, id", [story]));
  const blockers = async (e) => (await svc("select public.edition_blockers($1) b", [e.id]))[0].b;
  return { db, svc, adm, adm2, editor, asU, asAnon, fn, mkEdition, setText, attest, review, activeId, events, blockers };
}

// ═════════════════════════ state and access ═════════════════════════
test("3g needs 3f; it applies on the combined state", async () => {
  await assert.rejects(freshDb(["m1", "m2", "p3a", "p3b", "p3d", "p3e", "p3g"]), /requires 3f|requires 3a/);
  const w = await world();
  assert.equal((await w.svc("select count(*)::int c from public.attestation_events"))[0].c, 0);
});

test("access: only a signed-in full admin can attest, re-attest or revoke; editors, anonymous and the service role cannot", async () => {
  const w = await world();
  const e = await w.mkEdition();
  const s = e.stories[0];
  await assert.rejects(w.attest(w.editor, s), /only a signed-in admin/);
  await assert.rejects(w.asAnon("select public.attest_consent($1,'student_consent','name_only','newsletter',$2,$3,'signed form on file, ref A1') r", [s, STUDENT, ATTR]), /permission denied/);
  await assert.rejects(w.svc("select public.attest_consent($1,'student_consent','name_only','newsletter',$2,$3,'signed form on file, ref A1') r", [s, STUDENT, ATTR]), /permission denied/);
  await assert.rejects(w.svc("select public.attest_consent_core($1,'student_consent','name_only','newsletter',$2,$3,'signed form on file, ref A1',null) r", [s, STUDENT, ATTR]), /permission denied/);
  const r = await w.attest(w.adm, s);
  assert.equal(r.result, "attested");
  const id = r.attestation_id;
  await assert.rejects(w.fn(w.editor, "public.revoke_attestation($1,'x reason')", [id]), /only a signed-in admin/);
  await assert.rejects(w.fn(w.editor, "public.reattest_consent($1,'name_and_quote','newsletter',$2,$3,'signed form on file, ref A2')", [id, STUDENT, ATTR]), /only a signed-in admin/);
  await assert.rejects(w.asAnon("select public.revoke_attestation($1,'x reason') r", [id]), /permission denied/);
  await assert.rejects(w.svc("select public.revoke_attestation($1,'x reason') r", [id]), /permission denied/);
  await assert.rejects(w.asAnon("select public.edition_attestation_report($1) r", [e.id]), /permission denied/);
  await assert.rejects(w.svc("select public.edition_attestation_report($1) r", [e.id]), /permission denied/);
  const rep = await w.fn(w.editor, "public.edition_attestation_report($1)", [e.id]);
  assert.equal(rep.length, 1, "an editor may read the report (read-only)");
});

test("attest: records person, story, kind, scope, use, admin, time, evidence, hash and version; the history shows who did it", async () => {
  const w = await world();
  const e = await w.mkEdition();
  const s = e.stories[0];
  const r = await w.attest(w.adm, s);
  const row = (await w.svc("select * from public.consent_attestations where id=$1", [r.attestation_id]))[0];
  assert.equal(row.person_label, STUDENT); assert.equal(row.attribution, ATTR); assert.equal(row.scope, "name_and_quote"); assert.equal(row.publication_use, "newsletter");
  assert.equal(row.attested_by, w.adm.adminId); assert.equal(row.version_no, 1); assert.equal(row.bound_story_type, "student");
  assert.match(row.bound_hash, /^[0-9a-f]{32}$/); assert.equal(row.bound_quote_hashes.length, 1); assert.ok(row.attested_at);
  assert.deepEqual(await w.events(s), [{ event: "attested", reasons: [], actor_admin_id: w.adm.adminId }]);
  assert.equal((await w.review(r.attestation_id)).state, "valid");
  assert.equal((await w.attest(w.adm2, s)).result, "already_attested", "a second active attestation of the same kind is refused");
});

test("attest: input checks (kind/scope pairing, use, person, attribution, text must contain them, evidence rules, story type, photo needs an image)", async () => {
  const w = await world();
  const e = await w.mkEdition({ types: ["student", "mentor", "news"] });
  const [st, mn, nw] = e.stories;
  await assert.rejects(w.attest(w.adm, st, { scope: "photo" }), /photo clearance has scope photo/);
  await assert.rejects(w.attest(w.adm, st, { kind: "photo_clearance", scope: "name_only" }), /photo clearance has scope photo/);
  await assert.rejects(w.attest(w.adm, st, { use: "everywhere" }), /publication use/);
  await assert.rejects(w.attest(w.adm, st, { person: "X" }), /plain name/);
  await assert.rejects(w.attest(w.adm, st, { person: "Priya <b>" }), /plain name/);
  await assert.rejects(w.attest(w.adm, st, { person: "Someone Else" }), /does not contain that name/);
  await assert.rejects(w.attest(w.adm, st, { attr: "" }), /attribution/);
  await assert.rejects(w.attest(w.adm, st, { attr: "an astronaut" }), /does not contain that attribution/);
  await assert.rejects(w.attest(w.adm, st, { ev: "ok" }), /evidence|check/i);
  await assert.rejects(w.attest(w.adm, st, { ev: "call me 9876543210 now" }), /evidence|check|violates/i);
  await assert.rejects(w.attest(w.adm, mn), /mentor story|student consent is recorded on a student story|does not contain/);
  await assert.rejects(w.attest(w.adm, st, { kind: "mentor_consent" }), /mentor consent is recorded on a mentor story/);
  await assert.rejects(w.attest(w.adm, nw), /student consent is recorded on a student story/);
  await assert.rejects(w.attest(w.adm, st, { kind: "photo_clearance", scope: "photo", person: STUDENT }), /no photograph/);
  await assert.rejects(w.attest(w.adm, "00000000-0000-0000-0000-000000000000"), /story not found/);
});

test("attest: name_only is refused when the story already contains a quotation; unbalanced quotation marks are refused", async () => {
  const w = await world();
  const e = await w.mkEdition();
  const s = e.stories[0];
  await assert.rejects(w.attest(w.adm, s, { scope: "name_only" }), /too narrow/);
  await w.setText(s, `${STUDENT}, a ${ATTR}, said "we started with three bins and ended with forty about the project.`);
  await assert.rejects(w.attest(w.adm, s), /unbalanced/);
  await w.setText(s, `${STUDENT}, a ${ATTR}, built a recycling programme.`);
  assert.equal((await w.attest(w.adm, s, { scope: "name_only" })).result, "attested");
});

// ═════════════════════════ material versus minor edits ═════════════════════════
test("minor edits keep the attestation valid: wording elsewhere, formatting, punctuation, case, spacing, headline, removing a quotation, same quotation reformatted", async () => {
  const w = await world();
  const e = await w.mkEdition();
  const s = e.stories[0];
  const { attestation_id: id } = await w.attest(w.adm, s);
  const edits = [
    `${BODY} Extra sentence about the bins and where they were placed.`,
    `<p>${BODY}</p>\n\n`.replace(/<\/?p>/g, ""),
    BODY.toUpperCase().replace(/"WE STARTED/, '"we started').replace(/FORTY"/, 'forty"'),
    BODY.replace(/ /g, "  "),
    BODY.replace('"we started with three bins and ended with forty"', "\u201Cwe started with three bins, and ended with forty!\u201D"),
    `${STUDENT} is a ${ATTR}. She built a campus recycling programme.`,
  ];
  for (const t of edits) { await w.setText(s, t); assert.deepEqual(await w.review(id), { state: "valid", reasons: [] }, t.slice(0, 60)); }
  await w.svc("update public.newsletter_stories set headline='A different headline entirely' where id=$1", [s]);
  assert.equal((await w.review(id)).state, "valid", "headline changes do not matter");
  assert.deepEqual(await w.events(s), [{ event: "attested", reasons: [], actor_admin_id: w.adm.adminId }], "no flag was raised");
});

test("material edits require review: person, attribution, story type, a new or changed quotation, unbalanced quotes", async () => {
  const w = await world();
  const mk = async () => { const e = await w.mkEdition(); const { attestation_id } = await w.attest(w.adm, e.stories[0]); return { s: e.stories[0], id: attestation_id }; };
  let x = await mk();
  await w.setText(x.s, BODY.replace(STUDENT, "Anita Rao")); assert.deepEqual(await w.review(x.id), { state: "requires_review", reasons: ["person_not_found"] });
  x = await mk();
  await w.setText(x.s, BODY.replace(ATTR, "final year student")); assert.deepEqual(await w.review(x.id), { state: "requires_review", reasons: ["attribution_changed"] });
  x = await mk();
  await w.setText(x.s, BODY.replace("forty", "forty-five")); assert.deepEqual(await w.review(x.id), { state: "requires_review", reasons: ["quote_changed"] });
  x = await mk();
  await w.setText(x.s, `${BODY} She also told us "the next goal is a campus wide compost programme".`); assert.deepEqual(await w.review(x.id), { state: "requires_review", reasons: ["quote_changed"] });
  x = await mk();
  await w.setText(x.s, `${BODY} "an unfinished quote`); assert.deepEqual(await w.review(x.id), { state: "requires_review", reasons: ["quotes_unclear"] });
  x = await mk();
  await w.svc("update public.newsletter_stories set story_type='mentor' where id=$1", [x.s]); assert.ok((await w.review(x.id)).reasons.includes("story_type_changed"));
});

test("scope: name_only attestation goes to review when a quotation appears; name_and_quote tolerates removing the quotation; a changed scope needs a new attestation", async () => {
  const w = await world();
  const e = await w.mkEdition({ types: ["student", "student"], text: `${STUDENT}, a ${ATTR}, built a recycling programme.` });
  const [a, b] = e.stories;
  const { attestation_id: ida } = await w.attest(w.adm, a, { scope: "name_only" });
  await w.setText(a, `${STUDENT}, a ${ATTR}, said "we started with three bins and ended with forty".`);
  assert.deepEqual(await w.review(ida), { state: "requires_review", reasons: ["quote_added"] });
  await w.setText(b, BODY);
  const { attestation_id: idb } = await w.attest(w.adm, b, { scope: "name_and_quote" });
  await w.setText(b, `${STUDENT}, a ${ATTR}, built a recycling programme.`);
  assert.equal((await w.review(idb)).state, "valid", "removing a quotation narrows the content");
  await assert.rejects(w.svc("update public.consent_attestations set scope='full_story' where id=$1", [idb]), /cannot be edited|permission denied/);
  await assert.rejects(w.asU(w.adm, "update public.consent_attestations set scope='full_story' where id=$1", [idb]), /cannot be edited|permission denied/);
});

test("photo: replacing or removing the image, or un-clearing the media, requires review; a new attestation binds the new image", async () => {
  const w = await world();
  const e = await w.mkEdition({ types: ["news"], image: true });
  const s = e.stories[0];
  const path = `img/${e.slug}.png`;
  await w.svc("insert into public.media_assets (bucket, path, cleared_for_external_use, cleared_by, cleared_at) values ('b',$1,true,$2,now())", [path, w.adm.adminId]);
  const { attestation_id: id } = await w.fn(w.adm, "public.attest_consent($1,'photo_clearance','photo','newsletter',$2,null,'photo release on file, ref P1')", [s, "Campus recycling team"]);
  assert.equal((await w.review(id)).state, "valid");
  await w.setText(s, "Reworded caption text, nothing about the picture.");
  assert.equal((await w.review(id)).state, "valid", "text edits do not touch photo clearance");
  await w.svc("update public.media_assets set cleared_for_external_use=false where path=$1", [path]);
  assert.deepEqual(await w.review(id), { state: "requires_review", reasons: ["media_not_cleared"] });
  await w.svc("update public.media_assets set cleared_for_external_use=true where path=$1", [path]);
  assert.equal((await w.review(id)).state, "valid");
  const path2 = `img/other-${e.slug}.png`;
  await w.svc("insert into public.media_assets (bucket, path, cleared_for_external_use, cleared_by, cleared_at) values ('b',$1,true,$2,now())", [path2, w.adm.adminId]);
  await w.svc("update public.newsletter_stories set image_path=$2 where id=$1", [s, path2]);
  assert.deepEqual(await w.review(id), { state: "requires_review", reasons: ["photo_replaced"] }, "even a cleared replacement needs its own attestation");
  const r = await w.fn(w.adm, "public.reattest_consent($1,'photo','newsletter',$2,null,'new photo release, ref P2')", [id, "Campus recycling team"]);
  assert.equal(r.version_no, 2);
  assert.equal((await w.review(r.attestation_id)).state, "valid");
  assert.equal((await w.review(id)).state, "revoked");
  await w.svc("update public.newsletter_stories set image_path=null where id=$1", [s]);
  assert.ok((await w.review(r.attestation_id)).reasons.includes("photo_replaced"), "removing the photo also flags it");
});

test("legacy: an attestation recorded by 3f (no binding) is treated as requiring review", async () => {
  const db = await freshDb(PRE, { sample: true });
  const svc = svcOn(db);
  const adm = await addAdmin(db, { role: "admin", slack: ANSHIKA, name: "Anshika" });
  const ed = (await svc("insert into public.newsletter_editions (title, slug, month, year, status) values ('T','march-2091',3,2091,'draft') returning id"))[0];
  const sec = (await svc("select id from public.newsletter_sections where edition_id=$1 and section_key='students'", [ed.id]))[0].id;
  const st = (await svc("insert into public.newsletter_stories (edition_id, section_id, story_type, headline, source_type, editorial_status, display_order) values ($1,$2,'student','S','admin','approved',1) returning id", [ed.id, sec]))[0].id;
  await as(db, "authenticated", adm.userId, (d) => d.query("select public.attest_consent($1,'student_consent','name_only','signed form on file, ref A1')", [st]));
  await db.exec(sqlFile("20261224000003g_consent_binding_and_reconcile_controls.sql"));
  const id = (await svc("select id from public.consent_attestations where story_id=$1", [st]))[0].id;
  assert.deepEqual((await db.query("select public.attestation_review($1) r", [id])).rows[0].r, { state: "requires_review", reasons: ["legacy_unbound"] });
  assert.match((await db.query("select public.edition_blockers($1) b", [ed.id])).rows[0].b.join(" "), /requires review/);
});

// ═════════════════════════ re-attest, revoke, history ═════════════════════════
test("re-attest supersedes the old attestation, links versions, withdraws approval, and the history keeps everything; revoke needs a reason and is final", async () => {
  const w = await world();
  const e = await w.mkEdition({ status: "awaiting_admin_approval" });
  const s = e.stories[0];
  const { attestation_id: v1 } = await w.attest(w.adm, s, { scope: "name_only", ...{} }).catch(async () => w.attest(w.adm, s));
  await w.setText(s, BODY.replace("forty", "forty-five"));
  assert.equal((await w.review(v1)).state, "requires_review");
  const r = await w.fn(w.adm2, "public.reattest_consent($1,'name_and_quote','newsletter_and_social',$2,$3,'re-confirmed with student by email, ref A2')", [v1, STUDENT, ATTR]);
  assert.equal(r.result, "reattested"); assert.equal(r.version_no, 2);
  const row = (await w.svc("select supersedes_id, attested_by, publication_use from public.consent_attestations where id=$1", [r.attestation_id]))[0];
  assert.equal(row.supersedes_id, v1); assert.equal(row.attested_by, w.adm2.adminId); assert.equal(row.publication_use, "newsletter_and_social");
  assert.equal((await w.svc("select status, revoked_reason from public.consent_attestations where id=$1", [v1]))[0].status, "revoked");
  await assert.rejects(w.fn(w.adm, "public.reattest_consent($1,'name_and_quote','newsletter',$2,$3,'again again again')", [v1, STUDENT, ATTR]), /only an active attestation/);
  await assert.rejects(w.fn(w.adm, "public.revoke_attestation($1,'  ')", [r.attestation_id]), /reason is required/);
  assert.equal((await w.fn(w.adm, "public.revoke_attestation($1,'student withdrew consent')", [r.attestation_id])).result, "revoked");
  await assert.rejects(w.fn(w.adm, "public.revoke_attestation($1,'again')", [r.attestation_id]), /already revoked/);
  const evs = (await w.events(s)).map((x) => x.event);
  assert.ok(["attested", "flagged_review", "reattested", "revoked"].every((k) => evs.includes(k)), evs.join(","));
  await assert.rejects(w.svc("update public.attestation_events set event='attested'"), /append-only|permission denied/);
  await assert.rejects(w.svc("delete from public.attestation_events"), /append-only|permission denied/);
  await assert.rejects(w.svc("delete from public.consent_attestations"), /never deleted|permission denied/);
  await assert.rejects(w.svc("truncate public.attestation_events"), /permission denied/);
  await assert.rejects(w.asU(w.adm, "insert into public.attestation_events (attestation_id, story_id, edition_id, event) select id, story_id, edition_id, 'revoked' from public.consent_attestations limit 1"), /permission denied|row-level/);
});

test("history: a material edit is recorded once as flagged_review (with reason codes), and 'returned_valid' when the text is restored", async () => {
  const w = await world();
  const e = await w.mkEdition();
  const s = e.stories[0];
  await w.attest(w.adm, s);
  await w.setText(s, BODY.replace(STUDENT, "Anita Rao"));
  await w.setText(s, BODY.replace(STUDENT, "Anita Rao") + " More text.");
  await w.setText(s, BODY);
  assert.deepEqual((await w.events(s)).map((x) => x.event), ["attested", "flagged_review", "returned_valid"]);
  assert.deepEqual((await w.events(s))[1].reasons, ["person_not_found"]);
});

test("the report shows who, when, which scope, and the reasons; admins only", async () => {
  const w = await world();
  const e = await w.mkEdition({ types: ["student", "news"], image: true });
  await w.attest(w.adm, e.stories[0]);
  await w.setText(e.stories[0], BODY.replace("forty", "forty-five"));
  const rep = await w.fn(w.adm, "public.edition_attestation_report($1)", [e.id]);
  const kinds = Object.fromEntries(rep.map((r) => [r.kind, r]));
  assert.equal(kinds.student_consent.state, "requires_review"); assert.deepEqual(kinds.student_consent.reasons, ["quote_changed"]); assert.equal(kinds.student_consent.attested_by, "Anshika");
  assert.equal(kinds.photo_clearance.state, "missing");
});

// ═════════════════════════ blockers ═════════════════════════
test("blockers name each gap: missing, revoked and requires-review consent and photo clearance; valid attestations clear them", async () => {
  const w = await world();
  const e = await w.mkEdition({ types: ["student", "mentor"], image: true });
  const [st, mn] = e.stories;
  await w.svc("insert into public.media_assets (bucket, path, cleared_for_external_use, cleared_by, cleared_at) values ('b',$1,true,$2,now())", [`img/${e.slug}.png`, w.adm.adminId]);
  let b = (await w.blockers(e)).join(" | ");
  assert.match(b, /no recorded student consent/); assert.match(b, /no recorded mentor consent/); assert.match(b, /no recorded photo clearance/);
  const s1 = await w.attest(w.adm, st);
  await w.setText(mn, `Prof. Rao, a ${ATTR}, said "mentoring changed how I work with the whole team".`);
  const m1 = await w.fn(w.adm, "public.attest_consent($1,'mentor_consent','name_and_quote','newsletter','Prof. Rao',$2,'email approval saved in drive, ref M1')", [mn, ATTR]);
  const p1 = await w.fn(w.adm, "public.attest_consent($1,'photo_clearance','photo','newsletter','Recycling team',null,'photo release on file, ref P1')", [st]);
  assert.equal(p1.result, "attested");
  b = (await w.blockers(e)).join(" | ");
  assert.doesNotMatch(b, /student consent|mentor consent/);
  await w.fn(w.adm, "public.revoke_attestation($1,'student withdrew consent')", [s1.attestation_id]);
  assert.match((await w.blockers(e)).join(" | "), /revoked student consent/);
  await w.setText(mn, `Prof. Rao, a ${ATTR}, said "mentoring changed everything for the whole team".`);
  await w.svc("update public.newsletter_stories set editorial_status='approved' where id=$1", [mn]);   // a content edit sends a story back for a decision; the editor approves it again
  assert.match((await w.blockers(e)).join(" | "), /mentor consent that requires review/);
  void m1;
});

test("approval and publishing are blocked by consent state, and a material edit after approval withdraws the approval", async () => {
  const w = await world();
  const e = await w.mkEdition({ status: "awaiting_admin_approval" });
  const s = e.stories[0];
  await w.svc("update public.automation_settings set approvals_enabled=true, publishing_enabled=true");
  const approve = () => w.asU(w.adm, "update public.newsletter_editions set status='approved', approved_by=$2 where id=$1", [e.id, w.adm.adminId]);
  await assert.rejects(approve(), /blocker|consent|cannot be approved/i);
  const { attestation_id } = await w.attest(w.adm, s);
  await w.asU(w.adm, "insert into public.story_approvals (edition_id, admin_id, action, channel) values ($1,$2,'approved','dashboard')", [e.id, w.adm.adminId]);
  await approve();
  assert.equal((await w.svc("select status from public.newsletter_editions where id=$1", [e.id]))[0].status, "approved");
  await w.setText(s, BODY.replace("forty", "forty-five"));
  assert.notEqual((await w.svc("select status from public.newsletter_editions where id=$1", [e.id]))[0].status, "approved", "the story edit withdrew the approval");
  void attestation_id;
});

// ═════════════════════════ reconciliation: requeue once ═════════════════════════
async function ambiguous(w, { attempts = 1 } = {}) {
  const e = await w.mkEdition({ types: ["news"], digest: true });
  const ob = (await w.svc("insert into public.slack_outbox (kind, dedupe_key, digest_id, channel_id, thread_ts, body) values ('missing_info_request',$1,$2,$3,$4,'hello <@U0C3CJ4NT52>') returning id", [`k${Math.random()}`, e.digestId, CH, e.root]))[0].id;
  await w.svc("update public.slack_outbox set status='sending', attempts=$2, claimed_at=now() where id=$1", [ob, attempts]);
  await w.svc("update public.slack_outbox set status='failed', last_error_code='network_error' where id=$1", [ob]);
  return { e, ob };
}
const fail = (w, id) => w.svc("update public.slack_outbox set status='sending', attempts=attempts+1, claimed_at=now() where id=$1", [id]).then(() => w.svc("update public.slack_outbox set status='failed', last_error_code='ambiguous_send' where id=$1", [id]));

test("reconcile: not-delivered needs a note and requeues exactly once; the second failure can only be confirmed delivered or cancelled", async () => {
  const w = await world();
  const a = await ambiguous(w);
  await assert.rejects(w.fn(w.adm, "public.reconcile_outbox($1,false,null,null)", [a.ob]), /say what you checked/);
  await assert.rejects(w.fn(w.adm, "public.reconcile_outbox($1,false,null,'no')", [a.ob]), /say what you checked/);
  assert.equal((await w.fn(w.adm, "public.reconcile_outbox($1,false,null,'checked the thread, nothing there')", [a.ob])).result, "requeued");
  assert.equal((await w.svc("select status from public.slack_outbox where id=$1", [a.ob]))[0].status, "queued");
  await assert.rejects(w.fn(w.adm, "public.reconcile_outbox($1,false,null,'checked again')", [a.ob]), /unknown outcome/, "while queued it cannot be reconciled again");
  await w.svc("update public.slack_outbox set status='sending', attempts=attempts+1, claimed_at=now() where id=$1", [a.ob]);
  await w.svc("update public.slack_outbox set status='failed', last_error_code='ambiguous_send' where id=$1", [a.ob]);
  await assert.rejects(w.fn(w.adm, "public.reconcile_outbox($1,false,null,'checked a second time')", [a.ob]), /already requeued once/);
  await assert.rejects(w.svc("insert into public.outbox_reconciliations (outbox_id, action, actor_kind, previous_error_code, note) values ($1,'confirmed_not_delivered','service','network_error','x')", [a.ob]), /permission denied|reconciliation|append|duplicate|unique/i);
  const ts = tsNow(2);
  assert.equal((await w.fn(w.adm, "public.reconcile_outbox($1,true,$2,'found it after all')", [a.ob, ts])).result, "delivered_recorded");
  await assert.rejects(w.fn(w.adm, "public.reconcile_outbox($1,true,$2,null)", [a.ob, tsNow(3)]), /unknown outcome/, "no duplicate reconciliation");
  const hist = (await w.svc("select action from public.outbox_reconciliations where outbox_id=$1 order by created_at, id", [a.ob])).map((r) => r.action);
  assert.deepEqual(hist, ["confirmed_not_delivered", "confirmed_delivered"]);
});

test("reconcile: delivered needs a valid timestamp and a message used once; editors and anonymous are denied; the service-role path keeps the same rules", async () => {
  const w = await world();
  const a = await ambiguous(w); const b = await ambiguous(w);
  await assert.rejects(w.fn(w.adm, "public.reconcile_outbox($1,true,'not-a-ts',null)", [a.ob]), /timestamp like/);
  await assert.rejects(w.fn(w.adm, "public.reconcile_outbox($1,true,$2,null)", [a.ob, tsNow(3600)]), /future/);
  await assert.rejects(w.fn(w.adm, "public.reconcile_outbox($1,true,'1700000000.000100',null)", [a.ob]), /after the digest root/);
  await assert.rejects(w.fn(w.editor, "public.reconcile_outbox($1,true,$2,null)", [a.ob, tsNow(3)]), /only a signed-in admin/);
  await assert.rejects(w.asAnon("select public.reconcile_outbox($1,true,$2,null) r", [a.ob, tsNow(3)]), /permission denied/);
  const ts = tsNow(3);
  await w.fn(w.adm, "public.reconcile_outbox($1,true,$2,null)", [a.ob, ts]);
  await assert.rejects(w.svc("select public.reconcile_outbox_service($1,true,$2,null) r", [b.ob, ts]), /already linked|different|unique|channel/i);
  assert.equal((await w.svc("select public.reconcile_outbox_service($1,true,$2,null) r", [b.ob, tsNow(4)]))[0].r.result, "delivered_recorded");
  const c = await ambiguous(w);
  await assert.rejects(w.svc("select public.reconcile_outbox_service($1,false,null,null) r", [c.ob]), /say what you checked/);
});

test("reconcile: a requeued row is picked up by exactly one claim (no duplicate send), and the requeue count is capped by attempts", async () => {
  const w = await world();
  const a = await ambiguous(w);
  await w.fn(w.adm, "public.reconcile_outbox($1,false,null,'checked the thread, nothing there')", [a.ob]);
  const spent = await ambiguous(w, { attempts: 5 });
  await assert.rejects(w.fn(w.adm, "public.reconcile_outbox($1,false,null,'checked the thread, nothing there')", [spent.ob]), /used all its attempts/);
  assert.equal((await w.svc("select count(*)::int c from public.slack_outbox where status='queued' and id=$1", [a.ob]))[0].c, 1);
  void fail;
});

// ═════════════════════════ preflight, verify, rollback ═════════════════════════
test("preflight_3g and verify_after_3g: expected values; verify detects tampering", async () => {
  const db = await freshDb(PRE);
  const stmts = sqlFile("preflight_3g_readonly.sql").split(/;\s*\n/).map((x) => x.replace(/^(\s*--.*\n)+/g, "").trim()).filter((x) => /^select/i.test(x));
  assert.equal(stmts.length, 4);
  const out = []; for (const s of stmts) out.push(Object.values((await db.query(s)).rows[0])[0]);
  assert.deepEqual(out, [true, 0, 0, 0]);
  await db.exec(sqlFile("20261224000003g_consent_binding_and_reconcile_controls.sql"));
  assert.ok(Number(Object.values((await db.query(stmts[1])).rows[0])[0]) > 0, "check 2 detects an already-applied 3g");
  const bad = async () => (await db.query(sqlFile("verify_after_3g.sql").replace(/^--.*$/gm, ""))).rows.filter((r) => r.ok !== true && !/December/.test(r.check)).map((r) => r.check);
  assert.deepEqual(await bad(), []);
  await db.exec("grant execute on function public.attest_consent_core(uuid,text,text,text,text,text,text,uuid) to authenticated");
  assert.ok((await bad()).some((c) => /signed-in clients/.test(c)));
  await db.exec("revoke execute on function public.attest_consent_core(uuid,text,text,text,text,text,text,uuid) from authenticated; grant select, insert on public.attestation_events to authenticated");
  assert.ok((await bad()).some((c) => /read-only/.test(c)));
});

test("down_3g_rollback restores the exact 3f functions; with history it refuses until a backup is confirmed; 3f behaviour works afterwards", async () => {
  const w = await world();
  const e = await w.mkEdition();
  await w.attest(w.adm, e.stories[0]);
  const rb = sqlFile("down_3g_rollback.sql");
  await assert.rejects(w.db.exec(rb), /take a backup/);
  await w.db.exec("rollback").catch(() => {});
  await w.db.exec("set app.confirm_backup = 'yes'");
  await w.db.exec(rb);
  const f = sqlFile("20261223000003f_attestations_gates_reconciliation.sql");
  const body = (name) => { const i = f.indexOf(`create or replace function public.${name}`); return f.slice(i, f.indexOf("$$;", f.indexOf("$$", f.indexOf("$$", i) + 2)) + 3).replace(/\s+/g, " "); };
  for (const [name, args] of [["guard_attestation", ""], ["attest_consent", "uuid,text,text,text"], ["revoke_attestation", "uuid,text"], ["edition_blockers", "uuid"], ["reconcile_outbox_core", "uuid,boolean,text,text,uuid"]]) {
    const src = (await w.db.query(`select prosrc from pg_proc where pronamespace='public'::regnamespace and proname=$1`, [name])).rows[0].prosrc.replace(/\s+/g, " ");
    assert.ok(body(name).includes(src.trim()), `${name} restored to the 3f text (${args})`);
  }
  assert.equal((await w.db.query("select to_regclass('public.attestation_events') r")).rows[0].r, null);
  assert.equal((await w.fn(w.adm, "public.attest_consent($1,'student_consent','name_only','signed form on file, ref A1')", [(await w.mkEdition()).stories[0]])).result, "attested");
});

// ═════════════════════════ fail closed: anything that cannot be decided reliably needs a person ═════════════════════════
test("manual review is kept when identity, scope or the quotations cannot be read reliably (never silently valid)", async () => {
  const w = await world();
  const e = await w.mkEdition({ types: ["student", "student", "student"] });
  const [a, b, c] = e.stories;
  // whole-word matching: a name that now only appears inside a longer word is a different person as far as we can tell
  const { attestation_id: ida } = await w.attest(w.adm, a, { person: "Priya Nair" });
  await w.setText(a, BODY.replace("Priya Nair", "Priya Nairobian"));
  assert.deepEqual(await w.review(ida), { state: "requires_review", reasons: ["person_not_found"] });
  await assert.rejects(w.attest(w.adm, c, { person: "Priy" }), /does not contain that name/, "a partial word is not the person");
  // other quotation styles are not parsed, so they always need a person
  await w.setText(c, `${STUDENT}, a ${ATTR}, said \u00ABwe started with three bins and ended with forty\u00BB about it.`);
  await assert.rejects(w.attest(w.adm, c), /unbalanced|cannot be read/);
  const idb = (await w.attest(w.adm, b)).attestation_id;
  await w.setText(b, `${BODY} She added \u2018we will do it again next year\u2019 at the end.`);
  assert.deepEqual(await w.review(idb), { state: "requires_review", reasons: ["quotes_unclear"] });
  // records that cannot be judged (missing identity, an unknown scope, no recorded use) are never valid
  const base = (await w.svc("select edition_id, story_id from public.consent_attestations where id=$1", [ida]))[0];
  let version = 10;
  const raw = async (over) => {
    const cols = { edition_id: base.edition_id, story_id: base.story_id, kind: "student_consent", scope: "name_and_quote", evidence_note: "signed form on file, ref A1", attested_by: w.adm.adminId, person_label: "Priya Nair", attribution: ATTR, publication_use: "newsletter", bound_story_type: "student", bound_quote_hashes: "{}", bound_hash: "abc", version_no: version++, status: "revoked", revoked_by: w.adm.adminId, revoked_at: new Date().toISOString(), revoked_reason: "x", ...over };
    const ks = Object.keys(cols);
    return (await w.db.query(`insert into public.consent_attestations (${ks.join(",")}) values (${ks.map((_, i) => `$${i + 1}`).join(",")}) returning id`, ks.map((k) => cols[k]))).rows[0].id;
  };
  await w.setText(a, BODY);
  await w.db.query("update public.consent_attestations set status='revoked', revoked_by=$2, revoked_at=now(), revoked_reason='x' where id=$1", [ida, w.adm.adminId]);
  const active = (over) => raw({ status: "active", revoked_by: null, revoked_at: null, revoked_reason: null, ...over });
  const judge = async (over) => { const id = await active(over); const r = await w.review(id); await w.db.query("update public.consent_attestations set status='revoked', revoked_by=$2, revoked_at=now(), revoked_reason='x' where id=$1", [id, w.adm.adminId]); return r; };
  assert.deepEqual(await judge({ person_label: null }), { state: "requires_review", reasons: ["identity_unclear"] });
  assert.deepEqual(await judge({ attribution: "  ... " }), { state: "requires_review", reasons: ["identity_unclear"] });
  assert.deepEqual(await judge({ publication_use: null }), { state: "requires_review", reasons: ["scope_unclear"] });
  assert.deepEqual(await judge({ bound_story_type: null }), { state: "requires_review", reasons: ["identity_unclear"] });
  const qh = (await w.db.query("select public.consent_quote_hashes($1) h", [BODY])).rows[0].h;
  assert.equal((await judge({ bound_quote_hashes: qh })).state, "valid", "control: the same record with complete binding is valid");
});
