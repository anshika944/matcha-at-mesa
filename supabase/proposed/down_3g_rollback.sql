-- ROLLBACK for migration 3g only (run BEFORE the 3f rollback). Tested in PGlite only (src/lib/db-testing/__tests__/phase5-step3-db.test.mjs); NOT tested on real Supabase.
-- Restores the exact 3f text of guard_attestation, attest_consent (4 arguments), revoke_attestation, edition_blockers and reconcile_outbox_core, removes the 3g
-- functions, triggers, index and columns. This DESTROYS the attestation history (attestation_events) and the binding columns. If any
-- attestation event exists it refuses to run until you take a backup and confirm with:   set app.confirm_backup = 'yes';
-- After this rollback attestations are the plain 3f records again (valid while active, no content binding), and reconciliation allows more than one requeue.
begin;
do $$ begin
  if to_regclass('public.attestation_events') is not null and exists (select 1 from public.attestation_events) then
    if coalesce(current_setting('app.confirm_backup', true), '') <> 'yes' then
      raise exception 'attestation history exists: take a backup, then  set app.confirm_backup = ''yes'';  and re-run';
    end if;
  end if;
end $$;

drop trigger if exists stories_attestation_flag on public.newsletter_stories;
drop trigger if exists media_attestation_flag on public.media_assets;
drop index if exists public.reconciliation_requeued_once;
drop function if exists public.edition_attestation_report(uuid);
drop function if exists public.reattest_consent(uuid, text, text, text, text, text);
drop function if exists public.attest_consent(uuid, text, text, text, text, text, text);
drop function if exists public.attest_consent_core(uuid, text, text, text, text, text, text, uuid);
drop function if exists public.flag_attestations(uuid);
drop function if exists public.trg_flag_attestations_story();
drop function if exists public.trg_flag_attestations_media();

-- 3f text of the replaced functions (generated from 20261223000003f_attestations_gates_reconciliation.sql)
create or replace function public.guard_attestation() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then raise exception 'attestations are never deleted; revoke them instead'; end if;
  if new.id is distinct from old.id or new.edition_id is distinct from old.edition_id or new.story_id is distinct from old.story_id or new.kind is distinct from old.kind
     or new.scope is distinct from old.scope or new.evidence_note is distinct from old.evidence_note or new.attested_by is distinct from old.attested_by
     or new.attested_at is distinct from old.attested_at then
    raise exception 'an attestation cannot be edited; revoke it and record a new one';
  end if;
  if old.status = 'revoked' then raise exception 'a revoked attestation cannot change'; end if;
  return new;
end $$;

