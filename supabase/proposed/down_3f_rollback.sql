-- ROLLBACK for migration 3f only (run BEFORE the 3e, 3d and 3a/3b rollbacks). Tested in PGlite only
-- (src/lib/db-testing/__tests__/phase5-step2-db.test.mjs); NOT tested on real Supabase.
-- Restores the four functions 3f replaced (guard_settings_protected, guard_outbox from 3d; edition_blockers from 3a; guard_edition_status from 3b)
-- to their exact earlier text, and the publish_events policy, grants and foreign key. Published editions, publish events and reconciled
-- outbox rows keep their data. This DESTROYS recorded attestations, reconciliation records and unlocked-edition state. If any exist it
-- refuses to run until you take a backup and confirm with:   set app.confirm_backup = 'yes';   (same session, before running this script).
-- After this rollback the database no longer enforces the approval/publish gates or attestations: the application flags are the only gates.
begin;
do $$ begin
  if (to_regclass('public.consent_attestations') is not null and exists (select 1 from public.consent_attestations))
     or (to_regclass('public.outbox_reconciliations') is not null and exists (select 1 from public.outbox_reconciliations))
     or (to_regclass('public.protected_editions') is not null and exists (select 1 from public.protected_editions where unlocked)) then
    if coalesce(current_setting('app.confirm_backup', true), '') <> 'yes' then
      raise exception 'attestations, reconciliation records or an unlocked edition exist: take a backup, then  set app.confirm_backup = ''yes'';  and re-run';
    end if;
  end if;
end $$;

drop trigger if exists approvals_flag_guard on public.story_approvals;
drop trigger if exists digests_locked_edition on public.slack_digests;
drop trigger if exists editions_locked_edition on public.newsletter_editions;
drop trigger if exists publish_events_immutable on public.publish_events;

-- publish_events back to the 3a state
alter table public.publish_events drop constraint if exists publish_events_previous_edition_id_fkey;
alter table public.publish_events add constraint publish_events_previous_edition_id_fkey foreign key (previous_edition_id) references public.newsletter_editions(id) on delete set null;
grant insert on public.publish_events to authenticated;
grant insert, update, delete, truncate on public.publish_events to service_role;
drop policy if exists publish_events_admin_insert on public.publish_events;
create policy publish_events_admin_insert         on public.publish_events         for insert to authenticated with check (public.is_full_admin() and admin_id = public.current_admin_id());

-- guard_settings_protected: exact text from 20261221000003d_automation_outbox.sql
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
      if k = 'notifications_enabled' and (o->>k)::boolean and not (n->>k)::boolean then continue; end if;
      if k = 'approval_expiry_hours' and (n->>k)::int < (o->>k)::int then continue; end if;
      raise exception 'automation setting "%" can only be changed by the service role or a migration (a dashboard admin may only switch things off, turn dry run on, or shorten the approval window)', k;
    end loop;
  end if;
  return new;
end $$;

-- guard_outbox: exact text from 20261221000003d_automation_outbox.sql
create or replace function public.guard_outbox() returns trigger
language plpgsql set search_path = '' as $$
declare s record; dg public.slack_digests; ed_slug text; busy int;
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
     (('queued','sending'),('queued','cancelled'),('sending','sent'),('sending','queued'),('sending','failed'))) then
    raise exception 'invalid outbox transition % -> %', old.status, new.status;
  end if;
  if old.status in ('sent','failed','cancelled') and (new.slack_ts is distinct from old.slack_ts or new.attempts is distinct from old.attempts) then
    raise exception 'a finished outbox row cannot change';
  end if;
  return new;
end $$;

-- edition_blockers: exact text from 20261216000003a_digest_ingestion_additive.sql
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
  select count(*) into n from public.missing_content_requests where edition_id = p_edition and request_status in ('pending','sent','responded');
  if n > 0 then r := array_append(r, n || ' missing-content request(s) are still open.'); end if;
  return r;
end $$;

-- guard_edition_status: exact text from 20261216000003b_content_invalidation_and_rollback.sql
create or replace function public.guard_edition_status() returns trigger
language plpgsql set search_path = '' as $$
declare b text[];
begin
  if auth.uid() is not null and new.approved_by is distinct from old.approved_by
     and new.approved_by is distinct from public.current_admin_id() and new.approved_by is not null then
    raise exception 'approved_by must be the signed-in admin';
  end if;
  if new.status is distinct from old.status then
    if old.status = 'published' and new.status not in ('published','archived') then
      raise exception 'a published edition can only be archived';
    end if;
    if new.status = 'approved' then
      if new.approved_by is null and new.approved_via_slack_user is null then raise exception 'approval must record who approved'; end if;
      b := public.edition_blockers(new.id);
      if cardinality(b) > 0 then raise exception 'cannot approve: %', b[1]; end if;
      if not public.has_valid_edition_approval(new.id) then raise exception 'cannot approve: no valid, current approval decision is recorded'; end if;
      new.approved_at := coalesce(new.approved_at, now());
    end if;
    if new.status = 'published' then
      if old.status <> 'approved' then
        raise exception 'edition must be approved before it can be published (current status: %)', old.status;
      end if;
      if not public.has_valid_edition_approval(new.id) then
        raise exception 'the approval is missing, expired or no longer matches the current content';
      end if;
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

drop table if exists public.outbox_reconciliations;
drop table if exists public.consent_attestations;
drop table if exists public.protected_editions;
drop function if exists public.attest_consent(uuid, text, text, text), public.revoke_attestation(uuid, text), public.publish_edition(uuid, text),
  public.reconcile_outbox(uuid, boolean, text, text), public.reconcile_outbox_service(uuid, boolean, text, text), public.reconcile_outbox_core(uuid, boolean, text, text, uuid),
  public.guard_protected_editions(), public.guard_locked_edition(), public.guard_attestation(), public.guard_approval_flag(), public.guard_publish_events(), public.guard_reconciliation();
alter table public.automation_settings drop column if exists approvals_enabled, drop column if exists publishing_enabled;
commit;
