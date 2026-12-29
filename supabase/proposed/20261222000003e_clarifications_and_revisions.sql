-- ════════════════════════════════════════════════════════════════════════════════════════
-- PROPOSED migration 3e — clarification replies and proposal-first draft revisions.
--
-- STATUS: NOT APPLIED to any real database. Tested only against an in-process Postgres (PGlite) that runs the real migrations
-- 1, 2, 3a, 3b and 3d first (npm run test:db). It lives in supabase/proposed/ so `supabase db push` never picks it up.
-- REQUIRES 3a, 3b and 3d first (it refuses to run otherwise). Purely additive: nothing existing is dropped or rewritten.
--
-- What it adds:
--   * slack_reply_audit  — one row per reply that LOOKED like an answer: who, when, outcome, reason code. Never the reply text.
--   * request_responses  — the accepted answers (a short, validated value per requested field), each tied to a request.
--   * story_revisions    — AI-proposed rewrites kept SEPARATE from the story. A proposal never changes the story by itself:
--                          only accept_revision() (a signed-in full admin, naming the fields) does, and that change goes through
--                          the existing story triggers, so an approved edition falls back to awaiting approval automatically.
--   * apply_clarification(), list_regeneration_work(), create_revision_proposal(), record_revision_failure() — service role only.
--   * accept_revision(), discard_revision() — full admins only (checked inside). Every privileged decision is written to admin_audit_log (append-only).
--   * revision_is_current() — lets the dashboard show whether a proposal is stale.
-- Nothing here posts to Slack, approves, or publishes anything.
-- ════════════════════════════════════════════════════════════════════════════════════════
begin;

do $$ begin
  if to_regclass('public.slack_outbox') is null or not exists (select 1 from pg_trigger where tgname = 'stories_lock' and not tgisinternal) then
    raise exception 'migration 3e requires 3a, 3b and 3d to be applied first';
  end if;
end $$;

-- Hash of the story text an admin sees. Used to detect that a story changed after a proposal was made.
create or replace function public.story_content_hash(p_story uuid) returns text
language sql stable security definer set search_path = '' as $$
  -- Phase 5 (L5): every part is length-prefixed, so moving text across a field boundary always changes the hash (a plain '|' separator was ambiguous).
  select md5(concat(length(coalesce(headline,'')), ':', coalesce(headline,''), length(coalesce(short_description,'')), ':', coalesce(short_description,''),
                    length(coalesce(full_content,'')), ':', coalesce(full_content,''), length(coalesce(external_url,'')), ':', coalesce(external_url,''), payload::text))
    from public.newsletter_stories where id = p_story;
$$;
revoke all on function public.story_content_hash(uuid) from public, anon, authenticated;
grant execute on function public.story_content_hash(uuid) to service_role;

-- 1. Audit of answer-like replies (no text) -------------------------------------------------------------------------------
create table public.slack_reply_audit (
  id          uuid primary key default gen_random_uuid(),
  channel_id  text not null constraint reply_audit_only_newsletter_channel check (channel_id = 'C0CN3CL9Y1Z'),
  thread_ts   text not null check (thread_ts ~ '^[0-9]{10}\.[0-9]{6}$'),
  message_ts  text not null check (message_ts ~ '^[0-9]{10}\.[0-9]{6}$'),
  slack_user_id text not null check (slack_user_id ~ '^[UW][A-Z0-9]{2,20}$'),
  digest_id   text references public.slack_digests(digest_id) on delete restrict,
  outcome     text not null check (outcome in ('accepted','ignored')),
  reason      text not null check (reason ~ '^[a-z0-9_:]{1,60}$'),
  item_ref    text,
  field       text,
  created_at  timestamptz not null default now(),
  unique (channel_id, message_ts, item_ref, field)
);
create index reply_audit_msg_idx on public.slack_reply_audit (channel_id, message_ts);

