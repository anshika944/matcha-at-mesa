-- Migration 3i (PROPOSED, NOT APPLIED): final approval and publication from a verified Slack button.
-- Needs 3a to 3h. Adds an append-only record of every button click and two service-role functions:
--   apply_slack_button(p)       records an approval only when ALL of these hold: the click came from the newsletter channel, the clicking Slack user is
--                               one of the two approvers AND has an admin account, the message is a SENT approval_request, the draft version in that
--                               message is still the latest, the edition has no blockers (consent, photo clearance, sources, requests, stories), no
--                               valid approval exists, and approvals are switched on in the database. Every click, accepted or refused, is recorded once.
--   publish_slack_approved(id)  publishes the approved edition once, with the same checks as publish_edition(), for an approval made by this path.
-- Nothing here lets a client or an unverified message approve: both functions are service role only, and the app calls them only after it has
-- verified Slack's request signature.
begin;

create table public.slack_interactions (
  id           uuid primary key default gen_random_uuid(),
  trigger_id   text not null unique check (char_length(trigger_id) between 1 and 200),
  slack_user_id text not null check (char_length(slack_user_id) between 1 and 40),
  channel_id   text check (channel_id is null or char_length(channel_id) <= 40),
  message_ts   text check (message_ts is null or message_ts ~ '^[0-9]{10}\.[0-9]{6}$'),
  outbox_id    uuid references public.slack_outbox(id) on delete restrict,
  edition_id   uuid references public.newsletter_editions(id) on delete restrict,
  content_version int,
  action       text not null check (action in ('approve_edition')),
  result       text not null check (result in ('approved', 'refused', 'duplicate')),
  reason       text check (reason is null or reason ~ '^[a-z0-9_]{1,60}$'),
  approval_id  uuid references public.story_approvals(id) on delete restrict,
  created_at   timestamptz not null default now(),
  constraint interaction_reason_matches check ((result = 'approved') = (reason is null))
);
create or replace function public.guard_slack_interactions() returns trigger
language plpgsql set search_path = '' as $$
begin raise exception 'slack interaction records are append-only'; end $$;
create trigger slack_interactions_immutable before update or delete on public.slack_interactions for each row execute function public.guard_slack_interactions();
alter table public.slack_interactions enable row level security;
create policy slack_interactions_admin_select on public.slack_interactions for select to authenticated using (public.is_admin());
revoke all on public.slack_interactions from public, anon, authenticated, service_role;
grant select on public.slack_interactions to authenticated, service_role;

