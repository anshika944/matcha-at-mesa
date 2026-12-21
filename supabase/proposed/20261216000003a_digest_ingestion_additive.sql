-- ════════════════════════════════════════════════════════════════════════════════════════
-- PROPOSED migration 3a — digest ingestion, provenance, idempotent drafts, Slack-thread decisions.
--
-- STATUS: NOT APPLIED to any real database. Tested against an in-process Postgres (PGlite) that runs the real
-- migrations 1 and 2 first (src/lib/db-testing, npm run test:db). It lives in supabase/proposed/ so
-- `supabase db push` can never pick it up by accident.
--
-- Contains: NEW tables, NEW columns, NEW functions/triggers, and TWO small DATA changes that you must approve:
--   (D1) slack_channels: mark #general_mesa_squad as access_method = 'connector_digest' (the bot must never read it).
--   (D2) automation_settings: admin_slack_ids = Nidhi + Anshika, newsletter_channel_id = #newsletter-pg.
-- It replaces ONE existing CHECK constraint with a superset and relaxes ONE NOT NULL (story_approvals.admin_id,
-- only for Slack decisions that carry a verified Slack user id). Nothing is dropped here (see 3c).
-- ════════════════════════════════════════════════════════════════════════════════════════
begin;   -- all-or-nothing: any error rolls the whole migration back

-- 1. Channels and settings --------------------------------------------------------------
alter table public.slack_channels
  add column if not exists access_method text not null default 'bot_api' check (access_method in ('bot_api','connector_digest'));
comment on column public.slack_channels.access_method is
  'bot_api = read by the Matcha bot; connector_digest = read ONLY by the Claude routine through its connector (the bot must never access it).';
update public.slack_channels set access_method = 'connector_digest' where slack_channel_id = 'C04RK5MMX18';          -- (D1)

alter table public.automation_settings
  add column if not exists newsletter_channel_id text,
  add column if not exists approval_expiry_hours int not null default 168 check (approval_expiry_hours between 1 and 720);
update public.automation_settings
   set newsletter_channel_id = 'C0CN3CL9Y1Z', admin_slack_ids = array['U0B2DH0MZ2A','U0C3CJ4NT52'] where id = 1;     -- (D2)