create or replace function public.attest_consent(p_story uuid, p_kind text, p_scope text, p_evidence text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare adm uuid := public.current_admin_id(); st public.newsletter_stories; ed public.newsletter_editions; aid uuid;
begin
  if auth.uid() is null or not public.is_full_admin() then raise exception 'only a signed-in admin can record an attestation'; end if;
  if p_kind is null or p_kind not in ('student_consent', 'mentor_consent', 'photo_clearance') then raise exception 'kind must be student_consent, mentor_consent or photo_clearance'; end if;
  if p_scope is null or p_scope not in ('name_only', 'name_and_quote', 'full_story', 'photo') then raise exception 'scope must be name_only, name_and_quote, full_story or photo'; end if;
  if (p_kind = 'photo_clearance') <> (p_scope = 'photo') then raise exception 'photo clearance has scope photo, and consent never does'; end if;
  select * into st from public.newsletter_stories where id = p_story for update;
  if not found or st.deleted_at is not null then raise exception 'story not found'; end if;
  select * into ed from public.newsletter_editions where id = st.edition_id;
  if exists (select 1 from public.protected_editions p where p.slug = ed.slug and p.mode = 'immutable') then raise exception 'the protected seed edition cannot be changed'; end if;
  if ed.status in ('published', 'archived') then raise exception 'published editions are read-only'; end if;
  begin
    insert into public.consent_attestations (edition_id, story_id, kind, scope, evidence_note, attested_by)
    values (ed.id, st.id, p_kind, p_scope, btrim(p_evidence), adm) returning id into aid;
  exception when unique_violation then
    return jsonb_build_object('result', 'already_attested');
  end;
  return jsonb_build_object('result', 'attested', 'attestation_id', aid);
end $$;

create or replace function public.edition_blockers(p_edition uuid) returns text[]
language plpgsql stable security definer set search_path = '' as $$
declare r text[] := '{}'; n int;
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
  select count(*) into n from public.newsletter_stories s
    where s.edition_id = p_edition and s.deleted_at is null and s.editorial_status = 'approved' and s.story_type = 'student'
      and not exists (select 1 from public.consent_attestations a where a.story_id = s.id and a.kind = 'student_consent' and a.status = 'active');
  if n > 0 then r := array_append(r, n || ' approved student story(ies) have no recorded student consent.'); end if;
  select count(*) into n from public.newsletter_stories s
    where s.edition_id = p_edition and s.deleted_at is null and s.editorial_status = 'approved' and s.story_type = 'mentor'
      and not exists (select 1 from public.consent_attestations a where a.story_id = s.id and a.kind = 'mentor_consent' and a.status = 'active');
  if n > 0 then r := array_append(r, n || ' approved mentor story(ies) have no recorded mentor consent.'); end if;
  select count(*) into n from public.newsletter_stories s
    where s.edition_id = p_edition and s.deleted_at is null and s.editorial_status = 'approved' and s.image_path is not null
      and not exists (select 1 from public.consent_attestations a where a.story_id = s.id and a.kind = 'photo_clearance' and a.status = 'active');
  if n > 0 then r := array_append(r, n || ' approved story(ies) with an image have no recorded photo clearance.'); end if;
  return r;
end $$;

create or replace function public.reconcile_outbox_core(p_id uuid, p_delivered boolean, p_slack_ts text, p_note text, p_actor uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.slack_outbox; note text := nullif(btrim(p_note), '');
begin
  if note is not null and (char_length(note) > 200 or note ~ '[<>`]') then raise exception 'the note must be plain text of at most 200 characters'; end if;
  select * into o from public.slack_outbox where id = p_id for update;
  if not found then raise exception 'outbox row not found'; end if;
  -- Only a send whose outcome is genuinely unknown may be reconciled. A definite failure (wrong channel, refused, scan failure) may not.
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
    if o.attempts >= 5 then raise exception 'this message has used all its attempts; cancel the request instead'; end if;
    update public.slack_outbox set status = 'queued', next_attempt_at = now(), claimed_at = null where id = o.id;
    insert into public.outbox_reconciliations (outbox_id, action, actor_kind, actor_admin_id, previous_error_code, note)
      values (o.id, 'confirmed_not_delivered', case when p_actor is null then 'service' else 'admin' end, p_actor, o.last_error_code, note);
  end if;
  perform set_config('app.outbox_reconcile', 'off', true);
  return jsonb_build_object('result', case when p_delivered then 'delivered_recorded' else 'requeued' end, 'outbox_id', o.id);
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
  perform public.bump_edition(a.edition_id);          -- withdraws any approval of the edition: its blockers just changed
  return jsonb_build_object('result', 'revoked');
end $$;

drop function if exists public.attestation_review(uuid);
drop function if exists public.consent_requirements(uuid);
drop function if exists public.consent_story_text(uuid);
drop function if exists public.consent_quotes_unclear(text);
drop function if exists public.consent_contains(text, text);
drop function if exists public.consent_quote_hashes(text);
drop function if exists public.consent_norm(text);
drop table if exists public.attestation_events;
drop function if exists public.guard_attestation_events();

alter table public.consent_attestations
  drop column if exists supersedes_id, drop column if exists version_no, drop column if exists bound_hash, drop column if exists bound_quote_hashes,
  drop column if exists bound_image_path, drop column if exists bound_story_type, drop column if exists publication_use, drop column if exists attribution, drop column if exists person_label;

revoke all on function public.attest_consent(uuid, text, text, text) from public, anon, service_role;
grant execute on function public.attest_consent(uuid, text, text, text) to authenticated;
revoke all on function public.reconcile_outbox_core(uuid, boolean, text, text, uuid) from public, anon, authenticated, service_role;
commit;
