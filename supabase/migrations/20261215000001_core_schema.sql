-- Matcha at Mesa — core schema (tables, constraints, indexes, triggers).
-- Safe on an empty project: creates new objects only, never drops or alters existing ones.
-- Status columns use text + CHECK (not enums) so values can evolve without ALTER TYPE.

create or replace function public.set_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at = now(); return new; end $$;

-- ───────────────────────── admin_users ─────────────────────────
-- Rows are created only by server-side code / SQL. There is NO public registration path.
create table public.admin_users (
  id            uuid primary key default gen_random_uuid(),
  auth_user_id  uuid not null unique references auth.users(id) on delete cascade,
  name          text not null,
  email         text not null unique,
  role          text not null default 'editor' check (role in ('admin','editor')),
  slack_user_id text unique,                       -- Phase 7: lets a Slack APPROVE map to an admin
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- ───────────────────────── automation_logs ─────────────────────────
-- One row per workflow run (monthly collection, reply polling, draft generation…).
create table public.automation_logs (
  id                     uuid primary key default gen_random_uuid(),
  edition_id             uuid,                       -- FK added after editions exist
  workflow_type          text not null,
  status                 text not null default 'queued' check (status in ('queued','running','succeeded','failed','partial','cancelled')),
  idempotency_key        text,                       -- e.g. 'monthly_collection:2026-12' → a run can't start twice
  attempt                int  not null default 1,
  parent_run_id          uuid references public.automation_logs(id) on delete set null,
  checkpoint             jsonb not null default '{}'::jsonb,   -- last completed step + cursors → safe resume
  window_start           timestamptz,
  window_end             timestamptz,
  execution_started_at   timestamptz,
  execution_completed_at timestamptz,
  error_message          text,
  metadata               jsonb not null default '{}'::jsonb,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);
create unique index automation_logs_idem_uq on public.automation_logs (workflow_type, idempotency_key) where idempotency_key is not null;
create index automation_logs_edition_idx on public.automation_logs (edition_id);
create index automation_logs_status_idx on public.automation_logs (status, created_at desc);

-- ───────────────────────── newsletter_editions ─────────────────────────
create table public.newsletter_editions (
  id            uuid primary key default gen_random_uuid(),
  title         text not null,
  slug          text not null unique check (slug ~ '^[a-z]+-[0-9]{4}$'),
  month         smallint not null check (month between 1 and 12),
  year          smallint not null check (year between 2024 and 2100),
  tagline       text,
  intro         text,
  status        text not null default 'draft' check (status in (
                  'draft','collecting','awaiting_admin_input','content_ready','draft_generated',
                  'awaiting_admin_approval','changes_requested','approved','published','archived')),
  cover_image   text,                               -- storage PATH in newsletter-media, never a URL
  cover_alt     text,
  thumbnail_path text,
  pdf_path      text,
  created_by    uuid references public.admin_users(id) on delete set null,
  approved_by   uuid references public.admin_users(id) on delete set null,
  approved_at   timestamptz,
  published_at  timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (year, month),                             -- one edition per month; creating one never overwrites another
  check (status not in ('approved','published') or (approved_by is not null and approved_at is not null)),
  check (status <> 'published' or published_at is not null)
);
create index editions_status_idx on public.newsletter_editions (status);
alter table public.automation_logs add constraint automation_logs_edition_fk
  foreign key (edition_id) references public.newsletter_editions(id) on delete set null;

-- ───────────────────────── newsletter_sections ─────────────────────────
create table public.newsletter_sections (
  id                uuid primary key default gen_random_uuid(),
  edition_id        uuid not null references public.newsletter_editions(id) on delete cascade,
  section_key       text not null check (section_key in ('news','inside','students','mentors')),
  section_name      text not null,
  description       text,
  display_order     smallint not null,
  completion_status text not null default 'pending'
                    check (completion_status in ('pending','incomplete','complete','confirmed_no_updates')),
  settings          jsonb not null default '{}'::jsonb,   -- e.g. Inside Mesa stats strip
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (edition_id, section_key),
  unique (edition_id, display_order),
  unique (id, edition_id)                             -- target for the composite FK from stories
);

-- Every edition automatically gets the four permanent segments.
create or replace function public.create_default_sections() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.newsletter_sections (edition_id, section_key, section_name, description, display_order) values
    (new.id,'news','Mesa in the News','Funding, media and recognition from outside Mesa.',1),
    (new.id,'inside','Inside Mesa','Programmes, events and what is happening on campus.',2),
    (new.id,'students','Student Spotlight','Ventures, projects and wins from our students.',3),
    (new.id,'mentors','Mentor Spotlight','The mentors who show up for our students.',4);
  return new;
end $$;
create trigger editions_default_sections after insert on public.newsletter_editions
  for each row execute function public.create_default_sections();

-- ───────────────────────── newsletter_stories ─────────────────────────
create table public.newsletter_stories (
  id               uuid primary key default gen_random_uuid(),
  edition_id       uuid not null,
  section_id       uuid not null,
  story_type       text not null check (story_type in ('news','update','student','mentor')),
  headline         text not null,
  short_description text,
  full_content     text,
  image_path       text,                              -- storage path
  image_alt        text,
  external_url     text check (external_url is null or external_url ~ '^https?://'),
  source_type      text,                              -- 'slack' | 'admin' | 'seed' …
  source_reference text,                              -- internal; NOT publicly readable
  author           text,
  event_date       date,
  event_date_label text,                              -- display text such as "Oct 2026"
  display_order    int  not null default 0,
  is_featured      boolean not null default false,
  payload          jsonb not null default '{}'::jsonb, -- type-specific fields (student stats, mentor quote…), Zod-validated in app
  editorial_status text not null default 'draft'
                   check (editorial_status in ('draft','awaiting_review','changes_requested','approved','rejected','published')),
  content_origin   text not null default 'admin_created'
                   check (content_origin in ('ai_generated','admin_created','admin_edited','imported')),
  last_edited_by   uuid references public.admin_users(id) on delete set null,
  ai_original      jsonb,                             -- first AI draft, kept for diffing against admin edits
  ai_confidence    numeric(3,2) check (ai_confidence between 0 and 1),
  editorial_notes  text,                              -- internal
  missing_info     jsonb not null default '[]'::jsonb,
  dedupe_key       text,
  duplicate_of     uuid references public.newsletter_stories(id) on delete set null,
  deleted_at       timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  foreign key (section_id, edition_id) references public.newsletter_sections(id, edition_id) on delete cascade,
  foreign key (edition_id) references public.newsletter_editions(id) on delete cascade,
  check (duplicate_of is null or duplicate_of <> id)
);
create index stories_edition_idx   on public.newsletter_stories (edition_id);
create index stories_section_order on public.newsletter_stories (section_id, display_order) where deleted_at is null;
create index stories_status_idx    on public.newsletter_stories (editorial_status);
create index stories_dedupe_idx    on public.newsletter_stories (edition_id, dedupe_key) where dedupe_key is not null;
create index stories_duplicate_of_idx on public.newsletter_stories (duplicate_of) where duplicate_of is not null;
create unique index stories_one_featured_per_section on public.newsletter_stories (section_id) where is_featured and deleted_at is null;

-- ───────────────────────── media_assets (additional table — see proposal) ─────────────────────────
create table public.media_assets (
  id            uuid primary key default gen_random_uuid(),
  bucket        text not null,
  path          text not null,
  uploaded_by   uuid references public.admin_users(id) on delete set null,   -- null = system/ingest
  alt_text      text,
  credit        text,
  mime_type     text,
  size_bytes    bigint,
  width         int,
  height        int,
  source_platform text,
  slack_file_id text,
  cleared_for_external_use boolean not null default false,   -- student photos need an explicit admin tick
  cleared_by    uuid references public.admin_users(id) on delete set null,
  cleared_at    timestamptz,
  created_at    timestamptz not null default now(),
  unique (bucket, path),
  check (not cleared_for_external_use or (cleared_by is not null and cleared_at is not null))
);
create unique index media_slack_file_uq on public.media_assets (slack_file_id) where slack_file_id is not null;

-- ───────────────────────── Slack layer (config + raw collection) ─────────────────────────
create table public.slack_channels (
  id               uuid primary key default gen_random_uuid(),
  slack_channel_id text not null unique,
  name             text not null,
  is_private       boolean not null default false,
  enabled          boolean not null default true,
  last_scanned_ts  text,                         -- Slack ts cursor: next scan resumes after this
  last_status      text check (last_status in ('ok','not_in_channel','missing_scope','not_found','error')),
  last_error       text,
  last_checked_at  timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create table public.missing_content_requests (
  id                  uuid primary key default gen_random_uuid(),
  edition_id          uuid not null references public.newsletter_editions(id) on delete cascade,
  section_id          uuid references public.newsletter_sections(id) on delete cascade,
  story_id            uuid references public.newsletter_stories(id) on delete set null,
  run_id              uuid references public.automation_logs(id) on delete set null,
  request_description text not null,
  requested_from      text not null,               -- Slack user ID(s) the request was addressed to
  request_status      text not null default 'pending'
                      check (request_status in ('pending','sent','responded','confirmed_no_updates','expired','cancelled')),
  slack_channel_id    text,
  slack_thread_ts     text,
  response_content    text,
  responded_at        timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create index mcr_edition_idx on public.missing_content_requests (edition_id, request_status);
create index mcr_thread_idx  on public.missing_content_requests (slack_channel_id, slack_thread_ts);

create table public.slack_messages (
  id            uuid primary key default gen_random_uuid(),
  channel_id    uuid not null references public.slack_channels(id) on delete cascade,
  run_id        uuid references public.automation_logs(id) on delete set null,
  request_id    uuid references public.missing_content_requests(id) on delete set null,   -- set for admin replies
  slack_ts      text not null,
  thread_ts     text,
  user_id       text,
  user_name     text,
  text          text,                              -- NULL when excluded by the privacy filter (metadata only)
  permalink     text,
  files         jsonb not null default '[]'::jsonb,
  urls          text[] not null default '{}',
  posted_at     timestamptz,
  is_admin_response boolean not null default false,
  relevance     text not null default 'unscreened'
                check (relevance in ('unscreened','relevant','irrelevant','excluded_by_privacy')),
  classification jsonb,                            -- segment, reason, confidence …
  processing_status text not null default 'collected'
                check (processing_status in ('collected','filtered_out','classified','linked','error')),
  collected_at  timestamptz not null default now(),
  unique (channel_id, slack_ts)                    -- re-scanning can never create duplicates
);
create index slack_msgs_thread_idx on public.slack_messages (channel_id, thread_ts);
create index slack_msgs_status_idx on public.slack_messages (processing_status);
create index slack_msgs_request_idx on public.slack_messages (request_id) where request_id is not null;

-- ───────────────────────── content_sources (many sources ↔ one story) ─────────────────────────
create table public.content_sources (
  id                uuid primary key default gen_random_uuid(),
  story_id          uuid not null references public.newsletter_stories(id) on delete cascade,
  slack_message_id  uuid references public.slack_messages(id) on delete set null,
  source_platform   text not null default 'slack',
  source_channel    text,
  source_message_id text,
  source_url        text,
  source_author     text,
  original_content  text,
  collected_at      timestamptz not null default now(),
  created_at        timestamptz not null default now(),
  unique (story_id, slack_message_id)
);
create index content_sources_story_idx on public.content_sources (story_id);
create index content_sources_msg_idx   on public.content_sources (slack_message_id);

-- ───────────────────────── story_approvals (append-only log) ─────────────────────────
create table public.story_approvals (
  id         uuid primary key default gen_random_uuid(),
  story_id   uuid references public.newsletter_stories(id) on delete cascade,
  edition_id uuid references public.newsletter_editions(id) on delete cascade,   -- for whole-edition decisions
  admin_id   uuid not null references public.admin_users(id) on delete restrict,
  action     text not null check (action in ('approved','rejected','changes_requested')),
  comments   text,
  channel    text not null default 'dashboard' check (channel in ('dashboard','slack')),
  slack_message_ts text,
  created_at timestamptz not null default now(),
  check (story_id is not null or edition_id is not null)
);
create index approvals_story_idx on public.story_approvals (story_id);
create index approvals_edition_idx on public.story_approvals (edition_id);

-- ───────────────────────── automation_settings (single row) ─────────────────────────
create table public.automation_settings (
  id                 smallint primary key default 1 check (id = 1),
  enabled            boolean not null default false,     -- scheduler does nothing until an admin turns it on
  dry_run            boolean not null default true,      -- when true, nothing is ever posted to Slack
  schedule_cron      text not null default '13 11 20 * *',
  timezone           text not null default 'Asia/Kolkata',
  window_mode        text not null default 'rolling' check (window_mode in ('rolling','previous_calendar_month')),
  request_channel_id text,                               -- where missing-content requests are posted
  approval_channel_id text,                              -- where the draft preview + APPROVE flow lives
  admin_slack_ids    text[] not null default '{}',       -- ONLY these Slack users may approve / be contacted
  updated_at         timestamptz not null default now()
);
insert into public.automation_settings (id) values (1);

-- ───────────────────────── updated_at triggers ─────────────────────────
do $$ declare t text; begin
  foreach t in array array['admin_users','automation_logs','newsletter_editions','newsletter_sections',
                           'newsletter_stories','slack_channels','missing_content_requests','automation_settings']
  loop execute format('create trigger %I_updated_at before update on public.%I for each row execute function public.set_updated_at()', t, t); end loop;
end $$;

-- ───────────────────────── seed: Slack channel allowlist (config, not content) ─────────────────────────
-- IDs come from the existing mesa-mentor-newsletter allowlist. Only the two agreed channels start enabled.
insert into public.slack_channels (slack_channel_id, name, is_private, enabled) values
  ('C0CN3CL9Y1Z','newsletter-pg',true,true),
  ('C04RK5MMX18','general_mesa_squad',false,true),
  ('C0BAPPMA2Q1','forge-program',false,false),
  ('C0BMNMJ88LC','forge-venture-building',false,false),
  ('C0BP8DC3R60','c4-byob',false,false),
  ('C08AXV3QCNP','ug-program',false,false),
  ('C04TL31K815','program-design',false,false),
  ('C0AMDP4FE1M','c4-pre-term',false,false),
  ('C07LW7ZCXSP','byob-ops',false,false),
  ('C08JPA8VDLM','internship-success',false,false),
  ('C092SDW2NUE','ug-weekend-at-mesa',false,false),
  ('C099HTGFN3Y','ug-school-fairs',false,false),
  ('C08DDGVSDEH','mesa-sports-and-fitness',false,false),
  ('C094FFNL4LR','brand-resources',false,false),
  ('C0A10J43C87','brandxmsl',false,false),
  ('C08B06ZUVMM','linkedin',false,false),
  ('C0AU3FNJ8M6','business-ideas-ug',false,false);
