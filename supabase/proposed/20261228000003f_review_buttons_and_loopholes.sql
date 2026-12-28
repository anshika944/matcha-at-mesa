-- ════════════════════════════════════════════════════════════════════════════════════════
-- PROPOSED migration 3f — approval buttons in Slack, direct collection, and four loophole fixes.
--
-- STATUS: NOT APPLIED to any real database. Tested in PGlite after 1, 2, 3a, 3b, 3d, 3e (and with 3c). Requires 3a, 3b, 3d, 3e.
--
-- Loopholes closed:
--   1. A story whose AI call failed is retried (3 tries) instead of being lost with the digest marked "drafted".
--   2. A typed Slack decision that was refused once can never take effect later.
--   3. Student and mentor stories need a recorded consent before the edition can be approved.
--   4. guard_settings_protected() no longer breaks when 3c has dropped its two columns.
-- Existing functions are WRAPPED (renamed to *_base), not copied, so their tested behaviour is unchanged.
-- ════════════════════════════════════════════════════════════════════════════════════════
begin;

-- 1. Settings --------------------------------------------------------------------------------
alter table public.automation_settings add column if not exists collect_day int not null default 20 check (collect_day between 1 and 28);
comment on column public.automation_settings.collect_day is 'Day of the month (India time) from which stories for NEXT month''s edition are collected.';

-- to_jsonb(...)->> reads a missing column as null, so this works with and without migration 3c.
create or replace function public.guard_settings_protected() returns trigger
language plpgsql set search_path = '' as $$
declare n jsonb := to_jsonb(new); o jsonb := to_jsonb(old); k text;
begin
  if current_user in ('authenticated', 'anon') then
    foreach k in array array['environment','admin_slack_ids','newsletter_channel_id','request_channel_id','approval_channel_id'] loop
      if n->k is distinct from o->k then
        raise exception 'environment, approver list, newsletter channel and enabling notifications can only be changed by the service role or a migration';
      end if;
    end loop;
    if new.notifications_enabled and not old.notifications_enabled then
      raise exception 'environment, approver list, newsletter channel and enabling notifications can only be changed by the service role or a migration';
    end if;
  end if;
  return new;
end $$;

-- 2. Failed items are retried ------------------------------------------------------------------
alter table public.digest_items add column if not exists attempts int not null default 0;

create or replace function public.items_to_draft(p_digest uuid) returns setof public.digest_items
language sql stable security definer set search_path = '' as $$
  select * from public.digest_items
   where digest_row_id = p_digest and (processing_status = 'received' or (processing_status = 'error' and attempts < 3)) order by ref;
$$;

alter function public.create_drafts(jsonb) rename to create_drafts_base;
create function public.create_drafts(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r jsonb; dg uuid; n int;
begin
  r := public.create_drafts_base(p);
  select id into dg from public.slack_digests where digest_id = p->>'digest_id';
  update public.digest_items set attempts = attempts + 1
   where digest_row_id = dg and processing_status = 'error'
     and ref in (select d->>'ref' from jsonb_array_elements(p->'drafts') d where d->>'outcome' = 'error');
  select count(*) into n from public.items_to_draft(dg);
  if n > 0 then update public.slack_digests set ingest_status = 'ingested' where id = dg; end if;
  return r || jsonb_build_object('retrying', n);
end $$;

-- Digests with work left, and only the items that still need a draft. An edition that no longer accepts drafts is left out, so no
-- AI call is ever paid for a result that would be refused.
create function public.pending_digests() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('digest_id', d.digest_id,
           'items', (select coalesce(jsonb_agg(i.parsed order by i.ref), '[]'::jsonb) from public.items_to_draft(d.id) i)) order by d.ingested_at), '[]'::jsonb)
    from public.slack_digests d
    left join public.newsletter_editions e on e.month = split_part(d.edition_key, '-', 2)::int and e.year = split_part(d.edition_key, '-', 1)::int
   where d.ingest_status = 'ingested' and d.edition_key <> '2026-12'
     and (e.id is null or e.status in ('draft','collecting','awaiting_admin_input','content_ready','draft_generated','changes_requested'));
$$;

