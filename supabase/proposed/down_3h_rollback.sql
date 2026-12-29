-- ROLLBACK for migration 3h only (run BEFORE the 3g rollback). Tested in PGlite only.
-- Without 3h the channels are fixed again, so it refuses to run while other channels are chosen: set them back on the app's Home tab first.
-- guard_settings_protected() keeps its 3h body: it works without 3h.
begin;
do $$ begin
  if not exists (select 1 from public.automation_settings where id = 1 and newsletter_channel_id = 'C0CN3CL9Y1Z' and source_channel_ids = '{C04RK5MMX18}') then
    raise exception 'other channels are chosen: set #general_mesa_squad and #newsletter-pg back first'; end if;
end $$;
drop function public.record_card(jsonb), public.channel_settings(), public.save_channels(jsonb);
alter function public.record_card_base(jsonb) rename to record_card;
grant execute on function public.record_card(jsonb) to service_role;
alter table public.slack_cards add constraint slack_cards_channel_id_check check (channel_id = 'C0CN3CL9Y1Z');
alter table public.automation_settings drop constraint settings_never_post_in_a_source, drop constraint settings_source_channels_valid, drop column source_channel_ids;
commit;
