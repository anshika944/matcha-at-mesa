-- ════════════════════════════════════════════════════════════════════════════════════════
-- PROPOSED migration 3g (Phase 5, dashboard controls) — consent binding, attestation history, requeue-once reconciliation.
--
-- STATUS: NOT APPLIED to any real database. Tested only against an in-process Postgres (PGlite) that runs the real migrations
-- 1, 2, 3a, 3b, 3d, 3e and 3f first (npm run test:db). It lives in supabase/proposed/ so `supabase db push` never picks it up.
-- REQUIRES 3f (it refuses to run otherwise). 3f is NOT edited: 3g replaces five of its functions; down_3g_rollback.sql restores them
-- from the exact 3f text. 3c stays excluded.
--
-- What it does:
--   Consent binding. An attestation is bound to the consent-relevant content of ONE story, not to the whole story:
--     * the person (name as written) and, for consent, the attribution text (how they are described), both normalised;
--     * the set of quotations in the story (each normalised and hashed), for the scopes that allow quotes;
--     * the photograph (image path) and its cleared media asset, for photo clearance;
--     * the consent scope, the intended publication use and the story type, which only a new attestation can change.
--   Whether an attestation is still valid is DERIVED from the current story every time (attestation_review), so it cannot go stale
--   or be forgotten. Material changes make it 'requires_review' and block approval and publication until a full admin re-attests or revokes:
--     person_not_found, attribution_changed, story_type_changed, quote_added (scope name_only), quote_changed (a quotation that was not
--     attested), quotes_unclear (unbalanced quotation marks, so the quotations cannot be read reliably), photo_replaced, media_not_cleared,
--     story_removed, legacy_unbound (an attestation recorded before this migration).
--   Minor edits do not invalidate consent: wording elsewhere, formatting, punctuation, case, spacing, reordering, removing a quotation.
--   attestation_events records every attestation, re-attestation, revocation and every change of review state (reason CODES only).
--   Reconciliation: a message can be requeued as 'not delivered' ONCE (and only with a note saying what was checked).
-- Nothing here posts to Slack, calls an AI, approves or publishes anything.
-- ════════════════════════════════════════════════════════════════════════════════════════
begin;

do $$ begin
  if to_regclass('public.consent_attestations') is null or to_regclass('public.outbox_reconciliations') is null
     or not exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'reconcile_outbox_core') then
    raise exception 'migration 3g requires 3f to be applied first';
  end if;
end $$;

-- 1. What an attestation is bound to -------------------------------------------------------------------------------------------
alter table public.consent_attestations
  add column person_label      text check (person_label is null or (char_length(btrim(person_label)) between 2 and 80 and person_label !~ '[<>`@]' and person_label !~ '[[:cntrl:]]' and person_label !~ '[0-9]{6,}')),
  add column attribution       text check (attribution is null or (char_length(btrim(attribution)) between 3 and 120 and attribution !~ '[<>`@]' and attribution !~ '[[:cntrl:]]')),
  add column publication_use   text check (publication_use is null or publication_use in ('newsletter', 'newsletter_and_social')),
  add column bound_story_type  text,
  add column bound_image_path  text,
  add column bound_quote_hashes text[],
  add column bound_hash        text,
  add column version_no        int check (version_no is null or version_no >= 1),
  add column supersedes_id     uuid references public.consent_attestations(id) on delete restrict;
comment on column public.consent_attestations.bound_hash is 'md5 of the consent-relevant content at attestation time (for display and audit). Validity is decided by attestation_review(), not by comparing this hash.';

-- Content normalisation: ASCII punctuation and spacing only, never letters (so it behaves the same in any database locale).
create or replace function public.consent_norm(t text) returns text
language sql immutable set search_path = '' as $$
  select btrim(regexp_replace(lower(coalesce(t, '')), '[\s.,;:!?''"“”‘’()\[\]\-–—]+', ' ', 'g'));
