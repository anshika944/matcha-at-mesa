-- ROLLBACK for migration 3e only (run BEFORE the 3d rollback). Tested in PGlite only (src/lib/db-testing/__tests__/clarify-db.test.mjs); NOT tested on real Supabase.
-- This DESTROYS recorded answers, the reply audit and every revision proposal. If any exist it refuses to run until you take a backup and confirm with:
--     set app.confirm_backup = 'yes';   (same session, before running this script).
-- Stories that already took an accepted revision keep their text (that change lives in newsletter_stories).
begin;
do $$ begin
  if (to_regclass('public.request_responses') is not null and exists (select 1 from public.request_responses))
     or (to_regclass('public.story_revisions') is not null and exists (select 1 from public.story_revisions))
     or (to_regclass('public.slack_reply_audit') is not null and exists (select 1 from public.slack_reply_audit))
     or (to_regclass('public.admin_audit_log') is not null and exists (select 1 from public.admin_audit_log)) then
    if coalesce(current_setting('app.confirm_backup', true), '') <> 'yes' then
      raise exception 'answers, audit rows or revisions exist: take a backup, then  set app.confirm_backup = ''yes'';  and re-run';
    end if;
  end if;
end $$;
drop table if exists public.admin_audit_log;
drop table if exists public.story_revisions;
drop table if exists public.request_responses;
drop table if exists public.slack_reply_audit;
drop function if exists public.apply_clarification(jsonb), public.list_regeneration_work(int), public.create_revision_proposal(jsonb),
  public.record_revision_failure(uuid, uuid[], text), public.accept_revision(uuid, text[]), public.discard_revision(uuid, text), public.guard_revision(), public.guard_audit_log(), public.revision_is_current(uuid), public.story_content_hash(uuid);
commit;