-- 2. Accepted answers -------------------------------------------------------------------------------------------------------
create table public.request_responses (
  id            uuid primary key default gen_random_uuid(),
  request_id    uuid not null references public.missing_content_requests(id) on delete restrict,
  story_id      uuid references public.newsletter_stories(id) on delete set null,
  digest_id     text not null references public.slack_digests(digest_id) on delete restrict,
  channel_id    text not null constraint responses_only_newsletter_channel check (channel_id = 'C0CN3CL9Y1Z'),
  thread_ts     text not null,
  message_ts    text not null check (message_ts ~ '^[0-9]{10}\.[0-9]{6}$'),
  slack_user_id text not null,
  field         text not null check (field in ('publisher','link','publication_date','date_or_timeframe','role_and_company')),
  value         text not null check (char_length(value) between 1 and 500 and value !~ '[<>`]' and value !~ '[[:cntrl:]]'),
  created_at    timestamptz not null default now(),
  unique (request_id, field),                         -- first valid answer wins; a correction is made in the dashboard
  unique (channel_id, message_ts, field)              -- the same Slack message is stored once
);
create index responses_story_idx on public.request_responses (story_id);

-- 3. Revision proposals -----------------------------------------------------------------------------------------------------
create table public.story_revisions (
  id               uuid primary key default gen_random_uuid(),
  -- Phase 5 (M9): RESTRICT, not CASCADE. A cascade would try to delete rows the no-delete trigger forbids and fail with a misleading error;
  -- RESTRICT refuses cleanly (SQLSTATE 23001, restrict_violation). Stories and editions are soft-deleted by the application.
  story_id         uuid not null references public.newsletter_stories(id) on delete restrict,
  edition_id       uuid not null references public.newsletter_editions(id) on delete restrict,
  revision_no      int check (revision_no between 1 and 5),               -- null for a failed attempt; at most 5 proposals per story
  status           text not null default 'proposed' check (status in ('proposed','accepted','discarded','superseded','failed')),
  input_key        text not null,                                         -- md5 of the answer ids used, so the same answers never regenerate twice
  response_ids     uuid[] not null default '{}',
  base_hash        text,                                                  -- story_content_hash() when the proposal was made
  provider         text,
  proposed_headline text, proposed_short_description text, proposed_full_content text, proposed_external_url text,
  proposed_missing jsonb not null default '[]'::jsonb,
  warnings         jsonb not null default '[]'::jsonb,
  failure_code     text check (failure_code is null or failure_code ~ '^[a-z0-9_:,.-]{1,80}$'),
  applied_fields   text[] not null default '{}',
  applied_before   jsonb,                                                 -- what the accepted fields said before, so nothing is lost
  decided_by       uuid references public.admin_users(id) on delete restrict,   -- Phase 5 (M9): the decision keeps its author
  decided_at       timestamptz,
  decision_reason  text check (decision_reason is null or char_length(decision_reason) <= 200),
  created_at       timestamptz not null default now(),
  constraint revisions_proposed_has_text check (status = 'failed' or (proposed_headline is not null and base_hash is not null and revision_no is not null)),
  constraint revisions_failed_has_code check (status <> 'failed' or failure_code is not null),
  constraint revisions_accepted_has_actor check (status <> 'accepted' or (decided_by is not null and decided_at is not null and cardinality(applied_fields) > 0))
);
create unique index revisions_one_open_per_story on public.story_revisions (story_id) where status = 'proposed';
create unique index revisions_no_per_story on public.story_revisions (story_id, revision_no) where revision_no is not null;
create unique index revisions_input_once on public.story_revisions (story_id, input_key) where status in ('proposed','accepted','discarded');
create index revisions_edition_idx on public.story_revisions (edition_id, status);

-- Proposal CONTENT is immutable; only the decision may be recorded, once. Rows are never deleted.
create or replace function public.guard_revision() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then raise exception 'revisions are never deleted'; end if;
  if new.story_id is distinct from old.story_id or new.edition_id is distinct from old.edition_id or new.revision_no is distinct from old.revision_no
     or new.input_key is distinct from old.input_key or new.response_ids is distinct from old.response_ids or new.base_hash is distinct from old.base_hash
     or new.proposed_headline is distinct from old.proposed_headline or new.proposed_short_description is distinct from old.proposed_short_description
     or new.proposed_full_content is distinct from old.proposed_full_content or new.proposed_external_url is distinct from old.proposed_external_url
     or new.proposed_missing is distinct from old.proposed_missing or new.created_at is distinct from old.created_at then
    raise exception 'a proposed revision cannot be edited; make a new proposal';
  end if;
  if new.status is distinct from old.status and old.status <> 'proposed' then raise exception 'a decided revision cannot change (% -> %)', old.status, new.status; end if;
  return new;
