-- READ-ONLY. Run right after migration 3c. Both rows must show ok = true.
select 'request_channel_id and approval_channel_id are gone' as check, not exists (select 1 from information_schema.columns where table_schema='public' and table_name='automation_settings' and column_name in ('request_channel_id','approval_channel_id')) as ok
union all select 'settings row intact', (select count(*) from public.automation_settings where id=1) = 1;
