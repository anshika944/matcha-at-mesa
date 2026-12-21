-- READ-ONLY pre-flight for migrations 3a/3b/3c. Run in the Supabase SQL editor BEFORE applying anything. Changes nothing.
-- Every "expect" line must hold. If one does not, stop and report it.

-- 1. The singleton settings row and both channel rows must exist.        expect: 1 | 2
select count(*) as settings_rows from public.automation_settings where id = 1;
select count(*) as channel_rows from public.slack_channels where slack_channel_id in ('C04RK5MMX18','C0CN3CL9Y1Z');

-- 2. 3c only: the two columns must be empty.                            expect: 0
select count(*) as columns_with_values from public.automation_settings where request_channel_id is not null or approval_channel_id is not null;

-- 3. 3a creates a UNIQUE index on (edition_id, dedupe_key).             expect: 0 rows
select edition_id, dedupe_key, count(*) from public.newsletter_stories where dedupe_key is not null group by 1, 2 having count(*) > 1;

-- 4. The December 2026 seed edition, which must stay untouched.         expect: 1 row, status 'draft' (live state verified 2026-12-16), 10 stories
select slug, status, content_hash_probe.n as stories
from public.newsletter_editions e
cross join lateral (select count(*) n from public.newsletter_stories s where s.edition_id = e.id) content_hash_probe
where e.slug = 'december-2026';

-- 5. 3a replaces the approved/published CHECK. Existing rows must satisfy the new one.   expect: 0
select count(*) as would_violate from public.newsletter_editions
where status in ('approved','published') and not (approved_at is not null and approved_by is not null);

-- 6. Names that 3a/3b create must not already exist.                    expect: 0 rows
select tgname from pg_trigger where not tgisinternal and tgname in ('approvals_guard','stories_lock','stories_bump_ins','stories_bump_del','stories_bump_upd','sections_bump','editions_content_edit');
select tablename from pg_tables where schemaname = 'public' and tablename in ('slack_digests','digest_items','digest_item_sources','approval_invalidations','publish_events');

-- 7. Current approver/admin state (informational).                      expect: no admin rows yet, or rows you recognise
select name, role, slack_user_id from public.admin_users order by created_at;

-- 8. 3a drops the old approved/published CHECK by matching its text. It must match exactly ONE constraint.   expect: exactly 1 row
select conname, pg_get_constraintdef(oid) as definition from pg_constraint
where conrelid = 'public.newsletter_editions'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%approved_by IS NOT NULL%';