$$;
-- The quotations in a text: passages of at least 8 characters inside straight or curly double quotation marks, normalised and hashed.
create or replace function public.consent_quote_hashes(t text) returns text[]
language sql immutable set search_path = '' as $$
  select coalesce(array_agg(h order by h), '{}'::text[]) from (
    select distinct md5(public.consent_norm(m[1])) as h from regexp_matches(coalesce(t, ''), '[“"]([^“”"]{8,})[”"]', 'g') as m
  ) q;
$$;
-- Whole-word containment of a normalised name or description (so "Priya" is not found inside "Priyanka"). False when the needle normalises to nothing.
create or replace function public.consent_contains(t text, needle text) returns boolean
language sql immutable set search_path = '' as $$
  select public.consent_norm(needle) <> '' and position(' ' || public.consent_norm(needle) || ' ' in ' ' || public.consent_norm(t) || ' ') > 0;
$$;
-- True when the quotations in a text cannot be read reliably: unbalanced straight or curly double quotes, or any other quotation style
-- this migration does not parse (guillemets, low-9 quotes, single curly quotes). Unclear always means a person must look.
create or replace function public.consent_quotes_unclear(t text) returns boolean
language sql immutable set search_path = '' as $$
  select (length(coalesce(t, '')) - length(replace(coalesce(t, ''), '"', ''))) % 2 = 1
      or (length(coalesce(t, '')) - length(replace(coalesce(t, ''), '“', ''))) <> (length(coalesce(t, '')) - length(replace(coalesce(t, ''), '”', '')))
      or coalesce(t, '') ~ '[«»„‚‹›‘]';
$$;
create or replace function public.consent_story_text(p_story uuid) returns text
language sql stable security definer set search_path = '' as $$
  select concat_ws(E'\n', headline, short_description, full_content) from public.newsletter_stories where id = p_story;
$$;

-- 2. History -----------------------------------------------------------------------------------------------------------------------
create table public.attestation_events (
  id             uuid primary key default gen_random_uuid(),
  attestation_id uuid not null references public.consent_attestations(id) on delete restrict,
  story_id       uuid not null references public.newsletter_stories(id) on delete restrict,
  edition_id     uuid not null references public.newsletter_editions(id) on delete restrict,
  event          text not null check (event in ('attested', 'reattested', 'revoked', 'flagged_review', 'returned_valid')),
  actor_admin_id uuid references public.admin_users(id) on delete restrict,          -- null = the database noticed a content change
  reasons        text[] not null default '{}' check (reasons <@ array['person_not_found','attribution_changed','story_type_changed','quote_added','quote_changed','quotes_unclear','identity_unclear','scope_unclear','photo_replaced','media_not_cleared','story_removed','legacy_unbound']),
  created_at     timestamptz not null default clock_timestamp()
);
create index attestation_events_att_idx on public.attestation_events (attestation_id, created_at);
create index attestation_events_edition_idx on public.attestation_events (edition_id, created_at desc);
create or replace function public.guard_attestation_events() returns trigger
language plpgsql set search_path = '' as $$
begin raise exception 'attestation history is append-only'; end $$;
create trigger attestation_events_immutable before update or delete on public.attestation_events for each row execute function public.guard_attestation_events();

