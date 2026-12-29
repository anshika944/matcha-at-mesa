-- ════════════════════════════════════════════════════════════════════════════════════════
-- PROPOSED migration 3d — notification outbox, request tracking, environment and sample-data isolation.
--
-- STATUS: NOT APPLIED to any real database. Tested only against an in-process Postgres (PGlite) that runs the real
-- migrations 1, 2, 3a and 3b first (npm run test:db). It lives in supabase/proposed/ so `supabase db push` never picks it up.
-- REQUIRES 3a and 3b to be applied first (it refuses to run otherwise). Purely additive: nothing existing is dropped.
--
-- What it does (and what it does NOT do):
--   * Adds a queue (slack_outbox) of messages that a LATER, separately approved step may post to the #newsletter-pg digest
--     thread. Nothing in this migration sends anything. Rows can only be addressed to #newsletter-pg (C0CN3CL9Y1Z) — a
--     CHECK constraint, so it holds even for the service role. #general_mesa_squad (C04RK5MMX18) can never appear in a body.
--   * Adds one request per story that needs information, with a unique key so re-running ingestion creates nothing twice.
--   * Adds automation_settings.environment ('production' default) and a hard rule that sample data (edition year >= 2090)
--     can exist ONLY in a staging/local database and can never be published; real editions can only exist in production.
--   * Adds notifications_enabled (default FALSE): a database kill switch. A dashboard admin may switch it OFF but never ON.
--   * Closes an existing gap: a signed-in full admin could UPDATE the whole automation_settings row (including the approver
--     list). Every column is now service-role / migration only, except changes in the safer direction (see guard_settings_protected).
-- ════════════════════════════════════════════════════════════════════════════════════════
begin;

do $$ begin
  if to_regclass('public.slack_digests') is null or not exists (select 1 from pg_trigger where tgname = 'stories_lock' and not tgisinternal) then
    raise exception 'migration 3d requires 3a and 3b to be applied first';
  end if;
end $$;

-- 1. Settings: environment + kill switch, with a guard on who may change them ---------------------------------------
alter table public.automation_settings
  add column if not exists environment text not null default 'production' check (environment in ('production','staging','local')),
  add column if not exists notifications_enabled boolean not null default false;
comment on column public.automation_settings.environment is
  'production = real data only; staging/local = sample data only (edition year >= 2090). Changed only by a migration or the service role.';

-- Phase 5 (H1, M1): the guard compares EVERY column of the row as JSON instead of naming columns. So it cannot break when a column is
-- missing (migration 3c drops request_channel_id / approval_channel_id; this guard then still works) and a column added later is protected
-- by default (fail closed). A dashboard session may change only: updated_at, and these settings in the SAFER direction:
--   enabled true -> false, dry_run false -> true, notifications_enabled true -> false, approval_expiry_hours lower.
-- Everything else (environment, approvers, channels, schedule_cron, timezone, window_mode, and any future column) is service role / migration only.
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
drop trigger if exists settings_protected on public.automation_settings;
create trigger settings_protected before update on public.automation_settings for each row execute function public.guard_settings_protected();

-- 2. Sample-data isolation ------------------------------------------------------------------------------------------
alter table public.newsletter_editions add column if not exists is_sample boolean not null default false;
comment on column public.newsletter_editions.is_sample is 'Computed (year >= 2090). Sample editions exist only in staging/local and can never be published.';

create or replace function public.guard_environment_data(p_year int) returns void
language plpgsql stable set search_path = '' as $$
declare env text;
begin
  select environment into env from public.automation_settings where id = 1;
  if env is null then raise exception 'automation_settings is missing; cannot decide the environment'; end if;
  if env = 'production' and p_year >= 2090 then raise exception 'sample data (year >= 2090) is not allowed in the production database'; end if;
  if env <> 'production' and p_year < 2090 then raise exception 'real editions (year < 2090) are not allowed in a % database; use a sample edition (year >= 2090)', env; end if;
end $$;

-- SECURITY DEFINER: the trigger must be able to call guard_environment_data (revoked from clients) when a dashboard admin or the service role inserts an edition.
create or replace function public.guard_sample_edition() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' or new.year is distinct from old.year then perform public.guard_environment_data(new.year); end if;
  new.is_sample := (new.year >= 2090);
  if new.is_sample then
    if new.status = 'published' then raise exception 'a sample edition can never be published'; end if;
    if new.title not like '[SAMPLE]%' then new.title := '[SAMPLE] ' || new.title; end if;
  end if;
  return new;
end $$;
drop trigger if exists editions_sample_guard on public.newsletter_editions;
create trigger editions_sample_guard before insert or update on public.newsletter_editions for each row execute function public.guard_sample_edition();

create or replace function public.guard_sample_digest() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform public.guard_environment_data(split_part(new.edition_key, '-', 1)::int);
  return new;
end $$;
drop trigger if exists digests_sample_guard on public.slack_digests;
create trigger digests_sample_guard before insert on public.slack_digests for each row execute function public.guard_sample_digest();

