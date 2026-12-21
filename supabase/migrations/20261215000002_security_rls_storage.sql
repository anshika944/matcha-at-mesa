-- Matcha at Mesa — security: admin helpers, publish gate, RLS, column grants, storage.

-- ───────────────────────── helpers ─────────────────────────
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.admin_users where auth_user_id = auth.uid());
$$;
create or replace function public.is_full_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.admin_users where auth_user_id = auth.uid() and role = 'admin');
$$;
create or replace function public.current_admin_id() returns uuid
language sql stable security definer set search_path = '' as $$
  select id from public.admin_users where auth_user_id = auth.uid();
$$;
revoke all on function public.is_admin(), public.is_full_admin(), public.current_admin_id() from public, anon;
grant execute on function public.is_admin(), public.is_full_admin(), public.current_admin_id() to authenticated, service_role;

-- ───────────────────────── publish gate (enforced in the database, not just the UI) ─────────────────────────
-- auth.uid() is NULL for the service role / migrations; a signed-in user always has one.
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
create trigger editions_guard before update on public.newsletter_editions
  for each row execute function public.guard_edition_status();

-- When an edition goes live, its approved stories become published.
create or replace function public.publish_edition_stories() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'published' and old.status is distinct from 'published' then
    update public.newsletter_stories set editorial_status = 'published'
      where edition_id = new.id and editorial_status = 'approved' and deleted_at is null;
  end if;
  return new;
end $$;
create trigger editions_publish_stories after update on public.newsletter_editions
  for each row execute function public.publish_edition_stories();

-- Story guard: only full admins approve/reject/publish; admin edits of AI drafts are tracked.
create or replace function public.guard_story() returns trigger
language plpgsql set search_path = '' as $$
begin
  if auth.uid() is not null then
    if new.editorial_status in ('approved','rejected','published')
       and (tg_op = 'INSERT' or new.editorial_status is distinct from old.editorial_status)
       and not public.is_full_admin() then
      raise exception 'only an admin can approve, reject or publish a story';
    end if;
    if tg_op = 'UPDATE' then
      new.last_edited_by := public.current_admin_id();
      if old.content_origin = 'ai_generated'
         and (new.headline, new.short_description, new.full_content, new.payload)
             is distinct from (old.headline, old.short_description, old.full_content, old.payload) then
        new.content_origin := 'admin_edited';       -- ai_original stays untouched for diffing
      end if;
    end if;
  end if;
  return new;
end $$;
create trigger stories_guard before insert or update on public.newsletter_stories
  for each row execute function public.guard_story();

-- ───────────────────────── RLS on every table ─────────────────────────
alter table public.admin_users              enable row level security;
alter table public.automation_logs          enable row level security;
alter table public.automation_settings      enable row level security;
alter table public.newsletter_editions      enable row level security;
alter table public.newsletter_sections      enable row level security;
alter table public.newsletter_stories       enable row level security;
alter table public.media_assets             enable row level security;
alter table public.slack_channels           enable row level security;
alter table public.slack_messages           enable row level security;
alter table public.missing_content_requests enable row level security;
alter table public.content_sources          enable row level security;
alter table public.story_approvals          enable row level security;

-- Start from zero privileges, then grant exactly what is needed.
revoke all on all tables in schema public from anon, authenticated;
grant all on all tables in schema public to service_role;
-- Tables created by LATER migrations must not silently inherit open grants either (each must opt in).
alter default privileges in schema public revoke all on tables from anon, authenticated;

-- PUBLIC (anon + signed-in non-admins): published content only, and only safe COLUMNS.
grant select (id, title, slug, month, year, status, tagline, intro, cover_image, cover_alt, thumbnail_path, pdf_path, published_at)
  on public.newsletter_editions to anon, authenticated;
grant select (id, edition_id, section_key, section_name, description, display_order, settings)
  on public.newsletter_sections to anon, authenticated;
grant select (id, edition_id, section_id, story_type, headline, short_description, full_content, image_path, image_alt,
              external_url, author, event_date, event_date_label, display_order, is_featured, payload, editorial_status, deleted_at)
  on public.newsletter_stories to anon, authenticated;
-- (source_reference, ai_original, editorial_notes, missing_info, content_origin, dedupe_key … are NOT granted to anon.)

create policy editions_public_read on public.newsletter_editions
  for select to anon, authenticated using (status = 'published');
create policy sections_public_read on public.newsletter_sections
  for select to anon, authenticated using (
    exists (select 1 from public.newsletter_editions e where e.id = edition_id and e.status = 'published'));
