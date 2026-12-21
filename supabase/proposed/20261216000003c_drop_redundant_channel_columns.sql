-- ════════════════════════════════════════════════════════════════════════════════════════
-- PROPOSED migration 3c — DESTRUCTIVE (small): drop two redundant columns.
--
-- request_channel_id and approval_channel_id were created for a two-channel design that was never used. Missing-content
-- requests and approvals are now tied to the #newsletter-pg digest thread (automation_settings.newsletter_channel_id,
-- story_approvals.slack_thread_ts, missing_content_requests.digest_id). Both columns were verified NULL on the live project
-- in an earlier phase; re-check before applying:
--   select request_channel_id, approval_channel_id from public.automation_settings;   -- expect two NULLs
--
-- STATUS: NOT APPLIED. Kept separate from 3a so you can approve it on its own.
-- ════════════════════════════════════════════════════════════════════════════════════════
begin;   -- all-or-nothing: any error rolls the whole migration back
do $$ begin
  if exists (select 1 from public.automation_settings where request_channel_id is not null or approval_channel_id is not null) then
    raise exception 'refusing to drop: one of the columns holds a value';
  end if;
end $$;
alter table public.automation_settings drop column if exists request_channel_id, drop column if exists approval_channel_id;
commit;