-- The bound columns are part of the record: they can never be edited (3f's guard covered only the original columns).
create or replace function public.guard_attestation() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then raise exception 'attestations are never deleted; revoke them instead'; end if;
  if new.id is distinct from old.id or new.edition_id is distinct from old.edition_id or new.story_id is distinct from old.story_id or new.kind is distinct from old.kind
     or new.scope is distinct from old.scope or new.evidence_note is distinct from old.evidence_note or new.attested_by is distinct from old.attested_by
     or new.attested_at is distinct from old.attested_at or new.person_label is distinct from old.person_label or new.attribution is distinct from old.attribution
     or new.publication_use is distinct from old.publication_use or new.bound_story_type is distinct from old.bound_story_type
     or new.bound_image_path is distinct from old.bound_image_path or new.bound_quote_hashes is distinct from old.bound_quote_hashes
     or new.bound_hash is distinct from old.bound_hash or new.version_no is distinct from old.version_no or new.supersedes_id is distinct from old.supersedes_id then
    raise exception 'an attestation cannot be edited; revoke it and record a new one';
  end if;
  if old.status = 'revoked' then raise exception 'a revoked attestation cannot change'; end if;
  return new;
end $$;

-- 3. Is this attestation still valid for the story as it is NOW? (the single source of truth; every gate and every screen uses it) --------
create or replace function public.attestation_review(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare a public.consent_attestations; s public.newsletter_stories; txt text; reasons text[] := '{}'; cur text[];
begin
  select * into a from public.consent_attestations where id = p_id;
  if not found then return null; end if;
  if a.status = 'revoked' then return jsonb_build_object('state', 'revoked', 'reasons', '[]'::jsonb); end if;
  select * into s from public.newsletter_stories where id = a.story_id;
  if not found or s.deleted_at is not null then return jsonb_build_object('state', 'requires_review', 'reasons', '["story_removed"]'::jsonb); end if;
  if a.bound_hash is null then return jsonb_build_object('state', 'requires_review', 'reasons', '["legacy_unbound"]'::jsonb); end if;
  txt := concat_ws(E'\n', s.headline, s.short_description, s.full_content);
  -- Anything this function cannot decide reliably is reported as a reason, never as valid.
  if a.kind not in ('student_consent', 'mentor_consent', 'photo_clearance') or a.scope not in ('name_only', 'name_and_quote', 'full_story', 'photo')
     or (a.kind = 'photo_clearance') <> (a.scope = 'photo') or a.publication_use is null then
    return jsonb_build_object('state', 'requires_review', 'reasons', '["scope_unclear"]'::jsonb);
  end if;
  if a.kind in ('student_consent', 'mentor_consent') then
    if public.consent_norm(a.person_label) = '' or public.consent_norm(a.attribution) = '' or a.bound_story_type is null then
      return jsonb_build_object('state', 'requires_review', 'reasons', '["identity_unclear"]'::jsonb);
    end if;
    if s.story_type is distinct from a.bound_story_type then reasons := array_append(reasons, 'story_type_changed'); end if;
    if not public.consent_contains(txt, a.person_label) then reasons := array_append(reasons, 'person_not_found'); end if;
    if not public.consent_contains(txt, a.attribution) then reasons := array_append(reasons, 'attribution_changed'); end if;
    if public.consent_quotes_unclear(txt) then
      reasons := array_append(reasons, 'quotes_unclear');
    else
      cur := public.consent_quote_hashes(txt);
      if a.scope = 'name_only' and cardinality(cur) > 0 then reasons := array_append(reasons, 'quote_added');
      elsif a.scope in ('name_and_quote', 'full_story') and exists (select 1 from unnest(cur) h where h <> all (coalesce(a.bound_quote_hashes, '{}'))) then reasons := array_append(reasons, 'quote_changed'); end if;
    end if;
  else   -- photo_clearance
    if s.image_path is distinct from a.bound_image_path then reasons := array_append(reasons, 'photo_replaced');
    elsif not exists (select 1 from public.media_assets m where m.path = s.image_path and m.cleared_for_external_use) then reasons := array_append(reasons, 'media_not_cleared'); end if;
  end if;
  return jsonb_build_object('state', case when cardinality(reasons) = 0 then 'valid' else 'requires_review' end, 'reasons', to_jsonb(reasons));
end $$;

-- What an edition needs, per story, and how each need stands. Private: used by edition_blockers and the report.
create or replace function public.consent_requirements(p_edition uuid)
returns table (story_id uuid, kind text, state text, attestation_id uuid, reasons text[])
language sql stable security definer set search_path = '' as $$
  with need as (
    select s.id as sid, k.kind as kind from public.newsletter_stories s
      cross join lateral (values (case when s.story_type = 'student' then 'student_consent' end), (case when s.story_type = 'mentor' then 'mentor_consent' end), (case when s.image_path is not null then 'photo_clearance' end)) k(kind)
     where s.edition_id = p_edition and s.deleted_at is null and k.kind is not null
  ), cur as (
    select n.sid, n.kind,
           (select a.id from public.consent_attestations a where a.story_id = n.sid and a.kind = n.kind order by (a.status = 'active') desc, a.attested_at desc, a.id limit 1) as aid
      from need n
  )
  select c.sid, c.kind,
         case when c.aid is null then 'missing' else coalesce(public.attestation_review(c.aid)->>'state', 'missing') end,
         c.aid,
         coalesce(array(select jsonb_array_elements_text(public.attestation_review(c.aid)->'reasons')), '{}'::text[])
    from cur c;
$$;

-- edition_blockers: 3f's checks, with attestations judged by attestation_review() and each gap named separately.
create or replace function public.edition_blockers(p_edition uuid) returns text[]
language plpgsql stable security definer set search_path = '' as $$
declare r text[] := '{}'; n int; k record; lbl text;
begin
  if not exists (select 1 from public.newsletter_stories where edition_id = p_edition and deleted_at is null and editorial_status = 'approved') then
    r := array_append(r, 'No story has been approved yet.');
  end if;
  select count(*) into n from public.newsletter_stories
    where edition_id = p_edition and deleted_at is null and editorial_status not in ('approved','rejected','published');
  if n > 0 then r := array_append(r, n || ' story(ies) are still awaiting a decision.'); end if;
  select count(*) into n from public.newsletter_stories s
    where s.edition_id = p_edition and s.deleted_at is null and s.editorial_status = 'approved' and s.image_path is not null
      and not exists (select 1 from public.media_assets m where m.path = s.image_path and m.cleared_for_external_use);
  if n > 0 then r := array_append(r, n || ' approved story(ies) have an image that is not cleared.'); end if;
  select count(*) into n from public.newsletter_stories s
    where s.edition_id = p_edition and s.deleted_at is null and s.editorial_status = 'approved'
      and coalesce(s.source_type, '') not in ('seed','admin')
      and not exists (select 1 from public.content_sources c where c.story_id = s.id and c.verified_at is not null);
  if n > 0 then r := array_append(r, n || ' approved story(ies) have unverified sources.'); end if;
  select count(*) into n from public.missing_content_requests where edition_id = p_edition and request_status in ('pending','sent','responded','expired');
  if n > 0 then r := array_append(r, n || ' missing-content request(s) are still open (an expired request stays open until a person closes it).'); end if;
  for k in
    select q.kind, q.state, count(*) as c
      from public.consent_requirements(p_edition) q join public.newsletter_stories s on s.id = q.story_id
     where s.editorial_status = 'approved' and q.state <> 'valid'
     group by q.kind, q.state
     order by q.kind, case q.state when 'missing' then 1 when 'revoked' then 2 else 3 end
  loop
    lbl := case k.kind when 'student_consent' then 'student consent' when 'mentor_consent' then 'mentor consent' else 'photo clearance' end;
    r := array_append(r, k.c || ' approved ' || case k.kind when 'student_consent' then 'student ' when 'mentor_consent' then 'mentor ' else '' end || 'story(ies)' || case k.kind when 'photo_clearance' then ' with an image' else '' end
      || case k.state when 'missing' then ' have no recorded ' || lbl || '.'
                      when 'revoked' then ' have a revoked ' || lbl || '.'
                      else ' have ' || lbl || ' that requires review (the content it was given for has changed).' end);
  end loop;
  return r;
end $$;

-- A read-only report for the dashboard (any admin): per story and need, the state, the reasons and who/when/what was attested.
create or replace function public.edition_attestation_report(p_edition uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'only an admin can read the consent report'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'story_id', q.story_id, 'headline', s.headline, 'story_type', s.story_type, 'editorial_status', s.editorial_status, 'kind', q.kind, 'state', q.state, 'reasons', to_jsonb(q.reasons),
      'attestation_id', q.attestation_id, 'scope', a.scope, 'publication_use', a.publication_use, 'person_label', a.person_label, 'attribution', a.attribution, 'version_no', a.version_no,
      'bound_hash', a.bound_hash, 'attested_at', a.attested_at, 'attested_by', (select name from public.admin_users where id = a.attested_by), 'evidence_note', a.evidence_note,
      'revoked_at', a.revoked_at, 'revoked_by', (select name from public.admin_users where id = a.revoked_by), 'revoked_reason', a.revoked_reason,
      'bound_image_path', a.bound_image_path, 'image_path', s.image_path) order by s.display_order, q.kind)
    from public.consent_requirements(p_edition) q
    join public.newsletter_stories s on s.id = q.story_id
    left join public.consent_attestations a on a.id = q.attestation_id), '[]'::jsonb);