-- 3. The outbox ------------------------------------------------------------------------------------------------------
create table public.slack_outbox (
  id              uuid primary key default gen_random_uuid(),
  kind            text not null check (kind in ('missing_info_request')),
  dedupe_key      text not null unique check (char_length(dedupe_key) between 1 and 200),
  digest_id       text not null references public.slack_digests(digest_id) on delete restrict,
  channel_id      text not null constraint outbox_only_newsletter_channel check (channel_id = 'C0CN3CL9Y1Z'),
  thread_ts       text not null check (thread_ts ~ '^[0-9]{10}\.[0-9]{6}$'),
  body            text not null check (char_length(body) between 1 and 3500),
  status          text not null default 'queued' check (status in ('queued','sending','sent','failed','cancelled')),
  attempts        int  not null default 0 check (attempts between 0 and 5),
  next_attempt_at timestamptz not null default now(),
  claimed_at      timestamptz,
  slack_ts        text check (slack_ts is null or slack_ts ~ '^[0-9]{10}\.[0-9]{6}$'),
  sent_at         timestamptz,
  last_error_code text check (last_error_code is null or last_error_code ~ '^[a-z0-9_]{1,40}$'),
  created_at      timestamptz not null default now(),
  -- Text rules enforced by the database itself: no broadcast or channel mentions, no channel links, mentions only of the two
  -- approvers, and the source channel id can never appear.
  constraint outbox_no_broadcast  check (body !~ '<!' and body !~* '@(channel|here|everyone)\M'),
  constraint outbox_no_channel_ref check (body !~ '<#' and body !~ 'C04RK5MMX18'),
  constraint outbox_mentions_approvers_only check (body !~ '<@(?!(U0B2DH0MZ2A|U0C3CJ4NT52)>)'),
  constraint outbox_sent_has_ts check (status <> 'sent' or (slack_ts is not null and sent_at is not null))
);
create unique index outbox_slack_ts_uq on public.slack_outbox (channel_id, slack_ts) where slack_ts is not null;
create index outbox_claim_idx on public.slack_outbox (status, next_attempt_at);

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
create trigger outbox_guard before insert or update on public.slack_outbox for each row execute function public.guard_outbox();

-- Rows are never deleted (audit trail); admins may only read.
create or replace function public.forbid_outbox_delete() returns trigger language plpgsql set search_path = '' as $$
begin raise exception 'outbox rows are never deleted'; end $$;
create trigger outbox_no_delete before delete on public.slack_outbox for each row execute function public.forbid_outbox_delete();

-- 4. Requests: one per story, idempotent, linked to the message that carries them --------------------------------------
alter table public.missing_content_requests
  add column if not exists request_key text unique,
  add column if not exists digest_item_ref text,
  add column if not exists outbox_id uuid references public.slack_outbox(id) on delete set null;

