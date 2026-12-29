-- ════════════════════════════════════════════════════════════════════════════════════════
-- PROPOSED migration 3k: names of the people who posted, and rewriting a story after "Needs changes".
--
-- STATUS: NOT APPLIED to any real database. Tested in PGlite after 1, 2, 3a, 3b, 3d, 3e, 3f, 3g, 3j (and with 3c). Requires 3j.
--
--   * Sources and review cards show the poster's name instead of a Slack id (the id stays in digest_item_sources).
--   * An approver's change request is applied to the story ONCE, as a new version that needs a new approval. The text it replaces is
--     kept in story_revisions. A story that somebody edited after the request is never overwritten.
-- ════════════════════════════════════════════════════════════════════════════════════════
begin;
do $$ begin
  if to_regclass('public.slack_cards') is null then raise exception 'migration 3k requires 3j to be applied first'; end if;
end $$;

-- 1. Names -------------------------------------------------------------------------------------
create function public.source_author_name() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.source_author := coalesce((select author_display_name from public.digest_item_sources where id = new.digest_source_id), new.source_author);
  return new;
end $$;
create trigger sources_author_name before insert on public.content_sources
  for each row when (new.digest_source_id is not null) execute function public.source_author_name();

-- 2. Rewrites ------------------------------------------------------------------------------------
-- What the story said when the decision was made, so a later edit by hand is noticed.
alter table public.story_approvals add column if not exists story_hash text;
create function public.approval_story_hash() returns trigger
language plpgsql security definer set search_path = '' as $$
begin new.story_hash := public.story_content_hash(new.story_id); return new; end $$;
create trigger approvals_story_hash before insert on public.story_approvals
  for each row when (new.story_id is not null) execute function public.approval_story_hash();

-- A rewrite is an accepted revision whose actor is the approver behind approval_id (who may have no dashboard account).
alter table public.story_revisions add column if not exists approval_id uuid references public.story_approvals(id) on delete restrict;
alter table public.story_revisions drop constraint if exists revisions_accepted_has_actor;
alter table public.story_revisions add constraint revisions_accepted_has_actor
  check (status <> 'accepted' or ((decided_by is not null or approval_id is not null) and decided_at is not null and cardinality(applied_fields) > 0));

-- Change requests still to be carried out: the latest decision on an open, unedited story, with tries left (3 per request, 5 versions per story).
create function public.refine_work(p_story uuid default null) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('story_id', st.id, 'approval_id', a.id, 'request', a.comments, 'requested_at', a.created_at, 'section', k.section_key,
           'headline', st.headline, 'summary', st.short_description, 'body', st.full_content, 'parsed', i.parsed) order by a.created_at), '[]'::jsonb)
    from public.newsletter_stories st
    join public.newsletter_sections k on k.id = st.section_id
    join public.newsletter_editions e on e.id = st.edition_id
    join public.digest_items i on i.story_id = st.id
    join public.slack_digests d on d.id = i.digest_row_id and d.header->>'generated_by' = 'app'
    join lateral (select * from public.story_approvals where story_id = st.id order by created_at desc limit 1) a on a.action = 'changes_requested'
   where (select notifications_enabled from public.automation_settings where id = 1)
     and (p_story is null or st.id = p_story) and st.deleted_at is null and st.editorial_status = 'changes_requested'
     and e.slug <> 'december-2026' and e.status in ('draft','draft_generated','content_ready','awaiting_admin_approval','changes_requested')
     and nullif(btrim(a.comments), '') is not null and a.story_hash = public.story_content_hash(st.id)
     and (select count(*) from public.story_revisions v where v.approval_id = a.id and v.status = 'failed') < 3
     and (select count(*) from public.story_revisions v where v.story_id = st.id and v.revision_no is not null) < 5;
$$;

