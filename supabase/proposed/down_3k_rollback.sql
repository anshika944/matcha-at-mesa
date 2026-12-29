-- ROLLBACK for migration 3k only (run BEFORE the 3j rollback). Tested in PGlite only. Destroys nothing: rewrites already made stay in the
-- stories and in story_revisions, so the added columns and the wider "accepted" rule stay too (3j works with them).
begin;
drop function public.review_state(), public.refine_work(uuid), public.apply_rewrite(jsonb), public.record_rewrite_failure(uuid, text);
alter function public.review_state_base() rename to review_state;
grant execute on function public.review_state() to service_role;
drop trigger approvals_story_hash on public.story_approvals;
drop trigger sources_author_name on public.content_sources;
drop function public.approval_story_hash(), public.source_author_name();
commit;