end $$;
create trigger revisions_guard before update on public.story_revisions for each row execute function public.guard_revision();
create trigger revisions_no_delete before delete on public.story_revisions for each row execute function public.guard_revision();

-- 3b. Append-only audit of privileged dashboard actions on revisions (codes and field NAMES only, never story or reply text) ----------
create table public.admin_audit_log (
  id          uuid primary key default gen_random_uuid(),
  -- Phase 5 (M9): RESTRICT, not SET NULL. SET NULL is an UPDATE, which the append-only trigger refuses. Deactivate an admin instead of deleting them.
  admin_id    uuid references public.admin_users(id) on delete restrict,
  action      text not null check (action in ('revision_accepted','revision_discarded','revision_stale_refused')),
  edition_id  uuid references public.newsletter_editions(id) on delete restrict,
  story_id    uuid references public.newsletter_stories(id) on delete restrict,
  revision_id uuid references public.story_revisions(id) on delete restrict,
  detail      jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);
create index admin_audit_edition_idx on public.admin_audit_log (edition_id, created_at desc);
create or replace function public.guard_audit_log() returns trigger
language plpgsql set search_path = '' as $$
begin raise exception 'the audit log is append-only'; end $$;
create trigger audit_log_immutable before update or delete on public.admin_audit_log for each row execute function public.guard_audit_log();

-- 3c. Is this proposal still based on the story as it is now? (a read-only answer for the dashboard; accept_revision re-checks authoritatively)
create or replace function public.revision_is_current(p_revision uuid) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare v public.story_revisions;
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'only an admin can check a revision'; end if;
  select * into v from public.story_revisions where id = p_revision;
  if not found then return null; end if;
  return v.status = 'proposed' and public.story_content_hash(v.story_id) is not distinct from v.base_hash;
end $$;

