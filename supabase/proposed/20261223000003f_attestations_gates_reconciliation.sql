-- ════════════════════════════════════════════════════════════════════════════════════════
-- PROPOSED migration 3f (Phase 5, Step 2) — human attestations, database feature gates, publish integrity,
-- ambiguous-send reconciliation, and a lock on the first real edition (january-2027).
--
-- STATUS: NOT APPLIED to any real database. Tested only against an in-process Postgres (PGlite) that runs the real migrations
-- 1, 2, 3a, 3b, 3d, 3e first (npm run test:db). It lives in supabase/proposed/ so `supabase db push` never picks it up.
-- REQUIRES 3a, 3b, 3d and 3e first (it refuses to run otherwise). 3c stays excluded; 3f works with or without it.
-- Nothing here posts to Slack, calls an AI, approves or publishes anything. It REPLACES four earlier functions
-- (guard_settings_protected, guard_outbox, edition_blockers, guard_edition_status); down_3f_rollback.sql restores the earlier bodies.
--
-- What it does:
--   H2  consent_attestations: a HUMAN (signed-in full admin) records, per story, student consent, mentor consent and photo clearance
--       (who, when, scope, evidence note). edition_blockers() refuses approval of an edition with an approved student/mentor story
--       lacking an active attestation, or an approved story with an image lacking a photo-clearance attestation. Expired requests
--       keep blocking. An AI, a Slack reply or the service role can never create an attestation.
--   H3  outbox_reconciliations + reconcile_outbox(): a person (or, later, the service role after reading Slack) confirms that an
--       ambiguously failed send WAS delivered (records the Slack timestamp, so replies work again) or was NOT (requeues it once).
--   M3  automation_settings.approvals_enabled / publishing_enabled (default FALSE): enforced in the database. Approving needs
--       approvals_enabled, publishing needs publishing_enabled. A dashboard admin may switch them OFF, never ON.
--   M4  publish_events can no longer be written by clients: events are written only by publish_edition() / rollback_published_edition(),
--       are append-only, and an edition can only become 'published' through publish_edition().
--   M6  protected_editions: january-2027 is locked until the owner unlocks it, so no digest or edition can be created for it by sample,
--       test or accidental operations. (Sample data is already impossible in production by year; real years are impossible in staging.)
-- ════════════════════════════════════════════════════════════════════════════════════════
begin;

do $$ begin
  if to_regclass('public.admin_audit_log') is null or to_regclass('public.slack_outbox') is null
     or not exists (select 1 from pg_trigger where tgname = 'stories_lock' and not tgisinternal) then
    raise exception 'migration 3f requires 3a, 3b, 3d and 3e to be applied first';
  end if;
end $$;

-- 1. Database gates (M3) and the settings guard that knows about them ------------------------------------------------------
alter table public.automation_settings
  add column if not exists approvals_enabled  boolean not null default false,
  add column if not exists publishing_enabled boolean not null default false;
comment on column public.automation_settings.approvals_enabled  is 'FALSE = no approval can be recorded and no edition can become approved, for anyone. Enabled only by the service role or a migration.';
comment on column public.automation_settings.publishing_enabled is 'FALSE = no edition can become published, for anyone. Enabled only by the service role or a migration.';

create or replace function public.guard_settings_protected() returns trigger
language plpgsql set search_path = '' as $$
declare k text; o jsonb := to_jsonb(old); n jsonb := to_jsonb(new);
begin
  -- current_user is the PostgREST role for dashboard sessions; the service role and migrations run as other roles.
  if current_user in ('authenticated', 'anon') then
    for k in select key from jsonb_each(n) loop
      if n->k is not distinct from o->k then continue; end if;
      if k = 'updated_at' then continue; end if;
      if k = 'enabled' and (o->>k)::boolean and not (n->>k)::boolean then continue; end if;
      if k = 'dry_run' and not (o->>k)::boolean and (n->>k)::boolean then continue; end if;
      if k in ('notifications_enabled', 'approvals_enabled', 'publishing_enabled') and (o->>k)::boolean and not (n->>k)::boolean then continue; end if;
      if k = 'approval_expiry_hours' and (n->>k)::int < (o->>k)::int then continue; end if;
      raise exception 'automation setting "%" can only be changed by the service role or a migration (a dashboard admin may only switch things off, turn dry run on, or shorten the approval window)', k;
    end loop;
  end if;
  return new;