-- 2. Digest provenance -------------------------------------------------------------------
create table if not exists public.slack_digests (
  id               uuid primary key default gen_random_uuid(),
  digest_id        text not null unique check (digest_id ~ '^MBD-[0-9]{4}-[0-9]{2}-[0-9]{8}$'),   -- a FIXTURE-/TEST- prefix cannot match
  edition_key      text not null check (edition_key ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  edition_id       uuid references public.newsletter_editions(id) on delete set null,
  channel_id       text not null,
  root_ts          text not null check (root_ts ~ '^[0-9]{10}\.[0-9]{6}$'),
  poster_user_id   text not null,
  poster_app_id    text,
  header           jsonb not null,
  ingest_status    text not null default 'ingested' check (ingest_status in ('ingested','drafted','failed')),
  items_accepted   int  not null default 0,
  items_quarantined int not null default 0,
  parser_warnings  jsonb not null default '[]'::jsonb,
  is_test          boolean not null default false check (is_test = false),
  ingested_at      timestamptz not null default now(),
  unique (channel_id, root_ts)
);

create table if not exists public.digest_items (
  id                uuid primary key default gen_random_uuid(),
  digest_row_id     uuid not null references public.slack_digests(id) on delete cascade,
  ref               text not null check (ref ~ '^[0-9]{4}-[0-9]{2}-[0-9]{3}$'),
  section_key       text not null check (section_key in ('news','inside','students','mentors')),
  summary_ai        text not null,
  flags             text[] not null default '{}',
  related_refs      text[] not null default '{}',
  reply_ts          text[] not null default '{}',
  parsed            jsonb not null,
  processing_status text not null default 'received'
                    check (processing_status in ('received','drafted','needs_info','excluded_privacy','excluded_irrelevant','duplicate','error')),
  processing_note   text,                                   -- short reason codes only; never source text
  story_id          uuid references public.newsletter_stories(id) on delete set null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (digest_row_id, ref)
);
create index if not exists digest_items_status_idx on public.digest_items (processing_status);

create table if not exists public.digest_item_sources (
  id                 uuid primary key default gen_random_uuid(),
  item_id            uuid not null references public.digest_items(id) on delete cascade,
  source_key         text not null unique,                  -- the same Slack message / press URL can be stored once, ever
  source_kind        text not null check (source_kind in ('slack','web_press')),
  slack_channel_id   text,                                   -- metadata ONLY
  message_ts         text,
  thread_ts          text,
  author_user_id     text,
  author_display_name text,
  permalink          text,
  permalink_reported text,
  permalink_corrected boolean,
  slack_existence_verified boolean not null default false check (slack_existence_verified = false),
  posted_at          timestamptz,
  text_verbatim      text,
  files              jsonb not null default '[]'::jsonb,
  url                text check (url is null or url ~ '^https://'),
  publisher          text,
  published_date     date,
  published_date_reported text,
  created_at         timestamptz not null default now()
);
create index if not exists digest_item_sources_item_idx on public.digest_item_sources (item_id);

-- 3. Stories / sources / requests ----------------------------------------------------------
create unique index if not exists stories_unique_dedupe on public.newsletter_stories (edition_id, dedupe_key) where dedupe_key is not null;   -- idempotent drafts

alter table public.content_sources
  add column if not exists digest_source_id uuid references public.digest_item_sources(id) on delete set null,
  add column if not exists verified_by uuid references public.admin_users(id) on delete set null,
  add column if not exists verified_at timestamptz,
  add column if not exists verification_note text;

alter table public.missing_content_requests
  add column if not exists fields_needed jsonb not null default '[]'::jsonb,
  add column if not exists draft_message text,                -- text prepared for a FUTURE Slack post; nothing is sent from here
  add column if not exists digest_id text,                    -- the #newsletter-pg digest thread this request belongs to
  add column if not exists resolved_by uuid references public.admin_users(id) on delete set null,
  add column if not exists resolved_at timestamptz,
  add column if not exists resolution_note text;
alter table public.missing_content_requests drop constraint if exists missing_content_requests_request_status_check;
alter table public.missing_content_requests add constraint missing_content_requests_request_status_check
  check (request_status in ('pending','sent','responded','resolved','confirmed_no_updates','expired','cancelled'));

-- 4. Editions: content version (bumped by 3b) and Slack approval identity --------------------
alter table public.newsletter_editions
  add column if not exists content_version int not null default 1,
  add column if not exists content_changed_at timestamptz not null default now(),
  add column if not exists approved_via_slack_user text;

-- The live CHECK requires approved_by for approved/published editions. A decision made in the Slack thread identifies the approver by
-- Slack ID (an admin account may not exist yet), so the check is replaced by one that accepts either identity. Someone must still be named.
do $$ declare c record; begin
  for c in select conname from pg_constraint where conrelid = 'public.newsletter_editions'::regclass and contype = 'c'
           and pg_get_constraintdef(oid) like '%approved_by IS NOT NULL%' loop
    execute format('alter table public.newsletter_editions drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.newsletter_editions add constraint editions_approval_identity_check
  check (status not in ('approved','published') or ((approved_by is not null or approved_via_slack_user is not null) and approved_at is not null));

-- 5. Approvals: bound to content, expiry, Slack identity and thread; append-only history ------------
alter table public.story_approvals
  add column if not exists content_hash text,
  add column if not exists content_version int,
  add column if not exists slack_user_id text,
  add column if not exists slack_channel_id text,
  add column if not exists slack_thread_ts text,             -- the digest ROOT ts of the #newsletter-pg thread
  add column if not exists digest_id text,
  add column if not exists expires_at timestamptz;
alter table public.story_approvals alter column admin_id drop not null;
alter table public.story_approvals drop constraint if exists approvals_identity_check;
alter table public.story_approvals add constraint approvals_identity_check
  check (admin_id is not null or (channel = 'slack' and slack_user_id is not null));
create unique index if not exists approvals_slack_message_unique on public.story_approvals (slack_channel_id, slack_message_ts) where slack_message_ts is not null;

create table if not exists public.approval_invalidations (
  id          uuid primary key default gen_random_uuid(),
  approval_id uuid not null references public.story_approvals(id) on delete cascade,
  reason      text not null check (reason in ('content_changed','expired','withdrawn','superseded')),
  created_at  timestamptz not null default now(),
  unique (approval_id, reason)
);

create table if not exists public.publish_events (
  id                  uuid primary key default gen_random_uuid(),
  edition_id          uuid not null references public.newsletter_editions(id) on delete restrict,
  action              text not null check (action in ('publish','rollback','archive')),
  admin_id            uuid not null references public.admin_users(id) on delete restrict,
  previous_edition_id uuid references public.newsletter_editions(id) on delete set null,
  content_version     int,
  note                text,
  created_at          timestamptz not null default now()
);

-- 6. Helper functions -------------------------------------------------------------------------
-- Why an edition cannot be approved yet. Mirrors the dashboard's "final review blockers".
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

-- A decision counts only while: same content version, not invalidated, not expired.
create or replace function public.has_valid_edition_approval(p_edition uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.story_approvals a join public.newsletter_editions e on e.id = a.edition_id
    where a.edition_id = p_edition and a.story_id is null and a.action = 'approved'
      and a.content_version = e.content_version and (a.expires_at is null or a.expires_at > now())
      and not exists (select 1 from public.approval_invalidations i where i.approval_id = a.id));
$$;

-- Approval rows are validated for EVERY path (dashboard, Slack, service role).
create or replace function public.guard_approval_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare s record; cv int; adm_slack text;
begin
  select admin_slack_ids, approval_expiry_hours, newsletter_channel_id into s from public.automation_settings where id = 1;
  if new.edition_id is not null and new.story_id is null then
    select content_version into cv from public.newsletter_editions where id = new.edition_id;
    new.content_version := coalesce(new.content_version, cv);
  end if;
  if new.channel = 'slack' then
    if new.slack_channel_id is distinct from s.newsletter_channel_id then raise exception 'slack decisions are accepted only from the newsletter channel'; end if;
    if new.slack_thread_ts is null or new.slack_message_ts is null then raise exception 'slack decisions need the digest thread and message timestamps'; end if;
    if new.slack_user_id is null or not (new.slack_user_id = any (s.admin_slack_ids)) then raise exception 'slack user is not an authorised approver'; end if;
  else
    select slack_user_id into adm_slack from public.admin_users where id = new.admin_id;
    if adm_slack is null or not (adm_slack = any (s.admin_slack_ids)) then raise exception 'this admin is not an authorised approver (no matching Slack ID)'; end if;
    new.slack_user_id := adm_slack;
  end if;
  if new.action <> 'approved' and coalesce(btrim(new.comments), '') = '' then raise exception 'a reason is required when rejecting or requesting changes'; end if;
  if new.action = 'approved' and new.expires_at is null then new.expires_at := now() + make_interval(hours => s.approval_expiry_hours); end if;
  return new;
end $$;
drop trigger if exists approvals_guard on public.story_approvals;
create trigger approvals_guard before insert on public.story_approvals for each row execute function public.guard_approval_insert();

-- 7. Idempotent digest ingestion (service role only). One transaction; safe to retry. -------------
create or replace function public.ingest_digest(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare d jsonb := p->'digest'; drow uuid; it jsonb; srow jsonb; itemid uuid; ids jsonb := '{}'::jsonb;
begin
  if (d->>'is_test')::boolean is distinct from false then raise exception 'test digests are never stored'; end if;
  if exists (select 1 from public.slack_digests where digest_id = d->>'digest_id') then
    return jsonb_build_object('status', 'duplicate_digest');
  end if;
  begin
    insert into public.slack_digests (digest_id, edition_key, channel_id, root_ts, poster_user_id, poster_app_id, header, items_accepted, items_quarantined, parser_warnings)
    values (d->>'digest_id', d->>'edition_key', d->>'channel_id', d->>'root_ts', d->>'poster_user_id', d->>'poster_app_id', d->'header',
            (d->>'items_accepted')::int, (d->>'items_quarantined')::int, coalesce(d->'parser_warnings', '[]'::jsonb))
    returning id into drow;
    for it in select * from jsonb_array_elements(p->'items') loop
      insert into public.digest_items (digest_row_id, ref, section_key, summary_ai, flags, related_refs, reply_ts, parsed)
      values (drow, it->>'ref', it->>'section_key', it->>'summary_ai',
              coalesce(array(select jsonb_array_elements_text(it->'flags')), '{}'), coalesce(array(select jsonb_array_elements_text(it->'related_refs')), '{}'),
              coalesce(array(select jsonb_array_elements_text(it->'reply_ts')), '{}'), it->'parsed')
      returning id into itemid;
      ids := ids || jsonb_build_object(it->>'ref', itemid);
    end loop;
    for srow in select * from jsonb_array_elements(p->'sources') loop
      insert into public.digest_item_sources (item_id, source_key, source_kind, slack_channel_id, message_ts, thread_ts, author_user_id, author_display_name,
        permalink, permalink_reported, permalink_corrected, posted_at, text_verbatim, files, url, publisher, published_date, published_date_reported)
      values ((ids->>(srow->>'item_ref'))::uuid, srow->>'source_key', srow->>'source_kind', srow->>'slack_channel_id', srow->>'message_ts', srow->>'thread_ts',
        srow->>'author_user_id', srow->>'author_display_name', srow->>'permalink', srow->>'permalink_reported', (srow->>'permalink_corrected')::boolean,
        (srow->>'posted_at')::timestamptz, srow->>'text_verbatim', coalesce(srow->'files', '[]'::jsonb), srow->>'url', srow->>'publisher',
        nullif(srow->>'published_date', '')::date, srow->>'published_date_reported');
    end loop;
  exception when unique_violation then
    return jsonb_build_object('status', 'duplicate_source');     -- whole digest rolled back; nothing half-stored
  end;
  return jsonb_build_object('status', 'stored', 'digest_row_id', drow, 'items', ids);
end $$;

-- 8. Draft stories from processed items (service role only). Idempotent; never touches approved/published editions. -------
create or replace function public.create_drafts(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  dg public.slack_digests; ed public.newsletter_editions; yr int; mo int; v_slug text; d jsonb; srow jsonb; sec uuid; sid uuid; ord int; created int := 0; skipped int := 0; itm public.digest_items;
  months text[] := array['january','february','march','april','may','june','july','august','september','october','november','december'];
begin
  select * into dg from public.slack_digests where digest_id = p->>'digest_id';
  if not found then raise exception 'unknown digest'; end if;
  yr := split_part(dg.edition_key, '-', 1)::int; mo := split_part(dg.edition_key, '-', 2)::int;
  v_slug := months[mo] || '-' || yr;
  if v_slug = 'december-2026' then raise exception 'december-2026 is the protected seed edition; drafts are never created in it'; end if;
  select * into ed from public.newsletter_editions where slug = v_slug;
  if not found then
    insert into public.newsletter_editions (title, slug, month, year, status)
    values ('Matcha at Mesa — ' || initcap(months[mo]) || ' ' || yr, v_slug, mo, yr, 'draft') returning * into ed;
  elsif ed.status not in ('draft','collecting','awaiting_admin_input','content_ready','draft_generated','changes_requested') then
    raise exception 'edition % is % and cannot receive new drafts', v_slug, ed.status;
  end if;
  update public.slack_digests set edition_id = ed.id where id = dg.id;

  for d in select * from jsonb_array_elements(p->'drafts') loop
    select * into itm from public.digest_items where digest_row_id = dg.id and ref = d->>'ref';
    if not found then raise exception 'unknown item %', d->>'ref'; end if;
    if d->>'outcome' <> 'draft' then
      update public.digest_items set processing_status = d->>'outcome', processing_note = left(d->>'note', 200), updated_at = now() where id = itm.id;
      skipped := skipped + 1; continue;
    end if;
    if itm.story_id is not null then skipped := skipped + 1; continue; end if;       -- already drafted: retry-safe
    select id into sec from public.newsletter_sections where edition_id = ed.id and section_key = d->>'section_key';
    select coalesce(max(display_order), 0) + 1 into ord from public.newsletter_stories where edition_id = ed.id and section_id = sec;
    insert into public.newsletter_stories (edition_id, section_id, story_type, headline, short_description, full_content, external_url, source_type, source_reference,
        display_order, editorial_status, content_origin, ai_original, ai_confidence, missing_info, dedupe_key, payload)
    values (ed.id, sec, d->>'story_type', d->>'headline', d->>'short_description', d->>'full_content', nullif(d->>'external_url', ''), d->>'source_type',
        dg.digest_id || ':' || itm.ref, ord, 'draft', 'ai_generated', d->'ai_original', (d->>'ai_confidence')::numeric, coalesce(d->'missing_info', '[]'::jsonb),
        dg.digest_id || ':' || itm.ref, '{}'::jsonb)
    returning id into sid;
    insert into public.content_sources (story_id, source_platform, source_channel, source_message_id, source_url, source_author, original_content, digest_source_id)
      select sid, case s.source_kind when 'slack' then 'slack' else 'web_press' end, s.slack_channel_id, s.message_ts, coalesce(s.permalink, s.url), s.author_user_id, s.text_verbatim, s.id
      from public.digest_item_sources s where s.item_id = itm.id;
    update public.digest_items set story_id = sid, processing_status = case when jsonb_array_length(coalesce(d->'missing_info', '[]'::jsonb)) > 0 then 'needs_info' else 'drafted' end, updated_at = now() where id = itm.id;
    created := created + 1;
  end loop;
  update public.slack_digests set ingest_status = 'drafted' where id = dg.id;
  if ed.status = 'draft' then update public.newsletter_editions set status = 'draft_generated' where id = ed.id; end if;
  return jsonb_build_object('edition_id', ed.id, 'slug', v_slug, 'created', created, 'skipped', skipped);
end $$;

-- 9. Decisions made by replying in the #newsletter-pg digest thread (service role only). --------------
create or replace function public.apply_slack_decision(
  p_channel text, p_thread_ts text, p_message_ts text, p_user text, p_decision text, p_comment text, p_message_at timestamptz, p_now timestamptz default now()
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare s record; dg public.slack_digests; ed public.newsletter_editions; adm uuid; v boolean; aid uuid;
begin
  select admin_slack_ids, newsletter_channel_id, approval_expiry_hours into s from public.automation_settings where id = 1;
  if p_channel is distinct from s.newsletter_channel_id then return jsonb_build_object('result','ignored','reason','wrong_channel'); end if;
  if p_decision not in ('approved','rejected','changes_requested') then return jsonb_build_object('result','ignored','reason','not_a_decision'); end if;
  if p_user is null or not (p_user = any (s.admin_slack_ids)) then return jsonb_build_object('result','ignored','reason','unauthorised_user'); end if;
  if exists (select 1 from public.story_approvals where slack_channel_id = p_channel and slack_message_ts = p_message_ts) then
    return jsonb_build_object('result','ignored','reason','already_recorded');
  end if;
  select * into dg from public.slack_digests where channel_id = p_channel and root_ts = p_thread_ts;
  if not found then return jsonb_build_object('result','ignored','reason','not_a_digest_thread'); end if;
  if dg.edition_id is null then return jsonb_build_object('result','ignored','reason','no_edition_yet'); end if;
  select * into ed from public.newsletter_editions where id = dg.edition_id for update;
  if ed.slug = 'december-2026' then return jsonb_build_object('result','ignored','reason','protected_edition'); end if;
  select exists (
    select 1 from public.story_approvals a where a.edition_id = ed.id and a.story_id is null and a.content_version = ed.content_version
      and (a.expires_at is null or a.expires_at > p_now)
      and not exists (select 1 from public.approval_invalidations i where i.approval_id = a.id)) into v;
  if v then return jsonb_build_object('result','ignored','reason','already_decided'); end if;
  -- 'approved' is reviewable again only when its approval has lapsed (expired or content changed); otherwise it was caught above.
  if ed.status not in ('draft_generated','content_ready','awaiting_admin_approval','changes_requested','approved') then return jsonb_build_object('result','ignored','reason','edition_not_in_review:' || ed.status); end if;
  if p_message_at <= ed.content_changed_at then return jsonb_build_object('result','ignored','reason','predates_latest_content_change'); end if;
  if p_decision <> 'approved' and coalesce(btrim(p_comment), '') = '' then return jsonb_build_object('result','ignored','reason','reason_required'); end if;
  if p_decision = 'approved' and cardinality(public.edition_blockers(ed.id)) > 0 then
    return jsonb_build_object('result','ignored','reason','blocked','blockers', to_jsonb(public.edition_blockers(ed.id)));
  end if;
  select id into adm from public.admin_users where slack_user_id = p_user;
  insert into public.story_approvals (edition_id, admin_id, action, comments, channel, slack_message_ts, slack_user_id, slack_channel_id, slack_thread_ts, digest_id, content_version, expires_at)
  values (ed.id, adm, p_decision, nullif(btrim(p_comment), ''), 'slack', p_message_ts, p_user, p_channel, p_thread_ts, dg.digest_id, ed.content_version,
          case when p_decision = 'approved' then p_now + make_interval(hours => s.approval_expiry_hours) end)
  returning id into aid;
  if p_decision = 'approved' then
    update public.newsletter_editions set status = 'approved', approved_via_slack_user = p_user, approved_by = adm, approved_at = now() where id = ed.id;
  else
    update public.newsletter_editions set status = 'changes_requested' where id = ed.id;
  end if;
  return jsonb_build_object('result','applied','approval_id', aid, 'decision', p_decision);
end $$;

-- 10. RLS and grants ----------------------------------------------------------------------------
alter table public.slack_digests          enable row level security;
alter table public.digest_items           enable row level security;
alter table public.digest_item_sources    enable row level security;
alter table public.approval_invalidations enable row level security;
alter table public.publish_events         enable row level security;

create policy slack_digests_admin_select          on public.slack_digests          for select to authenticated using (public.is_admin());
create policy digest_items_admin_select           on public.digest_items           for select to authenticated using (public.is_admin());
create policy digest_item_sources_admin_select    on public.digest_item_sources    for select to authenticated using (public.is_admin());
create policy approval_invalidations_admin_select on public.approval_invalidations for select to authenticated using (public.is_admin());
create policy publish_events_admin_select         on public.publish_events         for select to authenticated using (public.is_admin());
create policy publish_events_admin_insert         on public.publish_events         for insert to authenticated with check (public.is_full_admin() and admin_id = public.current_admin_id());
create policy approval_invalidations_admin_insert on public.approval_invalidations for insert to authenticated with check (public.is_full_admin());

grant select on public.slack_digests, public.digest_items, public.digest_item_sources, public.approval_invalidations, public.publish_events to authenticated;
grant insert on public.approval_invalidations, public.publish_events to authenticated;
grant all on public.slack_digests, public.digest_items, public.digest_item_sources, public.approval_invalidations, public.publish_events to service_role;

revoke all on function public.ingest_digest(jsonb), public.create_drafts(jsonb),
  public.apply_slack_decision(text, text, text, text, text, text, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.ingest_digest(jsonb), public.create_drafts(jsonb),
  public.apply_slack_decision(text, text, text, text, text, text, timestamptz, timestamptz) to service_role;
revoke all on function public.edition_blockers(uuid), public.has_valid_edition_approval(uuid) from public, anon;   -- Postgres grants EXECUTE to PUBLIC by default
grant execute on function public.edition_blockers(uuid), public.has_valid_edition_approval(uuid) to authenticated, service_role;
commit;