-- 3. Consent -------------------------------------------------------------------------------------
create table public.story_consents (
  story_id           uuid primary key references public.newsletter_stories(id) on delete cascade,
  confirmed_by       uuid references public.admin_users(id) on delete restrict,
  confirmed_by_slack text,
  note               text not null check (char_length(btrim(note)) between 3 and 500),   -- who agreed, and how
  confirmed_at       timestamptz not null default now(),
  check (confirmed_by is not null or confirmed_by_slack is not null)
);
create function public.consent_withdrawn() returns trigger
language plpgsql security definer set search_path = '' as $$
declare ed uuid;
begin
  select edition_id into ed from public.newsletter_stories where id = old.story_id;
  if ed is not null then perform public.bump_edition(ed); end if;                          -- an approved edition must be approved again
  return old;
end $$;
create trigger consents_withdrawn after delete on public.story_consents for each row execute function public.consent_withdrawn();

alter function public.edition_blockers(uuid) rename to edition_blockers_base;
create function public.edition_blockers(p_edition uuid) returns text[]
language plpgsql stable security definer set search_path = '' as $$
declare r text[] := public.edition_blockers_base(p_edition); n int;
begin
  select count(*) into n from public.newsletter_stories s join public.newsletter_sections k on k.id = s.section_id
   where s.edition_id = p_edition and s.deleted_at is null and s.editorial_status = 'approved' and k.section_key in ('students','mentors')
     and coalesce(s.source_type, '') <> 'seed' and not exists (select 1 from public.story_consents c where c.story_id = s.id);
  if n > 0 then r := array_append(r, n || ' student or mentor story(ies) have no recorded consent.'); end if;
  select count(*) into n from public.slack_digests d cross join lateral public.items_to_draft(d.id) i where d.edition_id = p_edition;
  if n > 0 then r := array_append(r, n || ' item(s) are still being drafted.'); end if;
  return r;
end $$;

-- 4. A refused typed decision stays refused ---------------------------------------------------------
create table public.slack_refused_decisions (
  channel_id text not null, message_ts text not null, reason text not null, created_at timestamptz not null default now(),
  primary key (channel_id, message_ts)
);
alter function public.apply_slack_decision(text,text,text,text,text,text,timestamptz,timestamptz) rename to apply_slack_decision_base;
create function public.apply_slack_decision(
  p_channel text, p_thread_ts text, p_message_ts text, p_user text, p_decision text, p_comment text, p_message_at timestamptz, p_now timestamptz default now()
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare r jsonb;
begin
  if exists (select 1 from public.slack_refused_decisions where channel_id = p_channel and message_ts = p_message_ts) then
    return jsonb_build_object('result','ignored','reason','refused_earlier');
  end if;
  r := public.apply_slack_decision_base(p_channel, p_thread_ts, p_message_ts, p_user, p_decision, p_comment, p_message_at, p_now);
  if r->>'result' = 'ignored' and r->>'reason' in ('blocked','already_decided','predates_latest_content_change','reason_required') then
    insert into public.slack_refused_decisions (channel_id, message_ts, reason) values (p_channel, p_message_ts, r->>'reason') on conflict do nothing;
  end if;
  return r;
end $$;

-- 5. Review cards (the messages with buttons) ----------------------------------------------------------
create table public.slack_cards (
  kind       text not null check (kind in ('root','story','edition')),
  target_id  uuid not null,                                      -- story id, or edition id for 'root' and 'edition'
  channel_id text not null check (channel_id = 'C0CN3CL9Y1Z'),
  slack_ts   text not null check (slack_ts ~ '^[0-9]{10}\.[0-9]{6}$'),
  signature  text not null,                                      -- what the message currently shows
  updated_at timestamptz not null default now(),
  primary key (kind, target_id)
);
-- One direct collection per edition, even if two runs overlap.
create unique index digests_one_app_collection on public.slack_digests (edition_key) where header->>'generated_by' = 'app';

create function public.collect_state() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('enabled', s.enabled, 'collect_day', s.collect_day,
    'collected', (select coalesce(jsonb_agg(edition_key), '[]'::jsonb) from public.slack_digests where header->>'generated_by' = 'app'),
    'recent_failures', (select count(*) from public.automation_logs where workflow_type = 'newsletter_run' and metadata->>'collect' = 'failed' and created_at > now() - interval '24 hours'))
  from public.automation_settings s where s.id = 1;
$$;
create function public.known_sources(p_keys text[]) returns text[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(source_key), '{}') from public.digest_item_sources where source_key = any (p_keys);
$$;

-- Everything needed to draw the cards. Null while the notifications kill switch is off, so nothing is posted.
create function public.review_state() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when not s.notifications_enabled then null else (
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', e.id, 'title', e.title, 'slug', e.slug, 'status', e.status, 'version', e.content_version::text, 'digest_id', d.digest_id,
      'approved_by', e.approved_via_slack_user, 'blockers', to_jsonb(public.edition_blockers(e.id)),
      'stories', (select coalesce(jsonb_agg(jsonb_build_object('id', st.id, 'section', k.section_key, 'headline', st.headline, 'summary', st.short_description,
                    'status', st.editorial_status, 'version', public.story_content_hash(st.id),
                    'missing', (select coalesce(jsonb_agg(m->>'field'), '[]'::jsonb) from jsonb_array_elements(coalesce(st.missing_info, '[]'::jsonb)) m),
                    'warnings', coalesce(st.ai_original->'warnings', '[]'::jsonb),
                    'decided_by', a.slack_user_id, 'comment', a.comments) order by array_position(array['news','inside','students','mentors'], k.section_key), st.display_order), '[]'::jsonb)
                  from public.newsletter_stories st join public.newsletter_sections k on k.id = st.section_id
                  left join lateral (select slack_user_id, comments from public.story_approvals where story_id = st.id order by created_at desc limit 1) a on true
                  where st.edition_id = e.id and st.deleted_at is null),
      'cards', (select coalesce(jsonb_agg(jsonb_build_object('kind', c.kind, 'target', c.target_id, 'ts', c.slack_ts, 'signature', c.signature)), '[]'::jsonb)
                  from public.slack_cards c where c.target_id = e.id or c.target_id in (select id from public.newsletter_stories where edition_id = e.id))
    ) order by e.year, e.month), '[]'::jsonb)
    from public.slack_digests d join public.newsletter_editions e on e.id = d.edition_id
   where d.header->>'generated_by' = 'app' and e.slug <> 'december-2026'
     and e.status in ('draft','draft_generated','content_ready','awaiting_admin_approval','changes_requested','approved')) end
  from public.automation_settings s where s.id = 1;
