-- ════════════════════════════════════════════════════════════════════════════════════════
-- PROPOSED migration 3b — SECURITY-RELEVANT: approval gate, content invalidation, read-only published editions, rollback.
--
-- STATUS: NOT APPLIED to any real database. Tested in PGlite after migrations 1, 2 and 3a (npm run test:db).
-- REPLACES the existing guard_edition_status() function (the publish gate) and adds triggers on newsletter_editions,
-- newsletter_sections and newsletter_stories. Applying it changes security behaviour, so it needs your explicit sign-off.
-- Requires 3a first.
-- ════════════════════════════════════════════════════════════════════════════════════════
begin;   -- all-or-nothing: any error rolls the whole migration back

-- A. Bump the content version, withdraw approval, and record why. ------------------------------
create or replace function public.bump_edition(p_edition uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.newsletter_editions
     set content_version = content_version + 1,
         content_changed_at = now(),
         status = case when status = 'approved' then 'awaiting_admin_approval' else status end,
         approved_by = case when status = 'approved' then null else approved_by end,
         approved_at = case when status = 'approved' then null else approved_at end,
         approved_via_slack_user = case when status = 'approved' then null else approved_via_slack_user end
   where id = p_edition and status <> 'published';
  insert into public.approval_invalidations (approval_id, reason)
    select a.id, 'content_changed' from public.story_approvals a
    where a.edition_id = p_edition and a.story_id is null and a.action = 'approved'
    on conflict do nothing;
end $$;

-- bump_edition is SECURITY DEFINER and callable as an RPC unless revoked: only triggers (running as the owner) and the service role may use it.
revoke all on function public.bump_edition(uuid) from public, anon, authenticated;
grant execute on function public.bump_edition(uuid) to service_role;

-- B. Stories: published editions are read-only; content edits withdraw the story's own approval. ----------
create or replace function public.story_lock_and_withdraw() returns trigger
language plpgsql security definer set search_path = '' as $$
declare est text; eslug text; eid uuid := coalesce(new.edition_id, old.edition_id);
begin
  select status, slug into est, eslug from public.newsletter_editions where id = eid;
  -- The December 2026 seed is protected in the database too (its live status is 'draft', so the published lock alone would not cover it).
  if eslug = 'december-2026' and auth.uid() is not null then raise exception 'the protected seed edition cannot be changed from the dashboard'; end if;
  if tg_op = 'UPDATE' then
    if (new.headline, new.short_description, new.full_content, new.image_path, new.image_alt, new.external_url,
        new.payload, new.section_id, new.event_date_label, new.is_featured, new.display_order, new.deleted_at)
       is not distinct from
       (old.headline, old.short_description, old.full_content, old.image_path, old.image_alt, old.external_url,
        old.payload, old.section_id, old.event_date_label, old.is_featured, old.display_order, old.deleted_at) then
      return new;                                          -- status-only change (approve / reject / publish): not a content change
    end if;
    if est = 'published' then raise exception 'published editions are read-only'; end if;
    if old.editorial_status = 'approved' then new.editorial_status := 'awaiting_review'; end if;
    return new;
  end if;
  if est = 'published' then raise exception 'published editions are read-only'; end if;
  return coalesce(new, old);
end $$;
create trigger stories_lock before insert or update or delete on public.newsletter_stories
  for each row execute function public.story_lock_and_withdraw();

create or replace function public.story_bump() returns trigger
language plpgsql security definer set search_path = '' as $$
begin perform public.bump_edition(coalesce(new.edition_id, old.edition_id)); return coalesce(new, old); end $$;
create trigger stories_bump_ins after insert on public.newsletter_stories for each row execute function public.story_bump();
create trigger stories_bump_del after delete on public.newsletter_stories for each row execute function public.story_bump();
create trigger stories_bump_upd after update on public.newsletter_stories
  for each row when ((new.headline, new.short_description, new.full_content, new.image_path, new.image_alt, new.external_url,
                      new.payload, new.section_id, new.event_date_label, new.is_featured, new.display_order, new.deleted_at)
                     is distinct from
                     (old.headline, old.short_description, old.full_content, old.image_path, old.image_alt, old.external_url,
                      old.payload, old.section_id, old.event_date_label, old.is_featured, old.display_order, old.deleted_at))
  execute function public.story_bump();

-- C. Sections and edition front matter. -------------------------------------------------------
create or replace function public.section_bump() returns trigger
language plpgsql security definer set search_path = '' as $$
declare est text; eslug text;
begin
  select status, slug into est, eslug from public.newsletter_editions where id = new.edition_id;
  if eslug = 'december-2026' and auth.uid() is not null then raise exception 'the protected seed edition cannot be changed from the dashboard'; end if;
  if est = 'published' then raise exception 'published editions are read-only'; end if;
  perform public.bump_edition(new.edition_id);
  return new;
end $$;
create trigger sections_bump after update on public.newsletter_sections
  for each row when (old.settings is distinct from new.settings) execute function public.section_bump();

create or replace function public.edition_content_edit() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.slug = 'december-2026' and auth.uid() is not null then raise exception 'the protected seed edition cannot be changed from the dashboard'; end if;
  if old.status = 'published' then raise exception 'published editions are read-only'; end if;
  new.content_version := old.content_version + 1;
  new.content_changed_at := now();
  if old.status = 'approved' then new.status := 'awaiting_admin_approval'; end if;
  insert into public.approval_invalidations (approval_id, reason)
    select a.id, 'content_changed' from public.story_approvals a
    where a.edition_id = old.id and a.story_id is null and a.action = 'approved' on conflict do nothing;
  return new;
end $$;
create trigger editions_content_edit before update on public.newsletter_editions       -- fires before editions_guard (alphabetical)
  for each row when ((new.title, new.tagline, new.intro, new.cover_image, new.cover_alt)
                     is distinct from (old.title, old.tagline, old.intro, old.cover_image, old.cover_alt))
  execute function public.edition_content_edit();

-- D. The publish gate: approval must exist, be current, unexpired, and have no blockers. ---------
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

-- E. Rollback = withdraw ONE published edition. The site shows every published edition, so withdrawing the latest leaves the previous
--    published edition as the current one. The protected seed edition can never be withdrawn here. Logged in publish_events.
create or replace function public.rollback_published_edition(p_edition uuid, p_note text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare adm uuid := public.current_admin_id(); e public.newsletter_editions;
begin
  if not public.is_full_admin() then raise exception 'only an admin can roll back'; end if;
  select * into e from public.newsletter_editions where id = p_edition for update;
  if not found then raise exception 'edition not found'; end if;
  if e.slug = 'december-2026' then raise exception 'the protected seed edition cannot be rolled back'; end if;
  if e.status <> 'published' then raise exception 'only a published edition can be rolled back (status: %)', e.status; end if;
  insert into public.publish_events (edition_id, action, admin_id, previous_edition_id, content_version, note)
    values (e.id, 'rollback', adm, (select id from public.newsletter_editions where status = 'published' and id <> e.id order by published_at desc limit 1), e.content_version, p_note);
  update public.newsletter_editions set status = 'archived' where id = e.id;
end $$;
revoke all on function public.rollback_published_edition(uuid, text) from public, anon;
grant execute on function public.rollback_published_edition(uuid, text) to authenticated;   -- is_full_admin() is checked inside
commit;
