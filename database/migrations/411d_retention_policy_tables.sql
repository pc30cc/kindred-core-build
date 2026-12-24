-- 411d — two seeded retention policies name what exists.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), per CLAUDE.md
-- "Migrations": a dry run inside BEGIN … ROLLBACK first. RESPOK's migrator
-- applies it on push. The code running today works with it. A second run
-- changes nothing.
--
-- It writes two rows of data_retention_policies (settings, not customers'
-- data):
--   1. business_metrics_hourly: its time column is bucket_hour, not
--      created_at, so every run and every preview of the policy failed.
--   2. workspace_health_snapshots: 251 dropped the table, so the policy
--      points at nothing. The row goes, only while the table is absent, and
--      with it the log of its runs, which can only have failed since.
--
-- Needs 169 and 251. No hosted twin under supabase/migrations. It opens no
-- transaction of its own and touches no archive schema or table.

SET lock_timeout = '5s';

UPDATE public.data_retention_policies
SET timestamp_column = 'bucket_hour', updated_at = now()
WHERE policy_key = 'business_metrics_hourly'
  AND table_name = 'business_metrics_hourly'
  AND timestamp_column = 'created_at';

DELETE FROM public.data_retention_policies
WHERE policy_key = 'workspace_health_snapshots'
  AND to_regclass('public.workspace_health_snapshots') IS NULL;
