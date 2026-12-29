-- Rolls back migration 3i. Refuses while any button click is recorded unless a backup is confirmed:  set app.confirm_backup = 'yes';
-- Approvals made through the button stay in story_approvals (they are valid history); only the new table and functions go.
begin;
do $$
declare n int;
begin
  select count(*) into n from public.slack_interactions;
  if n > 0 and coalesce(current_setting('app.confirm_backup', true), '') <> 'yes' then
    raise exception 'rollback 3i would lose % recorded button clicks. Take a backup, then: set app.confirm_backup = ''yes'';', n;
  end if;
  if n > 0 then
    create table public.rollback_3i_interactions_backup as select * from public.slack_interactions;
  end if;
end $$;
drop function if exists public.apply_slack_button(jsonb);
drop function if exists public.publish_slack_approved(uuid);
alter table public.slack_interactions disable trigger slack_interactions_immutable;
drop table public.slack_interactions;
drop function if exists public.guard_slack_interactions();
commit;
