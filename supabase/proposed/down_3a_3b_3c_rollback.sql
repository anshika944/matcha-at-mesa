-- ROLLBACK for migrations 3c, 3b, 3a (run the sections you need, newest first). Tested in PGlite only (src/lib/db-testing/__tests__/rollback.test.mjs); NOT
-- tested on real Supabase. Read before running. Section 3a LOSES any digest data
-- ingested after 3a; take a backup first if real digests exist.
--
-- ORDER (M10): newest first.  3g -> 3f -> 3e -> 3d -> this script.  This script refuses to run while any later migration is still applied,
-- so it cannot fail half way on a dependent table.  Rows with request_status = 'resolved' (written by 3e) no longer block it: after
--     set app.confirm_backup = 'yes';
-- they are copied to public.rollback_resolved_requests_backup and returned to 'responded'.

begin;
do $$ begin
  if to_regclass('public.slack_outbox') is not null or to_regclass('public.request_responses') is not null
     or to_regclass('public.consent_attestations') is not null or to_regclass('public.attestation_events') is not null then
    raise exception 'a later migration (3d, 3e, 3f or 3g) is still applied: roll those back first, newest first (3g, 3f, 3e, 3d), then run this script';
  end if;
end $$;
commit;

-- ── Undo 3c: restore the two (always-NULL) columns ─────────────────────────────────────────
begin;
alter table public.automation_settings add column if not exists request_channel_id text, add column if not exists approval_channel_id text;
commit;

-- ── Undo 3b: remove triggers and functions; restore the pre-3b publish gate ────────────────
begin;
drop trigger if exists stories_lock on public.newsletter_stories;
drop trigger if exists stories_bump_ins on public.newsletter_stories;
drop trigger if exists stories_bump_del on public.newsletter_stories;
drop trigger if exists stories_bump_upd on public.newsletter_stories;
drop trigger if exists sections_bump on public.newsletter_sections;
drop trigger if exists editions_content_edit on public.newsletter_editions;
drop function if exists public.story_lock_and_withdraw(), public.story_bump(), public.section_bump(), public.edition_content_edit(),
  public.bump_edition(uuid), public.rollback_published_edition(uuid, text);
-- Restore the pre-3b publish gate (verbatim from migration 2):
create or replace function public.guard_edition_status() returns trigger
language plpgsql set search_path = '' as $$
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
      if new.approved_by is null then raise exception 'approval must record approved_by'; end if;
      new.approved_at := coalesce(new.approved_at, now());
    end if;
    if new.status = 'published' then
      if old.status <> 'approved' then
        raise exception 'edition must be approved before it can be published (current status: %)', old.status;
      end if;
      new.published_at := coalesce(new.published_at, now());
    end if;
    if new.status in ('approved','published') and auth.uid() is not null and not public.is_full_admin() then
      raise exception 'only an admin can approve or publish an edition';
    end if;
    -- sending an approved edition back for work withdraws the approval
    if old.status = 'approved' and new.status not in ('approved','published','archived') then
      new.approved_by := null; new.approved_at := null;
    end if;
  end if;
  return new;
end $$;
commit;

-- ── Undo 3a ────────────────────────────────────────────────────────────────────────────────
-- Precondition: no Slack-only approval rows (admin_id null) and no approved/published edition lacking approved_by.
begin;
do $$ begin
  if exists (select 1 from public.story_approvals where admin_id is null) then raise exception 'slack-only approvals exist; cannot restore NOT NULL'; end if;
  if exists (select 1 from public.missing_content_requests where request_status = 'resolved')
     and coalesce(current_setting('app.confirm_backup', true), '') <> 'yes' then
    raise exception 'resolved missing-content requests exist: take a backup, then  set app.confirm_backup = ''yes'';  and re-run (they are kept in rollback_resolved_requests_backup and returned to responded)';
  end if;
  if exists (select 1 from public.newsletter_editions where status in ('approved','published') and approved_by is null) then raise exception 'editions approved via Slack exist; cannot restore the old CHECK'; end if;
end $$;
do $$ begin
  if exists (select 1 from public.missing_content_requests where request_status = 'resolved') then
    create table if not exists public.rollback_resolved_requests_backup as
      select id, edition_id, request_status, resolved_by, resolved_at, resolution_note, now() as backed_up_at
      from public.missing_content_requests where false;
    insert into public.rollback_resolved_requests_backup (id, edition_id, request_status, resolved_by, resolved_at, resolution_note)
      select id, edition_id, request_status, resolved_by, resolved_at, resolution_note from public.missing_content_requests where request_status = 'resolved';
    alter table public.rollback_resolved_requests_backup enable row level security;
    update public.missing_content_requests set request_status = 'responded' where request_status = 'resolved';
  end if;
end $$;
alter table public.content_sources drop column if exists digest_source_id, drop column if exists verified_by, drop column if exists verified_at, drop column if exists verification_note;
drop trigger if exists approvals_guard on public.story_approvals;
drop function if exists public.guard_approval_insert(), public.ingest_digest(jsonb), public.create_drafts(jsonb),
  public.apply_slack_decision(text,text,text,text,text,text,timestamptz,timestamptz), public.edition_blockers(uuid), public.has_valid_edition_approval(uuid);
drop table if exists public.publish_events, public.approval_invalidations, public.digest_item_sources, public.digest_items, public.slack_digests;
drop index if exists public.stories_unique_dedupe, public.approvals_slack_message_unique;
alter table public.story_approvals drop constraint if exists approvals_identity_check;
alter table public.story_approvals alter column admin_id set not null;
alter table public.story_approvals drop column if exists content_hash, drop column if exists content_version, drop column if exists slack_user_id,
  drop column if exists slack_channel_id, drop column if exists slack_thread_ts, drop column if exists digest_id, drop column if exists expires_at;
alter table public.newsletter_editions drop constraint if exists editions_approval_identity_check;
alter table public.newsletter_editions add constraint editions_approved_requires_admin check (status not in ('approved','published') or (approved_by is not null and approved_at is not null));
alter table public.newsletter_editions drop column if exists content_version, drop column if exists content_changed_at, drop column if exists approved_via_slack_user;
alter table public.missing_content_requests drop column if exists fields_needed, drop column if exists draft_message, drop column if exists digest_id,
  drop column if exists resolved_by, drop column if exists resolved_at, drop column if exists resolution_note;
alter table public.missing_content_requests drop constraint if exists missing_content_requests_request_status_check;
alter table public.missing_content_requests add constraint missing_content_requests_request_status_check
  check (request_status in ('pending','sent','responded','confirmed_no_updates','expired','cancelled'));
alter table public.slack_channels drop column if exists access_method;
update public.automation_settings set admin_slack_ids = '{}' where id = 1;   -- it was '{}' before 3a (verified 2026-12-16)
alter table public.automation_settings drop column if exists newsletter_channel_id, drop column if exists approval_expiry_hours;
commit;