create function public.apply_rewrite(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare st public.newsletter_stories; a public.story_approvals; n int;
begin
  select * into a from public.story_approvals where id = (p->>'approval_id')::uuid;
  select * into st from public.newsletter_stories where id = a.story_id for update;
  -- Asked again under the lock: another run may have finished, or somebody may have edited or decided meanwhile.
  if st.id is null or not exists (select 1 from jsonb_array_elements(public.refine_work(st.id)) w where w->>'approval_id' = a.id::text) then
    return jsonb_build_object('result','stale'); end if;
  if coalesce(btrim(p->>'headline'), '') = '' or concat(p->>'headline', p->>'summary', p->>'body') ~ '[<>`]' then
    return jsonb_build_object('result','refused','reason','not_plain_text'); end if;
  select count(*) + 1 into n from public.story_revisions where story_id = st.id and revision_no is not null;
  update public.story_revisions set status = 'superseded' where story_id = st.id and status = 'proposed';
  insert into public.story_revisions (story_id, edition_id, revision_no, status, input_key, approval_id, base_hash, provider, proposed_headline, proposed_short_description, proposed_full_content,
      proposed_external_url, proposed_missing, warnings, applied_fields, applied_before, decided_by, decided_at, decision_reason)
  values (st.id, st.edition_id, n, 'accepted', a.id::text, a.id, a.story_hash, left(p->>'provider', 40), p->>'headline', p->>'summary', p->>'body',
      st.external_url, coalesce(p->'missing', '[]'::jsonb), coalesce(p->'warnings', '[]'::jsonb), array['headline','short_description','full_content'],
      jsonb_build_object('headline', st.headline, 'short_description', st.short_description, 'full_content', st.full_content), a.admin_id, now(), 'rewritten after a change request');
  update public.newsletter_stories set headline = p->>'headline', short_description = p->>'summary', full_content = p->>'body', editorial_status = 'awaiting_review',
      missing_info = coalesce(p->'missing', '[]'::jsonb), ai_original = coalesce(ai_original, '{}'::jsonb) || jsonb_build_object('warnings', coalesce(p->'warnings', '[]'::jsonb))
   where id = st.id;
  return jsonb_build_object('result','applied');
end $$;

create function public.record_rewrite_failure(p_approval uuid, p_code text) returns void
language sql security definer set search_path = '' as $$
  insert into public.story_revisions (story_id, edition_id, input_key, approval_id, status, failure_code)
  select st.id, st.edition_id, a.id::text, a.id, 'failed', case when p_code ~ '^[a-z0-9_:,.-]{1,80}$' then p_code else 'unknown' end
    from public.story_approvals a join public.newsletter_stories st on st.id = a.story_id where a.id = p_approval;
$$;

-- 3. review_state(): as in 3j, plus authors and rewrite per story. The 3j version is kept as review_state_base for the rollback. ------
alter function public.review_state() rename to review_state_base;
create function public.review_state() returns jsonb
language sql stable security definer set search_path = '' as $$
  select (select coalesce(jsonb_agg(ed || jsonb_build_object('stories', (
      select coalesce(jsonb_agg(s || jsonb_build_object(
        'authors', (select coalesce(jsonb_agg(distinct x.author_display_name), '[]'::jsonb) from public.digest_items i join public.digest_item_sources x on x.item_id = i.id
                     where i.story_id = (s->>'id')::uuid and x.author_display_name is not null),
        'rewrite', (select case
            when exists (select 1 from public.story_revisions v where v.approval_id = a.id and v.status = 'accepted') then 'done'
            when s->>'status' = 'changes_requested' and a.action = 'changes_requested'
             and ((select count(*) from public.story_revisions v where v.approval_id = a.id and v.status = 'failed') >= 3
               or (select count(*) from public.story_revisions v where v.story_id = a.story_id and v.revision_no is not null) >= 5) then 'stopped' end
          from public.story_approvals a where a.story_id = (s->>'id')::uuid order by a.created_at desc limit 1)) order by sn), '[]'::jsonb)
      from jsonb_array_elements(ed->'stories') with ordinality t(s, sn))) order by en), '[]'::jsonb)
    from jsonb_array_elements(b.state) with ordinality u(ed, en))
  from (select public.review_state_base() as state) b where b.state is not null;
$$;

-- 4. Grants -----------------------------------------------------------------------------------------
revoke all on function public.source_author_name(), public.approval_story_hash(), public.refine_work(uuid), public.apply_rewrite(jsonb), public.record_rewrite_failure(uuid, text),
  public.review_state(), public.review_state_base() from public, anon, authenticated;
grant execute on function public.refine_work(uuid), public.apply_rewrite(jsonb), public.record_rewrite_failure(uuid, text), public.review_state() to service_role;
commit;