-- 5. Service-role functions (SECURITY DEFINER; revoked from everyone else below) ------------------------------------------
-- 5a. Create one open request per drafted story that still has missing fields. Safe to call repeatedly.
--     Returns the requests that are not yet attached to a queued message.
create or replace function public.ensure_requests(p_digest_id text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare dg public.slack_digests; r record; names text[]; approvers text[];
begin
  select * into dg from public.slack_digests where digest_id = p_digest_id and ingest_status = 'drafted';
  if not found then raise exception 'digest is not drafted'; end if;
  select admin_slack_ids into approvers from public.automation_settings where id = 1;
  for r in
    select i.ref, i.section_key, s.id story_id, s.edition_id, s.section_id, s.missing_info
      from public.digest_items i join public.newsletter_stories s on s.id = i.story_id
     where i.digest_row_id = dg.id and i.processing_status = 'needs_info' and jsonb_array_length(coalesce(s.missing_info, '[]'::jsonb)) > 0
  loop
    select coalesce(array_agg(distinct m->>'field' order by m->>'field'), '{}') into names from jsonb_array_elements(r.missing_info) m;
    insert into public.missing_content_requests (edition_id, section_id, story_id, request_description, requested_from, fields_needed, digest_id, digest_item_ref, request_key, request_status)
    values (r.edition_id, r.section_id, r.story_id, 'Missing information for item ' || r.ref || ': ' || array_to_string(names, ', '),
            array_to_string(approvers, ','), (select jsonb_agg(jsonb_build_object('field', m->>'field', 'why', m->>'why')) from jsonb_array_elements(r.missing_info) m),
            dg.digest_id, r.ref, dg.digest_id || ':' || r.ref || ':' || md5(array_to_string(names, ',')), 'pending')
    on conflict (request_key) do nothing;
  end loop;
  return coalesce((
    select jsonb_agg(jsonb_build_object('request_id', q.id, 'ref', q.digest_item_ref, 'section_key', i.section_key,
                     'fields', (select jsonb_agg(f->>'field' order by f->>'field') from jsonb_array_elements(q.fields_needed) f)) order by q.digest_item_ref)
      from public.missing_content_requests q
      join public.digest_items i on i.digest_row_id = dg.id and i.ref = q.digest_item_ref
     where q.digest_id = dg.digest_id and q.request_status = 'pending' and q.outbox_id is null), '[]'::jsonb);
end $$;

-- 5b. Queue ONE message. The channel and thread come from the stored digest row, never from the caller.
create or replace function public.enqueue_outbox(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare dg public.slack_digests; oid uuid;
begin
  select * into dg from public.slack_digests where digest_id = p->>'digest_id' and ingest_status = 'drafted';
  if not found then raise exception 'digest is not drafted'; end if;
  insert into public.slack_outbox (kind, dedupe_key, digest_id, channel_id, thread_ts, body)
  values (p->>'kind', p->>'dedupe_key', dg.digest_id, dg.channel_id, dg.root_ts, p->>'body')
  on conflict (dedupe_key) do nothing returning id into oid;
  if oid is null then return jsonb_build_object('status', 'duplicate'); end if;
  update public.missing_content_requests set outbox_id = oid
   where outbox_id is null and request_status = 'pending' and digest_id = dg.digest_id
     and id in (select (x)::uuid from jsonb_array_elements_text(coalesce(p->'request_ids', '[]'::jsonb)) x);
  return jsonb_build_object('status', 'queued', 'outbox_id', oid);
end $$;

-- 5c. Hand out due messages. Does nothing while the database kill switch is off. FOR UPDATE SKIP LOCKED means overlapping
--     runs never receive the same row. A row stuck in 'sending' is NEVER re-sent (it may have been posted): it is marked failed.
create or replace function public.claim_outbox(p_limit int default 5, p_now timestamptz default now()) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare enabled boolean; res jsonb;
begin
  select notifications_enabled into enabled from public.automation_settings where id = 1;
  if enabled is not true then return '[]'::jsonb; end if;
  update public.slack_outbox set status = 'failed', last_error_code = 'ambiguous_send' where status = 'sending' and claimed_at < p_now - interval '10 minutes';
  with c as (
    select id from public.slack_outbox where status = 'queued' and next_attempt_at <= p_now order by created_at limit greatest(1, least(p_limit, 5)) for update skip locked
  ), u as (
    update public.slack_outbox o set status = 'sending', attempts = o.attempts + 1, claimed_at = p_now from c where o.id = c.id
    returning o.id, o.kind, o.digest_id, o.channel_id, o.thread_ts, o.body, o.attempts
  ) select coalesce(jsonb_agg(to_jsonb(u) order by u.id), '[]'::jsonb) into res from u;
  return res;
end $$;

create or replace function public.mark_outbox_sent(p_id uuid, p_slack_ts text, p_now timestamptz default now()) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.slack_outbox;
begin
  update public.slack_outbox set status = 'sent', slack_ts = p_slack_ts, sent_at = p_now where id = p_id and status = 'sending' returning * into o;
  if not found then raise exception 'outbox row is not in sending state'; end if;
  update public.missing_content_requests set request_status = 'sent', slack_channel_id = o.channel_id, slack_thread_ts = o.thread_ts where outbox_id = o.id and request_status = 'pending';
  return jsonb_build_object('status', 'sent');
end $$;

create or replace function public.mark_outbox_failed(p_id uuid, p_code text, p_retry boolean, p_retry_after_seconds int default 60, p_now timestamptz default now()) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.slack_outbox; code text := case when p_code ~ '^[a-z0-9_]{1,40}$' then p_code else 'unknown' end;
begin
  select * into o from public.slack_outbox where id = p_id and status = 'sending' for update;
  if not found then raise exception 'outbox row is not in sending state'; end if;
  if p_retry and o.attempts < 5 then
    update public.slack_outbox set status = 'queued', last_error_code = code, next_attempt_at = p_now + make_interval(secs => greatest(1, least(coalesce(p_retry_after_seconds, 60), 3600))) where id = o.id;
    return jsonb_build_object('status', 'queued');
  end if;
  update public.slack_outbox set status = 'failed', last_error_code = code where id = o.id;
  return jsonb_build_object('status', 'failed');
end $$;

-- 6. RLS and grants ---------------------------------------------------------------------------------------------------------
alter table public.slack_outbox enable row level security;
create policy slack_outbox_admin_select on public.slack_outbox for select to authenticated using (public.is_admin());
grant select on public.slack_outbox to authenticated;
grant all on public.slack_outbox to service_role;
-- Phase 5 (L2): TRUNCATE does not fire row triggers, so it would bypass the no-delete rule. The service role may not truncate the outbox.
revoke truncate on public.slack_outbox from service_role;

revoke all on function public.ensure_requests(text), public.enqueue_outbox(jsonb), public.claim_outbox(int, timestamptz),
  public.mark_outbox_sent(uuid, text, timestamptz), public.mark_outbox_failed(uuid, text, boolean, int, timestamptz) from public, anon, authenticated;
grant execute on function public.ensure_requests(text), public.enqueue_outbox(jsonb), public.claim_outbox(int, timestamptz),
  public.mark_outbox_sent(uuid, text, timestamptz), public.mark_outbox_failed(uuid, text, boolean, int, timestamptz) to service_role;
revoke all on function public.guard_environment_data(int) from public, anon, authenticated;
commit;
