-- ════════════════════════════════════════════════════════════════════════════════════════
-- PROPOSED migration 3h — choose the channels from Slack (the app's Home tab) instead of fixing them in code.
--
-- STATUS: NOT APPLIED to any real database. Tested in PGlite after 1, 2, 3a, 3b, 3d, 3e, 3f, 3g (and with 3c). Requires 3g.
--
--   * Stories may be collected from 1 to 10 channels. The approval channel can never be one of them.
--   * Only an approver can change channels, through save_channels(); signed-in dashboard users cannot. Every change is logged.
--   * Changing the approval channel moves an open review: its messages are posted again in the new channel, decisions are kept,
--     and buttons in the old channel stop working.
--   * The older, switched-off paths (3d outbox, 3e typed answers) stay fixed to #newsletter-pg.
-- ════════════════════════════════════════════════════════════════════════════════════════
begin;
do $$ begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'story_revisions' and column_name = 'approval_id') then
    raise exception 'migration 3h requires 3g to be applied first'; end if;
end $$;

alter table public.automation_settings add column source_channel_ids text[] not null default '{C04RK5MMX18}';
alter table public.automation_settings add constraint settings_source_channels_valid
  check (cardinality(source_channel_ids) between 1 and 10 and array_position(source_channel_ids, null) is null and array_to_string(source_channel_ids, ',') ~ '^[CG][A-Z0-9]{6,20}(,[CG][A-Z0-9]{6,20})*$');
alter table public.automation_settings add constraint settings_never_post_in_a_source
  check (newsletter_channel_id is null or not (newsletter_channel_id = any (source_channel_ids)));

-- As in 3f, with the new column protected too.
create or replace function public.guard_settings_protected() returns trigger
language plpgsql set search_path = '' as $$
declare n jsonb := to_jsonb(new); o jsonb := to_jsonb(old); k text;
begin
  if current_user in ('authenticated', 'anon') then
    foreach k in array array['environment','admin_slack_ids','newsletter_channel_id','source_channel_ids','request_channel_id','approval_channel_id'] loop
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

-- Review messages may be recorded only for the channel that is configured now.
alter table public.slack_cards drop constraint if exists slack_cards_channel_id_check;
alter function public.record_card(jsonb) rename to record_card_base;
create function public.record_card(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p->>'channel' is distinct from (select newsletter_channel_id from public.automation_settings where id = 1) then raise exception 'not the approval channel'; end if;
  if p->>'kind' = 'root' then                                    -- the final approval looks the digest up by channel and thread
    update public.slack_digests set channel_id = p->>'channel' where edition_id = (p->>'target')::uuid and header->>'generated_by' = 'app';
  end if;
  perform public.record_card_base(p);
end $$;

create function public.channel_settings() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('sources', to_jsonb(source_channel_ids), 'review', newsletter_channel_id, 'live', enabled and notifications_enabled, 'collect_day', collect_day)
    from public.automation_settings where id = 1;
$$;

create function public.save_channels(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.automation_settings; src text[]; rev text := p->>'review'; moved boolean;
begin
  select * into s from public.automation_settings where id = 1 for update;
  if p->>'user' is null or not (p->>'user' = any (s.admin_slack_ids)) then return jsonb_build_object('result','refused','reason','unauthorised_user'); end if;
  select array_agg(distinct x order by x) into src from jsonb_array_elements_text(p->'sources') x;
  if coalesce(cardinality(src), 0) = 0 then return jsonb_build_object('result','refused','reason','no_source'); end if;
  if cardinality(src) > 10 then return jsonb_build_object('result','refused','reason','too_many'); end if;
  if rev is null or rev !~ '^[CG][A-Z0-9]{6,20}$' or exists (select 1 from unnest(src) x where x !~ '^[CG][A-Z0-9]{6,20}$') then return jsonb_build_object('result','refused','reason','bad_channel'); end if;
  if rev = any (src) then return jsonb_build_object('result','refused','reason','same_channel'); end if;
  moved := rev is distinct from s.newsletter_channel_id;
  update public.automation_settings set source_channel_ids = src, newsletter_channel_id = rev where id = 1;
  if moved then                                                  -- forgetting the old messages makes the next run post them in the new channel
    delete from public.slack_cards where channel_id <> rev;
  end if;
  insert into public.automation_logs (workflow_type, status, metadata) values ('channel_settings', 'succeeded',
    jsonb_build_object('by', p->>'user', 'before', jsonb_build_object('sources', s.source_channel_ids, 'review', s.newsletter_channel_id), 'after', jsonb_build_object('sources', src, 'review', rev)));
  return jsonb_build_object('result','saved','moved', moved);
end $$;

revoke all on function public.record_card(jsonb), public.record_card_base(jsonb), public.channel_settings(), public.save_channels(jsonb) from public, anon, authenticated;
grant execute on function public.record_card(jsonb), public.channel_settings(), public.save_channels(jsonb) to service_role;
commit;
