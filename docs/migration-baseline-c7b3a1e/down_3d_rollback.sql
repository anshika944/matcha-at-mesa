-- ROLLBACK for migration 3d only (run BEFORE any 3a/3b/3c rollback). Tested in PGlite only
-- (src/lib/db-testing/__tests__/rollback-3d.test.mjs); NOT tested on real Supabase.
-- This DESTROYS the outbox audit history and request keys. If any message was sent or is in flight it refuses to run until you
-- take a backup and confirm with:   set app.confirm_backup = 'yes';   (same session, before running this script).
-- Messages already posted to Slack cannot be unposted.
begin;
do $$ begin
  if to_regclass('public.slack_outbox') is not null
     and exists (select 1 from public.slack_outbox where status in ('sent','sending'))
     and coalesce(current_setting('app.confirm_backup', true), '') <> 'yes' then
    raise exception 'sent or in-flight outbox rows exist: take a backup, then  set app.confirm_backup = ''yes'';  and re-run';
  end if;
end $$;

drop trigger if exists settings_protected on public.automation_settings;
drop trigger if exists editions_sample_guard on public.newsletter_editions;
drop trigger if exists digests_sample_guard on public.slack_digests;

alter table public.missing_content_requests drop column if exists outbox_id, drop column if exists request_key, drop column if exists digest_item_ref;
drop table if exists public.slack_outbox;
drop function if exists public.ensure_requests(text), public.enqueue_outbox(jsonb), public.claim_outbox(int, timestamptz),
  public.mark_outbox_sent(uuid, text, timestamptz), public.mark_outbox_failed(uuid, text, boolean, int, timestamptz),
  public.guard_outbox(), public.forbid_outbox_delete(), public.guard_sample_edition(), public.guard_sample_digest(),
  public.guard_environment_data(int), public.guard_settings_protected();
alter table public.newsletter_editions drop column if exists is_sample;
alter table public.automation_settings drop column if exists environment, drop column if exists notifications_enabled;
commit;
