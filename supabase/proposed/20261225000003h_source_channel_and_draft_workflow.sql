-- ════════════════════════════════════════════════════════════════════════════════════════════
-- PROPOSED migration 3h: source channel policy, app-collected digests, draft workflow messages, source edit and deletion tracking.
-- NOT APPLIED to any database. Needs 3d, 3e, 3f and 3g first. Does not change 3a to 3g (they stay byte-identical).
--
-- Why: on 2026-12-24 the owner changed the workflow. The app now READS #general_mesa_squad (C04RK5MMX18) itself, builds the
-- newsletter draft, and talks to admins in #newsletter-pg (C0CN3CL9Y1Z). Earlier migrations assumed a routine posted a digest
-- into #newsletter-pg and that the app never touched the source channel.
--
--   1. slack_channels: the source channel is read by the reader credential (access_method 'bot_api'). It stays READ ONLY:
--      slack_outbox still accepts only the newsletter channel, and no message body may mention the source channel id.
--   2. slack_digests: thread_pending and collected_by. An app-collected digest starts with a placeholder root_ts; the first
--      message the notifier posts (kind draft_shared, a new message in #newsletter-pg) becomes the digest thread, and a trigger
--      moves root_ts to that message's timestamp. Replies and approvals then work exactly as they did for a routine digest.
--   3. slack_outbox: thread_ts may be empty only for draft_shared. New kinds: draft_shared, draft_revised, approval_request,
--      publication_confirmation. guard_outbox and enqueue_outbox are replaced (3f and 3d bodies, with the rules above).
--   4. digest_item_sources: source_state (current, edited, deleted) with review fields. record_source_change() is for the service
--      role. acknowledge_source_change() is for signed-in full admins. edition_blockers() gains a blocker for an unreviewed
--      edited or deleted source message. admin_audit_log gains three actions.
-- Nothing here posts to Slack, calls an AI, approves or publishes anything.
-- ════════════════════════════════════════════════════════════════════════════════════════════
begin;

do $$ begin
  if to_regclass('public.attestation_events') is null or to_regclass('public.slack_outbox') is null
     or not exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'consent_requirements') then
    raise exception 'migration 3h requires 3d, 3e, 3f and 3g to be applied first';
  end if;
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'slack_digests' and column_name = 'thread_pending') then
    raise exception 'migration 3h looks already applied';
  end if;
end $$;

-- 1. Source channel ------------------------------------------------------------------------------------------------------------
update public.slack_channels set access_method = 'bot_api' where slack_channel_id = 'C04RK5MMX18';
comment on column public.slack_channels.access_method is
  'bot_api = read by the reader credential. The source channel (C04RK5MMX18) is read only; only #newsletter-pg may ever be written to (slack_outbox).';

-- 2. Digests built by the app ---------------------------------------------------------------------------------------------------
alter table public.slack_digests
  add column collected_by  text    not null default 'routine' check (collected_by in ('routine', 'collector')),
  add column thread_pending boolean not null default false;
alter table public.slack_digests
  add constraint digests_pending_only_collector check (not thread_pending or collected_by = 'collector'),
  add constraint digests_collector_in_newsletter_channel check (collected_by = 'routine' or channel_id = 'C0CN3CL9Y1Z');

-- The app's own collector stores digests under the reserved poster id COLLECTOR (a Slack user id can never look like that).
-- It marks them as app-collected and waits for the draft message to become the thread.
create or replace function public.trg_digest_collector() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.poster_user_id = 'COLLECTOR' then new.collected_by := 'collector'; new.thread_pending := true; end if;
  return new;
end $$;
create trigger digests_collector before insert on public.slack_digests for each row execute function public.trg_digest_collector();

-- 3. Outbox ----------------------------------------------------------------------------------------------------------------------
alter table public.slack_outbox alter column thread_ts drop not null;
alter table public.slack_outbox drop constraint slack_outbox_kind_check;
alter table public.slack_outbox add constraint slack_outbox_kind_check
  check (kind in ('missing_info_request', 'draft_shared', 'draft_revised', 'approval_request', 'publication_confirmation'));
alter table public.slack_outbox add constraint outbox_thread_rule check ((kind = 'draft_shared') = (thread_ts is null));
create unique index outbox_one_draft_share on public.slack_outbox (digest_id) where kind = 'draft_shared' and status <> 'cancelled';

create or replace function public.guard_outbox() returns trigger
language plpgsql set search_path = '' as $$
declare s record; dg public.slack_digests; ed_slug text; busy int;
        recon boolean := current_user not in ('authenticated', 'anon', 'service_role') and coalesce(current_setting('app.outbox_reconcile', true), '') = 'on';