$$;

create function public.record_card(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.slack_cards (kind, target_id, channel_id, slack_ts, signature)
  values (p->>'kind', (p->>'target')::uuid, p->>'channel', p->>'ts', p->>'signature')
  on conflict (kind, target_id) do update set slack_ts = excluded.slack_ts, signature = excluded.signature, updated_at = now();
  if p->>'kind' = 'root' then                                    -- decisions are tied to the digest by its thread
    update public.slack_digests set root_ts = p->>'ts' where edition_id = (p->>'target')::uuid and header->>'generated_by' = 'app';
  end if;
end $$;

-- 6. A button click. Every rule is checked here, whatever the app did before. ------------------------------
create function public.apply_review_click(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s record; st public.newsletter_stories; ed public.newsletter_editions; dg public.slack_digests; adm uuid; sec text;
        usr text := p->>'user'; dec text := p->>'decision'; click text := p->>'click_id'; note text := nullif(btrim(p->>'comment'), '');
begin
  select admin_slack_ids, newsletter_channel_id into s from public.automation_settings where id = 1;
  if p->>'channel' is distinct from s.newsletter_channel_id then return jsonb_build_object('result','ignored','reason','wrong_channel'); end if;
  if usr is null or not (usr = any (s.admin_slack_ids)) then return jsonb_build_object('result','ignored','reason','unauthorised_user'); end if;
  if coalesce(click, '') = '' or dec is null or dec not in ('approved','rejected','changes_requested') then return jsonb_build_object('result','ignored','reason','bad_request'); end if;

  if p->>'kind' = 'edition' then
    select * into ed from public.newsletter_editions where id = (p->>'target')::uuid for update;
    if not found or dec <> 'approved' then return jsonb_build_object('result','ignored','reason','bad_request'); end if;
    if ed.content_version::text is distinct from p->>'version' then return jsonb_build_object('result','ignored','reason','stale'); end if;
    select * into dg from public.slack_digests where edition_id = ed.id and header->>'generated_by' = 'app';
    return public.apply_slack_decision(p->>'channel', dg.root_ts, click, usr, dec, '', clock_timestamp());
  end if;

  select * into st from public.newsletter_stories where id = (p->>'target')::uuid and deleted_at is null for update;
  if not found then return jsonb_build_object('result','ignored','reason','bad_request'); end if;
  if exists (select 1 from public.story_approvals where slack_channel_id = p->>'channel' and slack_message_ts = click) then return jsonb_build_object('result','ignored','reason','already_recorded'); end if;
  select * into ed from public.newsletter_editions where id = st.edition_id for update;
  if ed.slug = 'december-2026' or ed.status not in ('draft','draft_generated','content_ready','awaiting_admin_approval','changes_requested') then
    return jsonb_build_object('result','ignored','reason','edition_closed'); end if;
  if public.story_content_hash(st.id) is distinct from p->>'version' then return jsonb_build_object('result','ignored','reason','stale'); end if;
  if st.editorial_status = dec then return jsonb_build_object('result','ignored','reason','already_decided'); end if;
  if dec <> 'approved' and note is null then return jsonb_build_object('result','ignored','reason','reason_required'); end if;
  select * into dg from public.slack_digests where edition_id = ed.id and header->>'generated_by' = 'app';
  if not found then return jsonb_build_object('result','ignored','reason','bad_request'); end if;
  select id into adm from public.admin_users where slack_user_id = usr;

  insert into public.approval_invalidations (approval_id, reason)
    select id, 'superseded' from public.story_approvals where story_id = st.id and action = 'approved' on conflict do nothing;
  insert into public.story_approvals (story_id, admin_id, action, comments, channel, slack_message_ts, slack_user_id, slack_channel_id, slack_thread_ts, digest_id)
  values (st.id, adm, dec, note, 'slack', click, usr, p->>'channel', dg.root_ts, dg.digest_id);
  if dec = 'approved' then                                       -- the button's confirmation dialog states both of these
    update public.content_sources set verified_at = now(), verified_by = adm, verification_note = 'Confirmed in Slack by ' || usr where story_id = st.id and verified_at is null;
    select section_key into sec from public.newsletter_sections where id = st.section_id;
    if sec in ('students','mentors') then
      insert into public.story_consents (story_id, confirmed_by, confirmed_by_slack, note) values (st.id, adm, usr, 'Confirmed when approving in Slack') on conflict do nothing;
    end if;
  end if;
  update public.newsletter_stories set editorial_status = dec where id = st.id;
  return jsonb_build_object('result','applied','decision', dec);
end $$;

-- 7. RLS and grants ---------------------------------------------------------------------------------------
alter table public.story_consents          enable row level security;
alter table public.slack_refused_decisions enable row level security;
alter table public.slack_cards             enable row level security;
revoke all on public.story_consents, public.slack_refused_decisions, public.slack_cards from anon, authenticated;
grant select, insert, delete on public.story_consents to authenticated;
grant all on public.story_consents, public.slack_refused_decisions, public.slack_cards to service_role;
create policy consents_select on public.story_consents for select to authenticated using (public.is_admin());
create policy consents_insert on public.story_consents for insert to authenticated with check (public.is_full_admin() and confirmed_by = public.current_admin_id() and confirmed_by_slack is null);
create policy consents_delete on public.story_consents for delete to authenticated using (public.is_full_admin());

revoke all on function public.items_to_draft(uuid), public.create_drafts_base(jsonb), public.create_drafts(jsonb), public.pending_digests(), public.consent_withdrawn(),
  public.edition_blockers_base(uuid), public.edition_blockers(uuid), public.collect_state(), public.known_sources(text[]), public.review_state(), public.record_card(jsonb), public.apply_review_click(jsonb),
  public.apply_slack_decision_base(text,text,text,text,text,text,timestamptz,timestamptz), public.apply_slack_decision(text,text,text,text,text,text,timestamptz,timestamptz) from public, anon, authenticated;
grant execute on function public.edition_blockers(uuid) to authenticated, service_role;
grant execute on function public.create_drafts(jsonb), public.pending_digests(), public.collect_state(), public.known_sources(text[]), public.review_state(), public.record_card(jsonb),
  public.apply_review_click(jsonb), public.apply_slack_decision(text,text,text,text,text,text,timestamptz,timestamptz) to service_role;
commit;