-- 4. apply_clarification: ONE answer (service role). Re-checks everything; the application layer is only a first filter. ----------
create or replace function public.apply_clarification(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s record; dg public.slack_digests; req public.missing_content_requests; ob public.slack_outbox; ed public.newsletter_editions;
  v_channel text := p->>'channel'; v_thread text := p->>'thread_ts'; v_msg text := p->>'message_ts'; v_user text := p->>'user';
  v_ref text := p->>'ref'; v_field text := p->>'field'; v_val text := p->>'value';
  v_now timestamptz; v_story public.newsletter_stories; open_fields int; answered int;
  function_result jsonb;
begin
  -- Phase 5 (L4): a malformed 'now' is an ignored reply, not an exception (the unused message_at parse was removed).
  begin v_now := coalesce(nullif(p->>'now', '')::timestamptz, now());
  exception when others then return jsonb_build_object('result','ignored','reason','bad_timestamp'); end;
  select admin_slack_ids, newsletter_channel_id into s from public.automation_settings where id = 1;
  -- Rejections that cannot be audited (the audit table only accepts the newsletter channel).
  if v_channel is distinct from s.newsletter_channel_id or v_channel is distinct from 'C0CN3CL9Y1Z' then return jsonb_build_object('result','ignored','reason','wrong_channel'); end if;
  if v_user is null or v_user !~ '^[UW][A-Z0-9]{2,20}$' then return jsonb_build_object('result','ignored','reason','bad_user'); end if;
  if v_msg is null or v_msg !~ '^[0-9]{10}\.[0-9]{6}$' or v_thread is null or v_thread !~ '^[0-9]{10}\.[0-9]{6}$' then return jsonb_build_object('result','ignored','reason','bad_timestamp'); end if;
  if exists (select 1 from public.slack_reply_audit where channel_id = v_channel and message_ts = v_msg and item_ref is not distinct from v_ref and field is not distinct from v_field) then
    return jsonb_build_object('result','ignored','reason','already_recorded');
  end if;

  select * into dg from public.slack_digests where channel_id = v_channel and root_ts = v_thread;
  if not found then return jsonb_build_object('result','ignored','reason','not_a_digest_thread'); end if;   -- not auditable without a digest: the caller counts it

  -- Every outcome from here on is written to the audit, so a reply is only ever evaluated once.
  function_result := (
    select case
      when v_user <> all (s.admin_slack_ids) then jsonb_build_object('result','ignored','reason','unauthorised_user')
      when dg.edition_id is null then jsonb_build_object('result','ignored','reason','no_edition_yet')
      else null end);
  if function_result is null then
    select * into ed from public.newsletter_editions where id = dg.edition_id;
    if ed.slug = 'december-2026' then function_result := jsonb_build_object('result','ignored','reason','protected_edition');
    elsif ed.status in ('published','archived') then function_result := jsonb_build_object('result','ignored','reason','edition_closed');
    end if;
  end if;
  if function_result is null then
    select * into req from public.missing_content_requests where digest_id = dg.digest_id and digest_item_ref = v_ref and request_status not in ('cancelled') order by created_at desc limit 1;
    if not found then function_result := jsonb_build_object('result','ignored','reason','unknown_request');
    elsif req.request_status <> 'sent' then function_result := jsonb_build_object('result','ignored','reason','request_not_open:' || req.request_status);
    end if;
  end if;
  if function_result is null then
    select * into ob from public.slack_outbox where id = req.outbox_id;
    if not found or ob.status <> 'sent' or ob.thread_ts <> v_thread then function_result := jsonb_build_object('result','ignored','reason','request_not_announced_here');
    elsif v_msg::numeric <= ob.slack_ts::numeric then function_result := jsonb_build_object('result','ignored','reason','predates_request');
    elsif v_now > ob.sent_at + interval '14 days' then
      update public.missing_content_requests set request_status = 'expired' where id = req.id and request_status = 'sent';
      function_result := jsonb_build_object('result','ignored','reason','request_expired');
    elsif not exists (select 1 from jsonb_array_elements(req.fields_needed) f where f->>'field' = v_field) then function_result := jsonb_build_object('result','ignored','reason','field_not_requested');
    elsif v_field not in ('publisher','link','publication_date','date_or_timeframe','role_and_company') then function_result := jsonb_build_object('result','ignored','reason','dashboard_only_field');
    elsif coalesce(p->>'local_reason', '') ~ '^[a-z0-9_:]{1,40}$' then function_result := jsonb_build_object('result','ignored','reason', p->>'local_reason');   -- the application already refused the VALUE (private data, injection pattern, bad format)
    elsif v_val is null or v_val ~ '^[[:space:][:cntrl:]\u00a0\u1680\u2000-\u200f\u2028-\u202f\u205f-\u2064\u3000\ufeff]*$' or char_length(btrim(v_val)) not between 1 and 500 or v_val ~ '[<>`]' or v_val ~ '[[:cntrl:]]' then function_result := jsonb_build_object('result','ignored','reason','invalid_value');
    elsif exists (select 1 from public.request_responses where request_id = req.id and field = v_field) then function_result := jsonb_build_object('result','ignored','reason','field_already_answered');
    end if;
  end if;
  if function_result is null then
    select * into v_story from public.newsletter_stories where id = req.story_id;
    if not found or v_story.deleted_at is not null or v_story.editorial_status in ('rejected','published') then function_result := jsonb_build_object('result','ignored','reason','story_not_open'); end if;
  end if;

  if function_result is not null then
    insert into public.slack_reply_audit (channel_id, thread_ts, message_ts, slack_user_id, digest_id, outcome, reason, item_ref, field)
    values (v_channel, v_thread, v_msg, v_user, dg.digest_id, 'ignored', function_result->>'reason', left(v_ref, 20), left(v_field, 40)) on conflict do nothing;
    return function_result;
  end if;

  -- Phase 5 (L4): two concurrent deliveries of the same answer: the loser hits a unique constraint. Its partial work is rolled back and it is
  -- recorded as ignored instead of raising, so the caller does not retry or alarm.
  begin
    -- Phase 5 (M2): a blank or whitespace-only value was refused above as invalid_value; what is stored is the trimmed text.
    insert into public.request_responses (request_id, story_id, digest_id, channel_id, thread_ts, message_ts, slack_user_id, field, value)
    values (req.id, req.story_id, dg.digest_id, v_channel, v_thread, v_msg, v_user, v_field, btrim(v_val));
    insert into public.slack_reply_audit (channel_id, thread_ts, message_ts, slack_user_id, digest_id, outcome, reason, item_ref, field)
    values (v_channel, v_thread, v_msg, v_user, dg.digest_id, 'accepted', 'ok', v_ref, v_field);
  exception when unique_violation then
    insert into public.slack_reply_audit (channel_id, thread_ts, message_ts, slack_user_id, digest_id, outcome, reason, item_ref, field)
    values (v_channel, v_thread, v_msg, v_user, dg.digest_id, 'ignored', 'concurrent_duplicate', left(v_ref, 20), left(v_field, 40)) on conflict do nothing;
    return jsonb_build_object('result','ignored','reason','concurrent_duplicate');
  end;

  -- When every requested field that CAN be answered here has an answer, the request moves to 'responded' (still open for approval until an admin resolves it).
  select count(*) into open_fields from jsonb_array_elements(req.fields_needed) f
    where f->>'field' in ('publisher','link','publication_date','date_or_timeframe','role_and_company')
      and not exists (select 1 from public.request_responses r where r.request_id = req.id and r.field = f->>'field');
  if open_fields = 0 then update public.missing_content_requests set request_status = 'responded', responded_at = v_now where id = req.id; end if;
  return jsonb_build_object('result','accepted','request_id', req.id, 'story_id', req.story_id, 'all_answered', open_fields = 0);
end $$;

-- 5. Work list for the regeneration job (service role). Stories with answers not yet used by a live/decided proposal. -----------
create or replace function public.list_regeneration_work(p_limit int default 5) returns jsonb
language sql stable security definer set search_path = '' as $$
  with fresh as (
    select r.story_id, array_agg(r.id order by r.id) ids, md5(string_agg(r.id::text, ',' order by r.id)) input_key
      from public.request_responses r
      join public.missing_content_requests q on q.id = r.request_id and q.request_status in ('sent','responded')
      join public.newsletter_stories st on st.id = r.story_id and st.deleted_at is null and st.editorial_status not in ('rejected','published')
      join public.newsletter_editions e on e.id = st.edition_id and e.status not in ('published','archived') and e.slug <> 'december-2026'
     group by r.story_id
  )
  select coalesce(jsonb_agg(w order by w->>'story_id'), '[]'::jsonb) from (
    select jsonb_build_object(
      'story_id', f.story_id, 'input_key', f.input_key, 'response_ids', to_jsonb(f.ids), 'base_hash', public.story_content_hash(f.story_id),
      'revision_count', (select count(*) from public.story_revisions v where v.story_id = f.story_id and v.revision_no is not null),
      'item_ref', (select i.ref from public.digest_items i where i.story_id = f.story_id limit 1),
      'parsed', (select i.parsed from public.digest_items i where i.story_id = f.story_id limit 1),
      'answers', (select jsonb_agg(jsonb_build_object('field', r.field, 'value', r.value) order by r.field) from public.request_responses r where r.id = any (f.ids))) w
      from fresh f
     where not exists (select 1 from public.story_revisions v where v.story_id = f.story_id and v.input_key = f.input_key and v.status in ('proposed','accepted','discarded'))
       and (select count(*) from public.story_revisions v where v.story_id = f.story_id and v.input_key = f.input_key and v.status = 'failed') < 3
       and (select count(*) from public.story_revisions v where v.story_id = f.story_id and v.revision_no is not null) < 5
     order by f.story_id limit greatest(1, least(p_limit, 20))
  ) t;
$$;

-- 6. Store a proposal (service role). NEVER touches the story. -----------------------------------------------------------------
create or replace function public.create_revision_proposal(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare st public.newsletter_stories; ed public.newsletter_editions; ids uuid[]; key text; n int; rid uuid;
begin
  select * into st from public.newsletter_stories where id = (p->>'story_id')::uuid;
  if not found or st.deleted_at is not null then return jsonb_build_object('result','refused','reason','story_not_found'); end if;
  select * into ed from public.newsletter_editions where id = st.edition_id;
  if ed.slug = 'december-2026' then return jsonb_build_object('result','refused','reason','protected_edition'); end if;
  if ed.status in ('published','archived') then return jsonb_build_object('result','refused','reason','edition_closed'); end if;
  select array_agg(x::uuid order by x) into ids from jsonb_array_elements_text(p->'response_ids') x;
  if ids is null or exists (select 1 from unnest(ids) i where not exists (select 1 from public.request_responses r where r.id = i and r.story_id = st.id)) then
    return jsonb_build_object('result','refused','reason','responses_do_not_belong_to_story'); end if;
  key := md5(array_to_string(ids, ','));
  if public.story_content_hash(st.id) is distinct from p->>'base_hash' then return jsonb_build_object('result','stale','reason','story_changed_while_generating'); end if;
  if exists (select 1 from public.story_revisions where story_id = st.id and input_key = key and status in ('proposed','accepted','discarded')) then return jsonb_build_object('result','duplicate'); end if;
  select count(*) into n from public.story_revisions where story_id = st.id and revision_no is not null;
  if n >= 5 then return jsonb_build_object('result','refused','reason','revision_limit_reached'); end if;
  if coalesce(btrim(p->>'headline'), '') = '' or coalesce(p->>'headline','') ~ '[<>`]' or coalesce(p->>'short_description','') ~ '[<>`]' or coalesce(p->>'full_content','') ~ '[<>`]' then
    return jsonb_build_object('result','refused','reason','proposal_not_plain_text'); end if;
  update public.story_revisions set status = 'superseded' where story_id = st.id and status = 'proposed';   -- newer answers replace an unreviewed proposal
  insert into public.story_revisions (story_id, edition_id, revision_no, input_key, response_ids, base_hash, provider, proposed_headline, proposed_short_description, proposed_full_content,
      proposed_external_url, proposed_missing, warnings)
  values (st.id, st.edition_id, n + 1, key, ids, p->>'base_hash', left(p->>'provider', 40), p->>'headline', p->>'short_description', p->>'full_content', nullif(p->>'external_url',''),
      coalesce(p->'missing', '[]'::jsonb), coalesce(p->'warnings', '[]'::jsonb))
  returning id into rid;
  return jsonb_build_object('result','proposed','revision_id', rid, 'revision_no', n + 1);
end $$;

create or replace function public.record_revision_failure(p_story uuid, p_response_ids uuid[], p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare st public.newsletter_stories; ed public.newsletter_editions; key text; code text := case when p_code ~ '^[a-z0-9_:,.-]{1,80}$' then p_code else 'unknown' end; n int;
begin
  select * into st from public.newsletter_stories where id = p_story;
  if not found or st.deleted_at is not null then return jsonb_build_object('result','refused','reason','story_not_found'); end if;
  -- Phase 5 (L5): same edition rules as create_revision_proposal.
  select * into ed from public.newsletter_editions where id = st.edition_id;
  if ed.slug = 'december-2026' then return jsonb_build_object('result','refused','reason','protected_edition'); end if;
  if ed.status in ('published','archived') then return jsonb_build_object('result','refused','reason','edition_closed'); end if;
  if p_response_ids is null or cardinality(p_response_ids) = 0 then return jsonb_build_object('result','refused','reason','no_responses'); end if;
  select md5(string_agg(x::text, ',' order by x)) into key from unnest(p_response_ids) x;
  select count(*) into n from public.story_revisions where story_id = st.id and input_key = key and status = 'failed';
  if n >= 3 then return jsonb_build_object('result','refused','reason','too_many_failures'); end if;
  insert into public.story_revisions (story_id, edition_id, input_key, response_ids, status, failure_code) values (st.id, st.edition_id, key, p_response_ids, 'failed', code);
  return jsonb_build_object('result','recorded','failures', n + 1);
end $$;

-- 7. Human decisions (signed-in FULL admins only). ------------------------------------------------------------------------------
-- accept_revision applies ONLY the named fields. It refuses when the story changed since the proposal was made (the proposal is then
-- marked superseded and a fresh one can be generated), so an admin's later edits are never silently overwritten.
create or replace function public.accept_revision(p_revision uuid, p_fields text[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare adm uuid := public.current_admin_id(); v public.story_revisions; st public.newsletter_stories; ed public.newsletter_editions; before_ jsonb := '{}'::jsonb; f text; still_missing text[]; new_missing jsonb; proposed_val text; resolved_ids jsonb;
begin
  if auth.uid() is null or not public.is_full_admin() then raise exception 'only an admin can accept a revision'; end if;
  if p_fields is null or cardinality(p_fields) = 0 or exists (select 1 from unnest(p_fields) x where x not in ('headline','short_description','full_content','external_url')) then
    raise exception 'choose which fields to accept: headline, short_description, full_content, external_url'; end if;
  select * into v from public.story_revisions where id = p_revision for update;
  if not found then raise exception 'revision not found'; end if;
  if v.status <> 'proposed' then raise exception 'this revision is already %', v.status; end if;
  select * into st from public.newsletter_stories where id = v.story_id for update;
  select * into ed from public.newsletter_editions where id = st.edition_id;
  if ed.slug = 'december-2026' then raise exception 'the protected seed edition cannot be changed'; end if;
  if ed.status in ('published','archived') then raise exception 'published editions are read-only'; end if;
  if public.story_content_hash(st.id) is distinct from v.base_hash then
    update public.story_revisions set status = 'superseded', decision_reason = 'story changed after this proposal was made' where id = v.id;
    insert into public.admin_audit_log (admin_id, action, edition_id, story_id, revision_id, detail) values (adm, 'revision_stale_refused', st.edition_id, st.id, v.id, jsonb_build_object('revision_no', v.revision_no, 'fields', to_jsonb(p_fields)));
    return jsonb_build_object('result','stale','reason','the story was edited after this proposal was made; generate a new proposal');
  end if;
  -- M2: a chosen field with an empty proposal would ERASE the story's text, so it is refused (nothing changes, no audit row, the proposal stays open).
  foreach f in array p_fields loop
    proposed_val := case f when 'headline' then v.proposed_headline when 'short_description' then v.proposed_short_description when 'full_content' then v.proposed_full_content else v.proposed_external_url end;
    if proposed_val is null or btrim(proposed_val) = '' then raise exception 'the proposal has no text for %, so accepting it would erase the current text; untick that field', f; end if;
  end loop;
  -- M2: the gap list changes only where an ACCEPTED field can close the gap. A gap stays when the proposal still lists it, or when the field that would answer it
  -- was not accepted (link needs external_url; publisher, dates and role need the summary or the body). Consent and photo gaps are never closed here. New gaps from the proposal are added.
  select coalesce(jsonb_agg(e), '[]'::jsonb) into new_missing from (
    select m as e from jsonb_array_elements(case when jsonb_typeof(st.missing_info) = 'array' then st.missing_info else '[]'::jsonb end) m
     where (m->>'field') in (select x->>'field' from jsonb_array_elements(v.proposed_missing) x)
        or not (case when (m->>'field') = 'link' then 'external_url' = any (p_fields)
                     when (m->>'field') in ('publisher','publication_date','date_or_timeframe','role_and_company') then ('short_description' = any (p_fields) or 'full_content' = any (p_fields))
                     else false end)
    union all
    select x from jsonb_array_elements(v.proposed_missing) x
     where (x->>'field') not in (select m->>'field' from jsonb_array_elements(case when jsonb_typeof(st.missing_info) = 'array' then st.missing_info else '[]'::jsonb end) m)
  ) t;
  foreach f in array p_fields loop
    before_ := before_ || jsonb_build_object(f, to_jsonb(case f when 'headline' then st.headline when 'short_description' then st.short_description when 'full_content' then st.full_content else st.external_url end));
  end loop;
  update public.newsletter_stories set
      headline          = case when 'headline' = any (p_fields) then v.proposed_headline else headline end,
      short_description = case when 'short_description' = any (p_fields) then v.proposed_short_description else short_description end,
      full_content      = case when 'full_content' = any (p_fields) then v.proposed_full_content else full_content end,
      external_url      = case when 'external_url' = any (p_fields) then v.proposed_external_url else external_url end,
      missing_info      = new_missing
   where id = st.id;      -- the existing triggers bump content_version and withdraw any approval when the text really changed
  update public.story_revisions set status = 'accepted', decided_by = adm, decided_at = now(), applied_fields = p_fields, applied_before = before_ where id = v.id;
  select coalesce(array_agg(m->>'field'), '{}') into still_missing from jsonb_array_elements(new_missing) m;
  -- M2: a request is closed only when every field it asked for that can be answered in chat HAS an answer, no gap it asked about is still open, and it asked for nothing
  -- that only a human can verify. A partly answered request stays open (and keeps blocking approval). The audit row records which requests this acceptance closed.
  with r as (
    update public.missing_content_requests q set request_status = 'resolved', resolved_by = adm, resolved_at = now(), resolution_note = 'resolved by accepting revision ' || v.revision_no
     where q.story_id = st.id and q.request_status in ('sent','responded')
       and not exists (select 1 from jsonb_array_elements(q.fields_needed) f2 where f2->>'field' = any (still_missing))
       and not exists (select 1 from jsonb_array_elements(q.fields_needed) f3 where f3->>'field' not in ('publisher','link','publication_date','date_or_timeframe','role_and_company'))
       and not exists (select 1 from jsonb_array_elements(q.fields_needed) f4 where not exists (select 1 from public.request_responses rr where rr.request_id = q.id and rr.field = f4->>'field'))
    returning q.id)
  select coalesce(jsonb_agg(id), '[]'::jsonb) into resolved_ids from r;
  insert into public.admin_audit_log (admin_id, action, edition_id, story_id, revision_id, detail) values (adm, 'revision_accepted', st.edition_id, st.id, v.id,
    jsonb_build_object('revision_no', v.revision_no, 'fields', to_jsonb(p_fields), 'requests_resolved', resolved_ids, 'gaps_remaining', to_jsonb(still_missing)));
  return jsonb_build_object('result','accepted','revision_no', v.revision_no, 'fields', p_fields);
end $$;

create or replace function public.discard_revision(p_revision uuid, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v public.story_revisions;
begin
  if auth.uid() is null or not public.is_full_admin() then raise exception 'only an admin can discard a revision'; end if;
  select * into v from public.story_revisions where id = p_revision for update;
  if not found then raise exception 'revision not found'; end if;
  if v.status <> 'proposed' then raise exception 'this revision is already %', v.status; end if;
  update public.story_revisions set status = 'discarded', decided_by = public.current_admin_id(), decided_at = now(), decision_reason = left(nullif(btrim(p_reason), ''), 200) where id = v.id;
  insert into public.admin_audit_log (admin_id, action, edition_id, story_id, revision_id, detail) values (public.current_admin_id(), 'revision_discarded', v.edition_id, v.story_id, v.id, jsonb_build_object('revision_no', v.revision_no, 'has_reason', nullif(btrim(p_reason), '') is not null));
  return jsonb_build_object('result','discarded');
end $$;

-- 8. RLS and grants -------------------------------------------------------------------------------------------------------------
alter table public.slack_reply_audit enable row level security;
alter table public.request_responses enable row level security;
alter table public.story_revisions   enable row level security;
alter table public.admin_audit_log   enable row level security;
create policy reply_audit_admin_select on public.slack_reply_audit for select to authenticated using (public.is_admin());
create policy responses_admin_select   on public.request_responses for select to authenticated using (public.is_admin());
create policy audit_admin_select       on public.admin_audit_log for select to authenticated using (public.is_admin());
create policy revisions_admin_select   on public.story_revisions   for select to authenticated using (public.is_admin());
grant select on public.slack_reply_audit, public.request_responses, public.story_revisions, public.admin_audit_log to authenticated;
grant all on public.slack_reply_audit, public.request_responses, public.story_revisions, public.admin_audit_log to service_role;
-- Phase 5 (L2): TRUNCATE does not fire row triggers, so it would bypass the append-only / no-delete rules. The service role may not truncate these.
revoke truncate on public.slack_reply_audit, public.story_revisions, public.admin_audit_log from service_role;

revoke all on function public.apply_clarification(jsonb), public.list_regeneration_work(int), public.create_revision_proposal(jsonb),
  public.record_revision_failure(uuid, uuid[], text), public.accept_revision(uuid, text[]), public.discard_revision(uuid, text), public.guard_revision(), public.guard_audit_log(), public.revision_is_current(uuid) from public, anon, authenticated;
grant execute on function public.apply_clarification(jsonb), public.list_regeneration_work(int), public.create_revision_proposal(jsonb), public.record_revision_failure(uuid, uuid[], text) to service_role;
grant execute on function public.accept_revision(uuid, text[]), public.discard_revision(uuid, text), public.revision_is_current(uuid) to authenticated, service_role;   -- full-admin check is inside
commit;