begin
  if tg_op = 'INSERT' then
    if new.status <> 'queued' or new.attempts <> 0 then raise exception 'outbox rows start queued with 0 attempts'; end if;
    select newsletter_channel_id into s from public.automation_settings where id = 1;
    if new.channel_id is distinct from s.newsletter_channel_id then raise exception 'outbox rows may only target the configured newsletter channel'; end if;
    select * into dg from public.slack_digests where digest_id = new.digest_id and channel_id = new.channel_id;
    if not found then raise exception 'outbox rows may only belong to a known digest in the newsletter channel'; end if;
    if new.kind = 'draft_shared' then
      -- The first message of an app-collected digest: a new message in #newsletter-pg. Its timestamp becomes the digest thread.
      if new.thread_ts is not null or not dg.thread_pending then raise exception 'the draft is shared once, as a new message, before the digest thread exists'; end if;
    else
      if dg.thread_pending then raise exception 'the draft must be shared in #newsletter-pg before other messages are queued for this digest'; end if;
      if new.thread_ts is distinct from dg.root_ts then raise exception 'outbox rows may only reply inside the digest thread'; end if;
    end if;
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

create or replace function public.enqueue_outbox(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare dg public.slack_digests; oid uuid;
begin
  select * into dg from public.slack_digests where digest_id = p->>'digest_id' and ingest_status = 'drafted';
  if not found then raise exception 'digest is not drafted'; end if;
  insert into public.slack_outbox (kind, dedupe_key, digest_id, channel_id, thread_ts, body)
  values (p->>'kind', p->>'dedupe_key', dg.digest_id, dg.channel_id, case when p->>'kind' = 'draft_shared' then null else dg.root_ts end, p->>'body')
  on conflict (dedupe_key) do nothing returning id into oid;
  if oid is null then return jsonb_build_object('status', 'duplicate'); end if;
  update public.missing_content_requests set outbox_id = oid
   where outbox_id is null and request_status = 'pending' and digest_id = dg.digest_id
     and id in (select (x)::uuid from jsonb_array_elements_text(coalesce(p->'request_ids', '[]'::jsonb)) x);
  return jsonb_build_object('status', 'queued', 'outbox_id', oid);
end $$;

-- The draft message becomes the digest thread, whether it was sent normally or confirmed as delivered by an admin.
create or replace function public.trg_outbox_adopt_thread() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.kind = 'draft_shared' and new.status = 'sent' and old.status is distinct from 'sent' and new.slack_ts is not null then
    update public.slack_digests set root_ts = new.slack_ts, thread_pending = false where digest_id = new.digest_id and thread_pending;
  end if;
  return new;
end $$;
create trigger outbox_adopt_thread after update on public.slack_outbox for each row execute function public.trg_outbox_adopt_thread();

-- 4. Source edit and deletion tracking ------------------------------------------------------------------------------------------
alter table public.digest_item_sources
  add column source_state      text not null default 'current' check (source_state in ('current', 'edited', 'deleted')),
  add column source_checked_at timestamptz,
  add column source_changed_at timestamptz,
  add column source_new_hash   text check (source_new_hash is null or source_new_hash ~ '^[0-9a-f]{64}$'),
  add column source_ack_by     uuid references public.admin_users(id) on delete restrict,
  add column source_ack_at     timestamptz,
  add column source_ack_note   text check (source_ack_note is null or (char_length(source_ack_note) <= 200 and source_ack_note !~ '[<>`]')),
  add constraint source_ack_needs_change check (source_ack_at is null or source_state in ('edited', 'deleted'));
alter table public.admin_audit_log drop constraint admin_audit_log_action_check;
alter table public.admin_audit_log add constraint admin_audit_log_action_check
  check (action in ('revision_accepted', 'revision_discarded', 'revision_stale_refused', 'source_edited', 'source_deleted', 'source_change_acknowledged'));

-- Service role: record what a re-check of the source message found. Idempotent: the same finding twice changes nothing.
create or replace function public.record_source_change(p_source_key text, p_state text, p_new_hash text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.digest_item_sources; st record;
begin
  if p_state is null or p_state not in ('current', 'edited', 'deleted') then raise exception 'state must be current, edited or deleted'; end if;
  if p_state = 'edited' and (p_new_hash is null or p_new_hash !~ '^[0-9a-f]{64}$') then raise exception 'an edited source needs the hash of the new text'; end if;
  select * into s from public.digest_item_sources where source_key = p_source_key and source_kind = 'slack' for update;
  if not found then return jsonb_build_object('result', 'unknown_source'); end if;
  if p_state = 'current' or (s.source_state = p_state and (p_state = 'deleted' or s.source_new_hash is not distinct from p_new_hash)) then
    update public.digest_item_sources set source_checked_at = now() where id = s.id;
    return jsonb_build_object('result', 'unchanged');
  end if;
  if s.source_state = 'deleted' then            -- a deleted message stays deleted
    update public.digest_item_sources set source_checked_at = now() where id = s.id;
    return jsonb_build_object('result', 'unchanged');
  end if;
  update public.digest_item_sources
     set source_state = p_state, source_checked_at = now(), source_changed_at = now(), source_new_hash = case when p_state = 'edited' then p_new_hash else null end,
         source_ack_by = null, source_ack_at = null, source_ack_note = null
   where id = s.id;
  for st in
    select t.id as story_id, t.edition_id, i.ref from public.digest_items i join public.newsletter_stories t on t.id = i.story_id where i.id = s.item_id
  loop
    insert into public.admin_audit_log (admin_id, action, edition_id, story_id, detail)
    values (null, case p_state when 'edited' then 'source_edited' else 'source_deleted' end, st.edition_id, st.story_id, jsonb_build_object('item_ref', st.ref));
  end loop;
  return jsonb_build_object('result', 'recorded', 'state', p_state);
end $$;

-- A signed-in full admin says they have looked at the changed or deleted source. Required before approval or publication.
create or replace function public.acknowledge_source_change(p_source uuid, p_note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.digest_item_sources; adm uuid := public.current_admin_id(); note text := nullif(btrim(p_note), ''); st record;
begin
  if auth.uid() is null or not public.is_full_admin() then raise exception 'only a signed-in admin can review a changed source'; end if;
  if note is not null and (char_length(note) > 200 or note ~ '[<>`]') then raise exception 'the note must be plain text of at most 200 characters'; end if;
  select * into s from public.digest_item_sources where id = p_source for update;
  if not found then raise exception 'source not found'; end if;
  if s.source_state not in ('edited', 'deleted') then raise exception 'this source has not changed'; end if;
  if s.source_ack_at is not null then raise exception 'this change was already reviewed'; end if;
  update public.digest_item_sources set source_ack_by = adm, source_ack_at = now(), source_ack_note = note where id = s.id;
  for st in
    select t.id as story_id, t.edition_id, i.ref from public.digest_items i join public.newsletter_stories t on t.id = i.story_id where i.id = s.item_id
  loop
    insert into public.admin_audit_log (admin_id, action, edition_id, story_id, detail)
    values (adm, 'source_change_acknowledged', st.edition_id, st.story_id, jsonb_build_object('item_ref', st.ref, 'state', s.source_state));
  end loop;
  return jsonb_build_object('result', 'acknowledged');
end $$;

-- Read-only list for the dashboard (any admin): which sources changed, no source text.
create or replace function public.edition_source_changes(p_edition uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'only an admin can read source changes'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('source_id', s.id, 'item_ref', i.ref, 'story_id', st.id, 'headline', st.headline, 'state', s.source_state,
             'changed_at', s.source_changed_at, 'acknowledged', s.source_ack_at is not null, 'acknowledged_at', s.source_ack_at,
             'acknowledged_by', (select name from public.admin_users where id = s.source_ack_by), 'note', s.source_ack_note) order by i.ref)
      from public.digest_item_sources s join public.digest_items i on i.id = s.item_id join public.newsletter_stories st on st.id = i.story_id
     where st.edition_id = p_edition and st.deleted_at is null and s.source_state in ('edited', 'deleted')), '[]'::jsonb);
end $$;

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
  select count(*) into n from public.digest_item_sources s
    join public.digest_items i on i.id = s.item_id
    join public.newsletter_stories st on st.id = i.story_id
   where st.edition_id = p_edition and st.deleted_at is null and st.editorial_status <> 'rejected'
     and s.source_state in ('edited', 'deleted') and s.source_ack_at is null;
  if n > 0 then r := array_append(r, n || ' source message(s) were edited or deleted in Slack after collection and have not been reviewed.'); end if;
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

-- Service role: the facts a workflow message may state. Counts and labels only; never a headline, a name or source text.
create or replace function public.digest_workflow_facts(p_digest_id text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare dg public.slack_digests; ed public.newsletter_editions;
begin
  select * into dg from public.slack_digests where digest_id = p_digest_id;
  if not found then return null; end if;
  select * into ed from public.newsletter_editions where id = dg.edition_id;
  if not found then return null; end if;
  return jsonb_build_object(
    'digest_id', dg.digest_id, 'edition_key', dg.edition_key, 'thread_pending', dg.thread_pending, 'drafted', dg.ingest_status = 'drafted',
    'slug', ed.slug, 'status', ed.status, 'content_version', ed.content_version, 'blockers', cardinality(public.edition_blockers(ed.id)),
    'sections', coalesce((
      select jsonb_agg(jsonb_build_object('section_key', x.section_key, 'stories', x.stories, 'open_requests', x.open_requests) order by x.section_key)
        from (select sec.section_key,
                     (select count(*) from public.newsletter_stories s where s.section_id = sec.id and s.deleted_at is null) as stories,
                     (select count(*) from public.missing_content_requests q join public.newsletter_stories s2 on s2.id = q.story_id
                       where s2.section_id = sec.id and q.request_status in ('pending', 'sent', 'responded', 'expired')) as open_requests
                from public.newsletter_sections sec where sec.edition_id = ed.id) x), '[]'::jsonb));
end $$;

revoke all on function public.record_source_change(text, text, text), public.acknowledge_source_change(uuid, text), public.edition_source_changes(uuid),
  public.trg_outbox_adopt_thread(), public.digest_workflow_facts(text) from public, anon, authenticated;
grant execute on function public.record_source_change(text, text, text), public.digest_workflow_facts(text) to service_role;
grant execute on function public.acknowledge_source_change(uuid, text), public.edition_source_changes(uuid) to authenticated;
commit;