create or replace function public.apply_slack_button(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s record; o public.slack_outbox; dg public.slack_digests; ed public.newsletter_editions; adm public.admin_users; prior public.slack_interactions;
  trig text := p->>'trigger_id'; usr text := left(p->>'user', 40); ch text := p->>'channel'; mts text := p->>'message_ts';
  oid uuid; ver int; aid uuid; why text; res text := 'refused';
begin
  if trig is null or usr is null or char_length(trig) > 200 then raise exception 'trigger_id and user are required'; end if;
  -- A repeated delivery of the same click (Slack retries) returns the first outcome and changes nothing.
  select * into prior from public.slack_interactions where trigger_id = trig;
  if found then return jsonb_build_object('result', prior.result, 'reason', prior.reason, 'replayed', true, 'approval_id', prior.approval_id, 'edition_id', prior.edition_id); end if;

  select admin_slack_ids, newsletter_channel_id, approvals_enabled, approval_expiry_hours into s from public.automation_settings where id = 1;
  <<chk>>
  loop
    if ch is distinct from s.newsletter_channel_id then why := 'wrong_channel'; exit chk; end if;
    if usr is null or not (usr = any (s.admin_slack_ids)) then why := 'not_an_approver'; exit chk; end if;
    select * into adm from public.admin_users where slack_user_id = usr and role = 'admin';
    if not found then why := 'no_admin_account'; exit chk; end if;
    if s.approvals_enabled is not true then why := 'approvals_disabled'; exit chk; end if;
    if coalesce(p->>'outbox_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then why := 'unknown_message'; exit chk; end if;
    oid := (p->>'outbox_id')::uuid;
    select * into o from public.slack_outbox where id = oid and kind = 'approval_request' and status = 'sent' and channel_id = ch and slack_ts is not distinct from mts;
    if not found then why := 'unknown_message'; exit chk; end if;
    ver := (regexp_match(o.dedupe_key, ':v([0-9]+)$'))[1]::int;
    if ver is null or (p ? 'version' and (p->>'version') is distinct from ver::text) then why := 'version_mismatch'; exit chk; end if;
    select * into dg from public.slack_digests where digest_id = o.digest_id;
    if not found or dg.edition_id is null then why := 'unknown_message'; exit chk; end if;
    select * into ed from public.newsletter_editions where id = dg.edition_id for update;
    if p ? 'edition_id' and (p->>'edition_id') is distinct from ed.id::text then why := 'edition_mismatch'; exit chk; end if;
    if exists (select 1 from public.protected_editions pe where pe.slug = ed.slug) then why := 'protected_edition'; exit chk; end if;
    if ed.content_version is distinct from ver then why := 'stale_version'; exit chk; end if;
    if public.has_valid_edition_approval(ed.id) then res := 'duplicate'; why := 'already_approved'; exit chk; end if;
    if exists (select 1 from public.story_approvals a where a.slack_channel_id = ch and a.slack_message_ts = mts) then why := 'message_already_used'; exit chk; end if;
    if ed.status not in ('draft_generated', 'content_ready', 'awaiting_admin_approval', 'changes_requested', 'approved') then why := 'edition_not_in_review'; exit chk; end if;
    if cardinality(public.edition_blockers(ed.id)) > 0 then why := 'blocked'; exit chk; end if;
    exit chk;
  end loop chk;

  if why is not null then
    insert into public.slack_interactions (trigger_id, slack_user_id, channel_id, message_ts, outbox_id, edition_id, content_version, action, result, reason)
    values (trig, usr, left(ch, 40), case when mts ~ '^[0-9]{10}\.[0-9]{6}$' then mts end, o.id, ed.id, ver, 'approve_edition', res, why);
    return jsonb_build_object('result', res, 'reason', why, 'edition_id', ed.id);
  end if;

  insert into public.story_approvals (edition_id, admin_id, action, channel, slack_message_ts, slack_user_id, slack_channel_id, slack_thread_ts, digest_id, content_version, expires_at)
  values (ed.id, adm.id, 'approved', 'slack', mts, usr, ch, dg.root_ts, dg.digest_id, ed.content_version, now() + make_interval(hours => s.approval_expiry_hours))
  returning id into aid;
  update public.newsletter_editions set status = 'approved', approved_via_slack_user = usr, approved_by = adm.id, approved_at = now() where id = ed.id;
  insert into public.slack_interactions (trigger_id, slack_user_id, channel_id, message_ts, outbox_id, edition_id, content_version, action, result, approval_id)
  values (trig, usr, ch, mts, o.id, ed.id, ed.content_version, 'approve_edition', 'approved', aid);
  return jsonb_build_object('result', 'approved', 'approval_id', aid, 'edition_id', ed.id, 'slug', ed.slug, 'content_version', ed.content_version);
end $$;

create or replace function public.publish_slack_approved(p_approval uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare a public.story_approvals; e public.newsletter_editions; adm public.admin_users; prev uuid; g record;
begin
  select * into a from public.story_approvals where id = p_approval;
  if not found or a.channel <> 'slack' or a.action <> 'approved' or a.story_id is not null then raise exception 'this is not a Slack edition approval'; end if;
  select * into e from public.newsletter_editions where id = a.edition_id for update;
  if e.status = 'published' then return jsonb_build_object('result', 'already_published', 'edition_id', e.id, 'slug', e.slug); end if;
  if exists (select 1 from public.protected_editions pe where pe.slug = e.slug) then raise exception 'the protected seed edition cannot be published'; end if;
  if e.status <> 'approved' then raise exception 'edition must be approved before it can be published (current status: %)', e.status; end if;
  if a.content_version is distinct from e.content_version or not public.has_valid_edition_approval(e.id) then raise exception 'the approval is missing, expired or no longer matches the current content'; end if;
  select publishing_enabled into g from public.automation_settings where id = 1;
  if g.publishing_enabled is not true then return jsonb_build_object('result', 'publishing_disabled', 'edition_id', e.id, 'slug', e.slug); end if;
  select * into adm from public.admin_users where slack_user_id = a.slack_user_id and role = 'admin';
  if not found then raise exception 'the approver has no admin account'; end if;
  select id into prev from public.newsletter_editions where status = 'published' and id <> e.id order by published_at desc limit 1;
  perform set_config('app.publishing', 'on', true);
  insert into public.publish_events (edition_id, action, admin_id, previous_edition_id, content_version, note)
    values (e.id, 'publish', adm.id, prev, e.content_version, 'slack approval ' || a.id::text);
  update public.newsletter_editions set status = 'published' where id = e.id;
  perform set_config('app.publishing', 'off', true);
  return jsonb_build_object('result', 'published', 'edition_id', e.id, 'slug', e.slug);
end $$;

revoke all on function public.apply_slack_button(jsonb), public.publish_slack_approved(uuid), public.guard_slack_interactions() from public, anon, authenticated;
grant execute on function public.apply_slack_button(jsonb), public.publish_slack_approved(uuid) to service_role;
commit;
