-- ROLLBACK for migration 3h. Run BEFORE down_3g_rollback.sql (reverse order: 3h, 3g, 3f, 3e, 3d, 3a-3c).
-- Restores guard_outbox (3f), enqueue_outbox (3d) and edition_blockers (3g) exactly, and removes everything 3h added.
-- Refuses when data would be lost, unless: set app.confirm_backup = 'yes';  (take a backup first).
-- With the confirmation, rows of the new kinds are copied to rollback_3h_outbox_backup and then deleted, and recorded source
-- changes are copied to rollback_3h_source_backup. App-collected digests are NOT deleted: they keep their placeholder root_ts.
begin;
do $$ declare n int; m int; d int; begin
  select count(*) into n from public.slack_outbox where kind <> 'missing_info_request';
  select count(*) into m from public.digest_item_sources where source_state <> 'current';
  select count(*) into d from public.slack_digests where collected_by = 'collector';
  if (n > 0 or m > 0 or d > 0) and coalesce(current_setting('app.confirm_backup', true), '') <> 'yes' then
    raise exception 'rollback 3h would lose data (% workflow messages, % changed sources, % collected digests). Take a backup, then: set app.confirm_backup = ''yes'';', n, m, d;
  end if;
end $$;

create table if not exists public.rollback_3h_outbox_backup as select * from public.slack_outbox where false;
insert into public.rollback_3h_outbox_backup select * from public.slack_outbox where kind <> 'missing_info_request';
create table if not exists public.rollback_3h_source_backup as select id, source_key, source_state, source_changed_at, source_new_hash, source_ack_at, source_ack_note from public.digest_item_sources where false;
insert into public.rollback_3h_source_backup select id, source_key, source_state, source_changed_at, source_new_hash, source_ack_at, source_ack_note from public.digest_item_sources where source_state <> 'current';

drop trigger if exists digests_collector on public.slack_digests;
drop function if exists public.trg_digest_collector();
drop trigger if exists outbox_adopt_thread on public.slack_outbox;
drop function if exists public.trg_outbox_adopt_thread();
drop function if exists public.digest_workflow_facts(text), public.record_source_change(text, text, text), public.acknowledge_source_change(uuid, text), public.edition_source_changes(uuid);
-- Restore the older functions before the columns they would not mention are removed.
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

alter table public.admin_audit_log disable trigger audit_log_immutable;
delete from public.admin_audit_log where action in ('source_edited', 'source_deleted', 'source_change_acknowledged');
alter table public.admin_audit_log enable trigger audit_log_immutable;
alter table public.admin_audit_log drop constraint admin_audit_log_action_check;
alter table public.admin_audit_log add constraint admin_audit_log_action_check check (action in ('revision_accepted', 'revision_discarded', 'revision_stale_refused'));

alter table public.digest_item_sources
  drop constraint if exists source_ack_needs_change,
  drop column source_state, drop column source_checked_at, drop column source_changed_at, drop column source_new_hash,
  drop column source_ack_by, drop column source_ack_at, drop column source_ack_note;

drop index if exists public.outbox_one_draft_share;
alter table public.slack_outbox drop constraint if exists outbox_thread_rule;
alter table public.slack_outbox disable trigger outbox_guard;
alter table public.slack_outbox disable trigger outbox_no_delete;
delete from public.slack_outbox where kind <> 'missing_info_request';
alter table public.slack_outbox enable trigger outbox_no_delete;
alter table public.slack_outbox enable trigger outbox_guard;
alter table public.slack_outbox drop constraint slack_outbox_kind_check;
alter table public.slack_outbox add constraint slack_outbox_kind_check check (kind in ('missing_info_request'));
alter table public.slack_outbox alter column thread_ts set not null;

alter table public.slack_digests drop constraint if exists digests_pending_only_collector, drop constraint if exists digests_collector_in_newsletter_channel;
alter table public.slack_digests drop column thread_pending, drop column collected_by;
update public.slack_channels set access_method = 'connector_digest' where slack_channel_id = 'C04RK5MMX18';
commit;
