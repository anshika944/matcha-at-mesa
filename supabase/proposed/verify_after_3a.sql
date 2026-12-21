-- READ-ONLY. Run in the Supabase SQL editor right after migration 3a. Every row must show ok = true.
select 'five new tables exist' as check, (select count(*) from pg_tables where schemaname='public' and tablename in ('slack_digests','digest_items','digest_item_sources','approval_invalidations','publish_events')) = 5 as ok
union all select 'new tables have RLS on', (select count(*) from pg_class where relnamespace='public'::regnamespace and relname in ('slack_digests','digest_items','digest_item_sources','approval_invalidations','publish_events') and relrowsecurity) = 5
union all select 'ingest/create_drafts/apply_slack_decision exist', (select count(*) from pg_proc where pronamespace='public'::regnamespace and proname in ('ingest_digest','create_drafts','apply_slack_decision','edition_blockers','has_valid_edition_approval','guard_approval_insert')) = 6
union all select 'anon and authenticated CANNOT execute the three service-role functions',
  not exists (select 1 from pg_proc p where p.pronamespace='public'::regnamespace and p.proname in ('ingest_digest','create_drafts','apply_slack_decision')
              and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')))
union all select 'service_role CAN execute them', (select bool_and(has_function_privilege('service_role', p.oid, 'execute')) from pg_proc p where p.pronamespace='public'::regnamespace and p.proname in ('ingest_digest','create_drafts','apply_slack_decision'))
union all select 'anon cannot execute the two helper functions', not exists (select 1 from pg_proc p where p.pronamespace='public'::regnamespace and p.proname in ('edition_blockers','has_valid_edition_approval') and has_function_privilege('anon', p.oid, 'execute'))
union all select 'approvals_guard trigger present', exists (select 1 from pg_trigger where tgname='approvals_guard' and not tgisinternal)
union all select 'anon has no privileges on digest tables', not exists (select 1 from information_schema.role_table_grants where grantee='anon' and table_schema='public' and table_name in ('slack_digests','digest_items','digest_item_sources','approval_invalidations','publish_events'))
union all select '#general_mesa_squad marked connector_digest', (select access_method = 'connector_digest' from public.slack_channels where slack_channel_id='C04RK5MMX18')
union all select '#newsletter-pg stays bot_api', (select access_method = 'bot_api' from public.slack_channels where slack_channel_id='C0CN3CL9Y1Z')
union all select 'settings: newsletter channel and both approvers', (select newsletter_channel_id = 'C0CN3CL9Y1Z' and admin_slack_ids @> array['U0B2DH0MZ2A','U0C3CJ4NT52'] and cardinality(admin_slack_ids) = 2 from public.automation_settings where id=1)
union all select 'editions got content_version (existing rows = 1)', not exists (select 1 from public.newsletter_editions where content_version is distinct from 1)
union all select 'no digest rows yet (nothing ingested)', (select count(*) from public.slack_digests) = 0
union all select 'old approval CHECK is gone; only the new identity CHECK remains', (select count(*) from pg_constraint where conrelid='public.newsletter_editions'::regclass and contype='c' and pg_get_constraintdef(oid) like '%approved_by IS NOT NULL%' and pg_get_constraintdef(oid) not like '%approved_via_slack_user%') = 0 and exists (select 1 from pg_constraint where conname='editions_approval_identity_check')
union all select 'December 2026 still present with 10 stories', (select count(*) from public.newsletter_stories s join public.newsletter_editions e on e.id=s.edition_id where e.slug='december-2026') = 10;
-- Then, outside SQL: node scripts/verify-december-readonly.mjs 304ab5484aaf853a   (must print no MISMATCH)