end $$;

-- 2. Locked editions (M6) -------------------------------------------------------------------------------------------------------
create table public.protected_editions (
  slug         text primary key check (slug ~ '^[a-z]+-[0-9]{4}$'),
  edition_key  text not null unique check (edition_key ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  mode         text not null check (mode in ('immutable', 'locked_until_unlocked')),
  unlocked     boolean not null default false,
  unlocked_at  timestamptz,
  reason       text not null check (char_length(reason) between 5 and 300),
  created_at   timestamptz not null default now(),
  constraint protected_unlock_only_when_lockable check (mode = 'locked_until_unlocked' or not unlocked),
  constraint protected_unlock_has_time check (unlocked = (unlocked_at is not null))
);
insert into public.protected_editions (slug, edition_key, mode, reason) values
  ('december-2026', '2026-12', 'immutable', 'Seed edition. Never published, rolled back or changed by the workflow (also enforced in the functions).'),
  ('january-2027',  '2027-01', 'locked_until_unlocked', 'First real edition. No digest or edition can be created for it until the owner unlocks it, so sample or test data cannot land there.');

create or replace function public.guard_protected_editions() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then raise exception 'protected editions are never deleted'; end if;
  if new.slug is distinct from old.slug or new.edition_key is distinct from old.edition_key or new.mode is distinct from old.mode
     or new.reason is distinct from old.reason or new.created_at is distinct from old.created_at then
    raise exception 'only the unlocked flag of a protected edition can change';
  end if;
  if new.unlocked and not old.unlocked then new.unlocked_at := now(); end if;
  if not new.unlocked then new.unlocked_at := null; end if;
  return new;
end $$;
create trigger protected_editions_guard before update or delete on public.protected_editions for each row execute function public.guard_protected_editions();

-- SECURITY DEFINER: the trigger reads protected_editions on behalf of every writer, including ones with no grant on it.
create or replace function public.guard_locked_edition() returns trigger
language plpgsql security definer set search_path = '' as $$
declare k text; sl text := null;
begin
  if tg_table_name = 'slack_digests' then k := new.edition_key;
  else k := new.year::text || '-' || lpad(new.month::text, 2, '0'); sl := new.slug; end if;
  if exists (select 1 from public.protected_editions p where p.mode = 'locked_until_unlocked' and not p.unlocked and (p.edition_key = k or p.slug = sl)) then
    raise exception 'edition % is locked: the owner must unlock it (protected_editions) before any digest or edition can be created for it', k;
  end if;
  return new;
end $$;
create trigger digests_locked_edition  before insert on public.slack_digests     for each row execute function public.guard_locked_edition();
create trigger editions_locked_edition before insert on public.newsletter_editions for each row execute function public.guard_locked_edition();

-- 3. Consent and photo-clearance attestations (H2) ---------------------------------------------------------------------------
create table public.consent_attestations (
  id            uuid primary key default gen_random_uuid(),
  edition_id    uuid not null references public.newsletter_editions(id) on delete restrict,
  story_id      uuid not null references public.newsletter_stories(id) on delete restrict,
  kind          text not null check (kind in ('student_consent', 'mentor_consent', 'photo_clearance')),
  scope         text not null check (scope in ('name_only', 'name_and_quote', 'full_story', 'photo')),
  evidence_note text not null check (char_length(btrim(evidence_note)) between 5 and 300 and evidence_note !~ '[<>`@]' and evidence_note !~ '[0-9]{8,}' and evidence_note !~ '[[:cntrl:]]'),
  attested_by   uuid not null references public.admin_users(id) on delete restrict,
  attested_at   timestamptz not null default now(),
  status        text not null default 'active' check (status in ('active', 'revoked')),
  revoked_by    uuid references public.admin_users(id) on delete restrict,
  revoked_at    timestamptz,
  revoked_reason text check (revoked_reason is null or char_length(revoked_reason) between 1 and 200),
  constraint attestation_scope_matches_kind check ((kind = 'photo_clearance') = (scope = 'photo')),
  constraint attestation_revocation_complete check ((status = 'active' and revoked_by is null and revoked_at is null and revoked_reason is null)
                                                 or (status = 'revoked' and revoked_by is not null and revoked_at is not null and revoked_reason is not null))
);
create unique index attestation_one_active on public.consent_attestations (story_id, kind) where status = 'active';
create index attestation_edition_idx on public.consent_attestations (edition_id, status);

-- An attestation is a record of a human decision: only its revocation can ever be written, once. Rows are never deleted.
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
create trigger attestation_guard before update or delete on public.consent_attestations for each row execute function public.guard_attestation();

-- Only a signed-in FULL ADMIN can attest. There is no service-role entry point: AI output, Slack replies and automation cannot attest.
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

-- edition_blockers: the earlier checks, plus (a) expired requests still block, (b) attestations are required. -------------------------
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

-- 4. Database gates on approval and publication (M3) and publish integrity (M4) ------------------------------------------------------
create or replace function public.guard_approval_flag() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.action = 'approved' and not coalesce((select approvals_enabled from public.automation_settings where id = 1), false) then
    raise exception 'approvals are disabled in the database (automation_settings.approvals_enabled is false)';
  end if;
  return new;
end $$;
create trigger approvals_flag_guard before insert on public.story_approvals for each row execute function public.guard_approval_flag();

create or replace function public.guard_edition_status() returns trigger
language plpgsql set search_path = '' as $$
declare b text[]; g record; api boolean := current_user in ('authenticated', 'anon', 'service_role');
begin
  if auth.uid() is not null and new.approved_by is distinct from old.approved_by
     and new.approved_by is distinct from public.current_admin_id() and new.approved_by is not null then
    raise exception 'approved_by must be the signed-in admin';
  end if;
  if new.status is distinct from old.status then
    select approvals_enabled, publishing_enabled into g from public.automation_settings where id = 1;
    if old.status = 'published' and new.status not in ('published','archived') then
      raise exception 'a published edition can only be archived';
    end if;
    if old.status = 'published' and new.status = 'archived' and api then
      raise exception 'a published edition is withdrawn only through rollback_published_edition()';
    end if;
    if new.status = 'approved' then
      if g.approvals_enabled is not true then raise exception 'approvals are disabled in the database (automation_settings.approvals_enabled is false)'; end if;
      if new.approved_by is null and new.approved_via_slack_user is null then raise exception 'approval must record who approved'; end if;
      b := public.edition_blockers(new.id);
      if cardinality(b) > 0 then raise exception 'cannot approve: %', b[1]; end if;
      if not public.has_valid_edition_approval(new.id) then raise exception 'cannot approve: no valid, current approval decision is recorded'; end if;
      new.approved_at := coalesce(new.approved_at, now());
    end if;
    if new.status = 'published' then
      if api or coalesce(current_setting('app.publishing', true), '') <> 'on' then
        raise exception 'an edition is published only through publish_edition(), which also records the publish event';
      end if;
      if g.publishing_enabled is not true then raise exception 'publishing is disabled in the database (automation_settings.publishing_enabled is false)'; end if;
      if old.status <> 'approved' then
        raise exception 'edition must be approved before it can be published (current status: %)', old.status;
      end if;
      if not public.has_valid_edition_approval(new.id) then
        raise exception 'the approval is missing, expired or no longer matches the current content';
      end if;
      b := public.edition_blockers(new.id);
      if cardinality(b) > 0 then raise exception 'cannot publish: %', b[1]; end if;
      new.published_at := coalesce(new.published_at, now());
    end if;
    if new.status in ('approved','published') and auth.uid() is not null and not public.is_full_admin() then
      raise exception 'only an admin can approve or publish an edition';
    end if;
    if old.status = 'approved' and new.status not in ('approved','published','archived') then
      new.approved_by := null; new.approved_at := null; new.approved_via_slack_user := null;
    end if;
  end if;
  return new;
end $$;

-- publish_events: written only by publish_edition() and rollback_published_edition(); append-only.
drop policy if exists publish_events_admin_insert on public.publish_events;
revoke insert on public.publish_events from authenticated;
revoke insert, update, delete, truncate on public.publish_events from service_role;
alter table public.publish_events drop constraint publish_events_previous_edition_id_fkey;
alter table public.publish_events add constraint publish_events_previous_edition_id_fkey foreign key (previous_edition_id) references public.newsletter_editions(id) on delete restrict;
create or replace function public.guard_publish_events() returns trigger
language plpgsql set search_path = '' as $$
begin raise exception 'publish events are append-only'; end $$;
create trigger publish_events_immutable before update or delete on public.publish_events for each row execute function public.guard_publish_events();

create or replace function public.publish_edition(p_edition uuid, p_note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare adm uuid := public.current_admin_id(); e public.newsletter_editions; prev uuid;
begin
  if auth.uid() is null or not public.is_full_admin() then raise exception 'only a signed-in admin can publish'; end if;
  select * into e from public.newsletter_editions where id = p_edition for update;
  if not found then raise exception 'edition not found'; end if;
  if exists (select 1 from public.protected_editions p where p.slug = e.slug and p.mode = 'immutable') then raise exception 'the protected seed edition cannot be published'; end if;
  if e.status <> 'approved' then raise exception 'edition must be approved before it can be published (current status: %)', e.status; end if;
  select id into prev from public.newsletter_editions where status = 'published' and id <> e.id order by published_at desc limit 1;
  perform set_config('app.publishing', 'on', true);
  -- Event first and edition second, in one transaction: if the database refuses the status change (flag off, expired approval, blockers), the event is rolled back too.
  insert into public.publish_events (edition_id, action, admin_id, previous_edition_id, content_version, note)
    values (e.id, 'publish', adm, prev, e.content_version, left(p_note, 300));
  update public.newsletter_editions set status = 'published' where id = e.id;
  perform set_config('app.publishing', 'off', true);
  return jsonb_build_object('result', 'published', 'edition_id', e.id);
end $$;

-- 5. Ambiguous-send reconciliation (H3) ----------------------------------------------------------------------------------------------
create table public.outbox_reconciliations (
  id                  uuid primary key default gen_random_uuid(),
  outbox_id           uuid not null references public.slack_outbox(id) on delete restrict,
  action              text not null check (action in ('confirmed_delivered', 'confirmed_not_delivered')),
  actor_kind          text not null check (actor_kind in ('admin', 'service')),
  actor_admin_id      uuid references public.admin_users(id) on delete restrict,
  slack_ts            text check (slack_ts is null or slack_ts ~ '^[0-9]{10}\.[0-9]{6}$'),
  previous_error_code text,
  note                text check (note is null or (char_length(note) <= 200 and note !~ '[<>`]')),
  created_at          timestamptz not null default now(),
  constraint reconciliation_actor_matches check ((actor_kind = 'admin') = (actor_admin_id is not null)),
  constraint reconciliation_delivered_has_ts check ((action = 'confirmed_delivered') = (slack_ts is not null))
);
create unique index reconciliation_delivered_once on public.outbox_reconciliations (outbox_id) where action = 'confirmed_delivered';
create or replace function public.guard_reconciliation() returns trigger
language plpgsql set search_path = '' as $$
begin raise exception 'reconciliation records are append-only'; end $$;
create trigger reconciliation_immutable before update or delete on public.outbox_reconciliations for each row execute function public.guard_reconciliation();

-- The outbox state machine, plus ONE extra door: failed -> sent (delivered) and failed -> queued (not delivered), only from inside
-- the reconcile functions (they run as the function owner, and mark the transaction). Clients and the service role cannot use it directly.
create or replace function public.guard_outbox() returns trigger
language plpgsql set search_path = '' as $$
declare s record; dg public.slack_digests; ed_slug text; busy int;
        recon boolean := current_user not in ('authenticated', 'anon', 'service_role') and coalesce(current_setting('app.outbox_reconcile', true), '') = 'on';
begin
  if tg_op = 'INSERT' then
    if new.status <> 'queued' or new.attempts <> 0 then raise exception 'outbox rows start queued with 0 attempts'; end if;
    select newsletter_channel_id into s from public.automation_settings where id = 1;
    if new.channel_id is distinct from s.newsletter_channel_id then raise exception 'outbox rows may only target the configured newsletter channel'; end if;
    select * into dg from public.slack_digests where digest_id = new.digest_id and channel_id = new.channel_id and root_ts = new.thread_ts;
    if not found then raise exception 'outbox rows may only reply inside a known digest thread'; end if;
    select slug into ed_slug from public.newsletter_editions where id = dg.edition_id;
    if ed_slug = 'december-2026' then raise exception 'december-2026 is protected; nothing is queued for it'; end if;
    select count(*) into busy from public.slack_outbox where digest_id = new.digest_id and status in ('queued','sending');
    if busy >= 10 then raise exception 'too many unsent messages for this digest'; end if;
    return new;
  end if;
  -- UPDATE: the content and addressing are immutable; only delivery state moves, along a fixed state machine.
  if new.kind is distinct from old.kind or new.dedupe_key is distinct from old.dedupe_key or new.digest_id is distinct from old.digest_id
     or new.channel_id is distinct from old.channel_id or new.thread_ts is distinct from old.thread_ts or new.body is distinct from old.body
     or new.created_at is distinct from old.created_at or new.id is distinct from old.id then
    raise exception 'outbox content and addressing are immutable';
  end if;
  if new.status is distinct from old.status and not ((old.status, new.status) in
     (('queued','sending'),('queued','cancelled'),('sending','sent'),('sending','queued'),('sending','failed'))
     or (recon and (old.status, new.status) in (('failed','sent'),('failed','queued')))) then
    raise exception 'invalid outbox transition % -> %', old.status, new.status;
  end if;
  if old.status in ('sent','failed','cancelled') and (new.slack_ts is distinct from old.slack_ts or new.attempts is distinct from old.attempts)
     and not (recon and old.status = 'failed' and old.slack_ts is null and new.attempts = old.attempts) then
    raise exception 'a finished outbox row cannot change';
  end if;
  return new;
end $$;

-- Shared by the two entry points below; callable by nobody else.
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

-- A signed-in full admin who looked in Slack. p_delivered true needs the message's Slack timestamp; false requeues it once.
create or replace function public.reconcile_outbox(p_id uuid, p_delivered boolean, p_slack_ts text default null, p_note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.is_full_admin() then raise exception 'only a signed-in admin can reconcile a send'; end if;
  return public.reconcile_outbox_core(p_id, p_delivered, p_slack_ts, p_note, public.current_admin_id());
end $$;

-- The service role, for a later automated step that has itself read the thread in Slack. Recorded as actor 'service'.
create or replace function public.reconcile_outbox_service(p_id uuid, p_delivered boolean, p_slack_ts text default null, p_note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  return public.reconcile_outbox_core(p_id, p_delivered, p_slack_ts, p_note, null);
end $$;

-- 6. RLS and grants ----------------------------------------------------------------------------------------------------------------
alter table public.protected_editions      enable row level security;
alter table public.consent_attestations    enable row level security;
alter table public.outbox_reconciliations  enable row level security;
create policy protected_editions_admin_select     on public.protected_editions     for select to authenticated using (public.is_admin());
create policy attestations_admin_select           on public.consent_attestations   for select to authenticated using (public.is_admin());
create policy reconciliations_admin_select        on public.outbox_reconciliations for select to authenticated using (public.is_admin());
grant select on public.protected_editions, public.consent_attestations, public.outbox_reconciliations to authenticated;
grant select on public.consent_attestations, public.outbox_reconciliations to service_role;
grant select on public.protected_editions to service_role;
grant update (unlocked) on public.protected_editions to service_role;         -- the owner's key unlocks an edition; nothing else is writable

revoke all on function public.attest_consent(uuid, text, text, text), public.revoke_attestation(uuid, text), public.publish_edition(uuid, text),
  public.reconcile_outbox(uuid, boolean, text, text), public.reconcile_outbox_service(uuid, boolean, text, text), public.reconcile_outbox_core(uuid, boolean, text, text, uuid),
  public.guard_protected_editions(), public.guard_locked_edition(), public.guard_attestation(), public.guard_approval_flag(), public.guard_publish_events(), public.guard_reconciliation()
  from public, anon, authenticated;
grant execute on function public.attest_consent(uuid, text, text, text), public.revoke_attestation(uuid, text), public.publish_edition(uuid, text),
  public.reconcile_outbox(uuid, boolean, text, text) to authenticated;                 -- the full-admin check is inside each one
grant execute on function public.reconcile_outbox_service(uuid, boolean, text, text) to service_role;
-- The shared core takes the actor as an argument, so NO client role may call it (the service role could otherwise record an admin as the actor).
revoke all on function public.reconcile_outbox_core(uuid, boolean, text, text, uuid) from service_role;
commit;
