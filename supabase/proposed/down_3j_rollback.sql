-- ROLLBACK for migration 3j only (run AFTER the 3k rollback and BEFORE the 3g rollback). Tested in PGlite only.
-- DESTROYS the list of refused decisions. Consent records (3f and 3g) are not touched. If any refused decision exists it refuses to run until you take a backup and confirm with:
--     set app.confirm_backup = 'yes';   (same session, before running this script).
begin;
do $$ begin
  if exists (select 1 from public.slack_refused_decisions)
     and coalesce(current_setting('app.confirm_backup', true), '') <> 'yes' then
    raise exception 'refused decisions exist: take a backup, then  set app.confirm_backup = ''yes'';  and re-run';
  end if;
end $$;
drop function public.apply_review_click(jsonb), public.record_card(jsonb), public.review_state(), public.known_sources(text[]), public.collect_state(), public.pending_digests(),
  public.create_drafts(jsonb), public.edition_blockers(uuid), public.apply_slack_decision(text,text,text,text,text,text,timestamptz,timestamptz), public.items_to_draft(uuid);
alter function public.create_drafts_base(jsonb) rename to create_drafts;
alter function public.edition_blockers_base(uuid) rename to edition_blockers;
alter function public.apply_slack_decision_base(text,text,text,text,text,text,timestamptz,timestamptz) rename to apply_slack_decision;
grant execute on function public.create_drafts(jsonb), public.edition_blockers(uuid), public.apply_slack_decision(text,text,text,text,text,text,timestamptz,timestamptz) to service_role;
grant execute on function public.edition_blockers(uuid) to authenticated;
drop table public.slack_cards, public.slack_refused_decisions;
drop index if exists public.digests_one_app_collection;
alter table public.digest_items drop column if exists attempts;
alter table public.automation_settings drop column if exists collect_day;
commit;