create policy stories_public_read on public.newsletter_stories
  for select to anon, authenticated using (
    deleted_at is null and editorial_status in ('approved','published')
    and exists (select 1 from public.newsletter_editions e where e.id = edition_id and e.status = 'published'));

-- ADMINS (admin + editor) — full table privileges, narrowed by the policies below.
grant select, insert, update, delete on
  public.newsletter_editions, public.newsletter_sections, public.newsletter_stories, public.media_assets,
  public.slack_channels, public.slack_messages, public.missing_content_requests, public.content_sources
  to authenticated;
grant select on public.admin_users, public.automation_logs, public.automation_settings to authenticated;
grant update on public.automation_settings to authenticated;
grant select, insert on public.story_approvals to authenticated;     -- append-only: no update/delete granted

create policy editions_admin_select on public.newsletter_editions for select to authenticated using (public.is_admin());
create policy editions_admin_insert on public.newsletter_editions for insert to authenticated with check (public.is_admin() and status = 'draft');
create policy editions_admin_update on public.newsletter_editions for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy editions_admin_delete on public.newsletter_editions for delete to authenticated using (public.is_full_admin() and status <> 'published');

create policy sections_admin_select on public.newsletter_sections for select to authenticated using (public.is_admin());
create policy sections_admin_insert on public.newsletter_sections for insert to authenticated with check (public.is_admin());
create policy sections_admin_update on public.newsletter_sections for update to authenticated using (public.is_admin()) with check (public.is_admin());

create policy stories_admin_select on public.newsletter_stories for select to authenticated using (public.is_admin());
create policy stories_admin_insert on public.newsletter_stories for insert to authenticated with check (public.is_admin());
create policy stories_admin_update on public.newsletter_stories for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy stories_admin_delete on public.newsletter_stories for delete to authenticated using (public.is_full_admin());

create policy media_admin_select on public.media_assets for select to authenticated using (public.is_admin());
create policy media_admin_insert on public.media_assets for insert to authenticated with check (public.is_admin());
create policy media_admin_update on public.media_assets for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy media_admin_delete on public.media_assets for delete to authenticated using (public.is_full_admin());

create policy slack_channels_admin on public.slack_channels for all to authenticated using (public.is_admin()) with check (public.is_full_admin());
create policy slack_messages_admin_select on public.slack_messages for select to authenticated using (public.is_admin());
create policy slack_messages_admin_update on public.slack_messages for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy mcr_admin on public.missing_content_requests for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy sources_admin on public.content_sources for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy approvals_admin_select on public.story_approvals for select to authenticated using (public.is_admin());
create policy approvals_admin_insert on public.story_approvals for insert to authenticated
  with check (public.is_full_admin() and admin_id = public.current_admin_id());

create policy admin_users_select on public.admin_users for select to authenticated
  using (auth_user_id = auth.uid() or public.is_full_admin());                 -- no insert/update/delete policy: server-side only
create policy automation_logs_select on public.automation_logs for select to authenticated using (public.is_admin());  -- writes: service role only
create policy settings_select on public.automation_settings for select to authenticated using (public.is_admin());
create policy settings_update on public.automation_settings for update to authenticated using (public.is_full_admin()) with check (public.is_full_admin());

-- slack_messages / automation_logs inserts happen only through the service role (secret key, server-side).

-- ───────────────────────── Storage ─────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('newsletter-media','newsletter-media', true,  8388608, array['image/jpeg','image/png','image/webp','image/avif']),
  ('slack-imports',   'slack-imports',    false, 8388608, array['image/jpeg','image/png','image/webp','image/avif','application/pdf'])
on conflict (id) do nothing;

-- newsletter-media is public-read via CDN URL (random UUID paths). Only admins can list/write.
create policy media_bucket_admin_select on storage.objects for select to authenticated
  using (bucket_id = 'newsletter-media' and public.is_admin());
create policy media_bucket_admin_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'newsletter-media' and public.is_admin());
create policy media_bucket_admin_update on storage.objects for update to authenticated
  using (bucket_id = 'newsletter-media' and public.is_admin()) with check (bucket_id = 'newsletter-media' and public.is_admin());
create policy media_bucket_admin_delete on storage.objects for delete to authenticated
  using (bucket_id = 'newsletter-media' and public.is_full_admin());
-- slack-imports: deliberately NO policies → only the service role can touch it. Private Slack files never become public URLs.