end $$;

-- 4. Recording, re-attesting and revoking (signed-in full admins only; there is no service-role door) ----------------------------------
create or replace function public.attest_consent_core(p_story uuid, p_kind text, p_scope text, p_use text, p_person text, p_attribution text, p_evidence text, p_supersedes uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare adm uuid := public.current_admin_id(); st public.newsletter_stories; ed public.newsletter_editions; txt text; qh text[]; aid uuid; v int; person text := btrim(p_person); attr text := nullif(btrim(p_attribution), '');
        bhash text;
begin
  if auth.uid() is null or not public.is_full_admin() then raise exception 'only a signed-in admin can record an attestation'; end if;
  if p_kind is null or p_kind not in ('student_consent', 'mentor_consent', 'photo_clearance') then raise exception 'kind must be student_consent, mentor_consent or photo_clearance'; end if;
  if p_scope is null or p_scope not in ('name_only', 'name_and_quote', 'full_story', 'photo') then raise exception 'scope must be name_only, name_and_quote, full_story or photo'; end if;
  if (p_kind = 'photo_clearance') <> (p_scope = 'photo') then raise exception 'photo clearance has scope photo, and consent never does'; end if;
  if p_use is null or p_use not in ('newsletter', 'newsletter_and_social') then raise exception 'publication use must be newsletter or newsletter_and_social'; end if;
  if person is null or char_length(person) not between 2 and 80 or person ~ '[<>`@]' or person ~ '[[:cntrl:]]' or char_length(public.consent_norm(person)) < 2 then raise exception 'the person must be a plain name of 2 to 80 characters'; end if;
  select * into st from public.newsletter_stories where id = p_story for update;
  if not found or st.deleted_at is not null then raise exception 'story not found'; end if;
  select * into ed from public.newsletter_editions where id = st.edition_id;
  if exists (select 1 from public.protected_editions p where p.slug = ed.slug and p.mode = 'immutable') then raise exception 'the protected seed edition cannot be changed'; end if;
  if ed.status in ('published', 'archived') then raise exception 'published editions are read-only'; end if;
  txt := concat_ws(E'\n', st.headline, st.short_description, st.full_content);
  if p_kind = 'photo_clearance' then
    if st.image_path is null then raise exception 'this story has no photograph to clear'; end if;
    attr := null; qh := null;
  else
    if p_kind = 'student_consent' and st.story_type <> 'student' then raise exception 'student consent is recorded on a student story'; end if;
    if p_kind = 'mentor_consent' and st.story_type <> 'mentor' then raise exception 'mentor consent is recorded on a mentor story'; end if;
    if attr is null or char_length(attr) not between 3 and 120 or attr ~ '[<>`@]' or attr ~ '[[:cntrl:]]' then raise exception 'the attribution (how the person is described in the story) is required, 3 to 120 plain characters'; end if;
    if not public.consent_contains(txt, person) then raise exception 'the story text does not contain that name; the attestation must match the story as written'; end if;
    if not public.consent_contains(txt, attr) then raise exception 'the story text does not contain that attribution; the attestation must match the story as written'; end if;
    if public.consent_quotes_unclear(txt) then raise exception 'the quotation marks in the story are unbalanced, so its quotations cannot be read reliably; fix the text first'; end if;
    qh := public.consent_quote_hashes(txt);
    if p_scope = 'name_only' and cardinality(qh) > 0 then raise exception 'the story contains a quotation, so name_only is too narrow; choose name_and_quote or full_story'; end if;
  end if;
  select coalesce(max(version_no), 0) + 1 into v from public.consent_attestations where story_id = st.id and kind = p_kind;
  bhash := md5(concat_ws('|', p_kind, p_scope, p_use, public.consent_norm(person), public.consent_norm(attr), st.story_type, coalesce(case when p_kind = 'photo_clearance' then st.image_path end, ''), array_to_string(coalesce(qh, '{}'), ',')));
  if p_supersedes is not null then
    update public.consent_attestations set status = 'revoked', revoked_by = adm, revoked_at = now(), revoked_reason = 'superseded by a new attestation'
     where id = p_supersedes and story_id = st.id and kind = p_kind and status = 'active';
    if not found then raise exception 'only the active attestation of the same kind on the same story can be re-attested'; end if;
  end if;
  begin
    insert into public.consent_attestations (edition_id, story_id, kind, scope, evidence_note, attested_by, person_label, attribution, publication_use, bound_story_type, bound_image_path, bound_quote_hashes, bound_hash, version_no, supersedes_id)
    values (ed.id, st.id, p_kind, p_scope, btrim(p_evidence), adm, person, attr, p_use, st.story_type, case when p_kind = 'photo_clearance' then st.image_path end, qh, bhash, v, p_supersedes) returning id into aid;
  exception when unique_violation then
    return jsonb_build_object('result', 'already_attested');
  end;
  insert into public.attestation_events (attestation_id, story_id, edition_id, event, actor_admin_id) values (aid, st.id, ed.id, case when p_supersedes is null then 'attested' else 'reattested' end, adm);
  if p_supersedes is not null then perform public.bump_edition(ed.id); end if;      -- a changed attestation needs a fresh look: an approval is withdrawn
  return jsonb_build_object('result', case when p_supersedes is null then 'attested' else 'reattested' end, 'attestation_id', aid, 'version_no', v, 'bound_hash', bhash);
end $$;

drop function if exists public.attest_consent(uuid, text, text, text);
create or replace function public.attest_consent(p_story uuid, p_kind text, p_scope text, p_use text, p_person text, p_attribution text, p_evidence text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  return public.attest_consent_core(p_story, p_kind, p_scope, p_use, p_person, p_attribution, p_evidence, null);
end $$;

-- Re-attest the ACTIVE attestation of a story after a review: the old one is revoked ("superseded") and a new one, bound to the story as it is now, is recorded.
create or replace function public.reattest_consent(p_id uuid, p_scope text, p_use text, p_person text, p_attribution text, p_evidence text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare a public.consent_attestations;
begin
  if auth.uid() is null or not public.is_full_admin() then raise exception 'only a signed-in admin can record an attestation'; end if;
  select * into a from public.consent_attestations where id = p_id;
  if not found then raise exception 'attestation not found'; end if;
  if a.status <> 'active' then raise exception 'only an active attestation can be re-attested; record a new one instead'; end if;
  return public.attest_consent_core(a.story_id, a.kind, p_scope, p_use, p_person, p_attribution, p_evidence, a.id);
end $$;

create or replace function public.revoke_attestation(p_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare adm uuid := public.current_admin_id(); a public.consent_attestations; ed public.newsletter_editions;
begin
  if auth.uid() is null or not public.is_full_admin() then raise exception 'only a signed-in admin can revoke an attestation'; end if;
  if coalesce(btrim(p_reason), '') = '' then raise exception 'a reason is required'; end if;
  select * into a from public.consent_attestations where id = p_id for update;
  if not found then raise exception 'attestation not found'; end if;
  if a.status <> 'active' then raise exception 'this attestation is already revoked'; end if;
  select * into ed from public.newsletter_editions where id = a.edition_id;
  if ed.status in ('published', 'archived') then raise exception 'published editions are read-only'; end if;
  update public.consent_attestations set status = 'revoked', revoked_by = adm, revoked_at = now(), revoked_reason = left(btrim(p_reason), 200) where id = a.id;
  insert into public.attestation_events (attestation_id, story_id, edition_id, event, actor_admin_id) values (a.id, a.story_id, a.edition_id, 'revoked', adm);
  perform public.bump_edition(a.edition_id);
  return jsonb_build_object('result', 'revoked');
end $$;

-- 5. Noticing changes: when a story (or its photograph's clearance) changes, record every attestation whose review state moved ------------
create or replace function public.flag_attestations(p_story uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare a record; rv jsonb; last_ev text;
begin
  for a in select id, story_id, edition_id from public.consent_attestations where story_id = p_story and status = 'active' loop
    rv := public.attestation_review(a.id);
    select e.event into last_ev from public.attestation_events e where e.attestation_id = a.id and e.event in ('attested', 'reattested', 'flagged_review', 'returned_valid') order by e.created_at desc, e.id desc limit 1;
    if rv->>'state' = 'requires_review' and coalesce(last_ev, '') <> 'flagged_review' then
      insert into public.attestation_events (attestation_id, story_id, edition_id, event, reasons) values (a.id, a.story_id, a.edition_id, 'flagged_review', array(select jsonb_array_elements_text(rv->'reasons')));
    elsif rv->>'state' = 'valid' and last_ev = 'flagged_review' then
      insert into public.attestation_events (attestation_id, story_id, edition_id, event) values (a.id, a.story_id, a.edition_id, 'returned_valid');
    end if;
  end loop;
end $$;
create or replace function public.trg_flag_attestations_story() returns trigger
language plpgsql security definer set search_path = '' as $$
begin perform public.flag_attestations(new.id); return null; end $$;
create or replace function public.trg_flag_attestations_media() returns trigger
language plpgsql security definer set search_path = '' as $$
declare sid uuid;
begin
  for sid in select s.id from public.newsletter_stories s where s.image_path = new.path or s.image_path = old.path loop perform public.flag_attestations(sid); end loop;
  return null;
end $$;
create trigger stories_attestation_flag after update on public.newsletter_stories for each row execute function public.trg_flag_attestations_story();
create trigger media_attestation_flag after update on public.media_assets for each row execute function public.trg_flag_attestations_media();

-- 6. Reconciliation: one controlled requeue ----------------------------------------------------------------------------------------------
create unique index reconciliation_requeued_once on public.outbox_reconciliations (outbox_id) where action = 'confirmed_not_delivered';
create or replace function public.reconcile_outbox_core(p_id uuid, p_delivered boolean, p_slack_ts text, p_note text, p_actor uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.slack_outbox; note text := nullif(btrim(p_note), '');
begin
  if note is not null and (char_length(note) > 200 or note ~ '[<>`]') then raise exception 'the note must be plain text of at most 200 characters'; end if;
  select * into o from public.slack_outbox where id = p_id for update;
  if not found then raise exception 'outbox row not found'; end if;
  if o.status <> 'failed' or o.slack_ts is not null or o.last_error_code is null
     or o.last_error_code not in ('ambiguous_send', 'network_error', 'invalid_response', 'server_error') then
    raise exception 'only a failed send with an unknown outcome can be reconciled';
  end if;
  perform set_config('app.outbox_reconcile', 'on', true);
  if p_delivered then
    if p_slack_ts is null or p_slack_ts !~ '^[0-9]{10}\.[0-9]{6}$' then raise exception 'a Slack timestamp like 1800000001.000100 is required'; end if;
    if p_slack_ts::numeric <= o.thread_ts::numeric then raise exception 'the message must be a reply after the digest root'; end if;
    if o.claimed_at is not null and p_slack_ts::numeric < extract(epoch from o.claimed_at) - 5 then raise exception 'that message is older than the send attempt'; end if;
    if p_slack_ts::numeric > extract(epoch from now()) + 60 then raise exception 'that timestamp is in the future'; end if;
    if exists (select 1 from public.slack_outbox where channel_id = o.channel_id and slack_ts = p_slack_ts) then raise exception 'that message is already linked to another outbox row'; end if;
    update public.slack_outbox set status = 'sent', slack_ts = p_slack_ts, sent_at = now() where id = o.id;
    update public.missing_content_requests set request_status = 'sent', slack_channel_id = o.channel_id, slack_thread_ts = o.thread_ts where outbox_id = o.id and request_status = 'pending';
    insert into public.outbox_reconciliations (outbox_id, action, actor_kind, actor_admin_id, slack_ts, previous_error_code, note)
      values (o.id, 'confirmed_delivered', case when p_actor is null then 'service' else 'admin' end, p_actor, p_slack_ts, o.last_error_code, note);
  else
    if note is null or char_length(note) < 5 then raise exception 'say what you checked in Slack (at least 5 characters) before requeueing'; end if;
    if exists (select 1 from public.outbox_reconciliations where outbox_id = o.id and action = 'confirmed_not_delivered') then
      raise exception 'this message was already requeued once; if it failed again, cancel the request instead of sending a third time';
    end if;
    if o.attempts >= 5 then raise exception 'this message has used all its attempts; cancel the request instead'; end if;
    update public.slack_outbox set status = 'queued', next_attempt_at = now(), claimed_at = null where id = o.id;
    insert into public.outbox_reconciliations (outbox_id, action, actor_kind, actor_admin_id, previous_error_code, note)
      values (o.id, 'confirmed_not_delivered', case when p_actor is null then 'service' else 'admin' end, p_actor, o.last_error_code, note);
  end if;
  perform set_config('app.outbox_reconcile', 'off', true);
  return jsonb_build_object('result', case when p_delivered then 'delivered_recorded' else 'requeued' end, 'outbox_id', o.id);
end $$;

-- 7. RLS and grants ------------------------------------------------------------------------------------------------------------------------
alter table public.attestation_events enable row level security;
create policy attestation_events_admin_select on public.attestation_events for select to authenticated using (public.is_admin());
grant select on public.attestation_events to authenticated, service_role;

revoke all on function public.consent_norm(text), public.consent_contains(text, text), public.consent_quote_hashes(text), public.consent_quotes_unclear(text), public.consent_story_text(uuid), public.attestation_review(uuid),
  public.consent_requirements(uuid), public.edition_attestation_report(uuid), public.attest_consent_core(uuid, text, text, text, text, text, text, uuid), public.attest_consent(uuid, text, text, text, text, text, text),
  public.reattest_consent(uuid, text, text, text, text, text), public.revoke_attestation(uuid, text), public.flag_attestations(uuid), public.trg_flag_attestations_story(), public.trg_flag_attestations_media(),
  public.guard_attestation_events() from public, anon, authenticated;
-- Internal helpers: not even the service role needs them (and the core takes the actor from the session).
revoke all on function public.consent_story_text(uuid), public.attest_consent_core(uuid, text, text, text, text, text, text, uuid), public.flag_attestations(uuid), public.consent_requirements(uuid) from service_role;
grant execute on function public.attest_consent(uuid, text, text, text, text, text, text), public.reattest_consent(uuid, text, text, text, text, text), public.revoke_attestation(uuid, text),
  public.edition_attestation_report(uuid), public.attestation_review(uuid) to authenticated;       -- every one checks the caller inside (attestation_review reads one record's state, no text)
commit;
