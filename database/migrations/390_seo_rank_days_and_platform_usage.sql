-- 390 — SEO: the ranking trend and the Super Admin's usage figures are
-- counted over every row.
--
-- One read through the data layer returns DATABASE_MAX_ROWS rows at most
-- (1000), an explicit limit above it included. The 90-day ranking trend read
-- its checks oldest first, so a site with more than 1000 checks in the window
-- (50 daily keywords pass that in 20 days) had a chart that ended weeks ago;
-- the Super Admin's per-module figures counted workspaces and summed results
-- over the first 1000 runs. Both are sums, so the database adds them up:
--
--   seo_rank_days(workspace, website, since)
--     one row per UTC day with checks since `since`: how many checks, the
--     average position of those that found the site, how many in the top 10
--     (GET /api/seo/:workspaceId/sites/:siteId/rank-tracking/landscape,
--     server/services/seo/rankTrackingService.ts). It reads by
--     idx_seo_rank_checks_website (website_id, checked_at DESC).
--   seo_platform_usage()
--     one row per SEO module: the workspaces that ever used it, and the
--     results its completed runs brought (NULL where a module has no such
--     total). The Super Admin's provider pages
--     (server/services/seo/*AdminStats.ts).
--
-- It adds two functions, writes no data and may run twice. SECURITY INVOKER,
-- EXECUTE for service_role only (as 303).
--
-- Applied by hand on WebYar's database BEFORE the merge of the code that calls
-- them (CLAUDE.md, "Migrations": a dry run inside BEGIN … ROLLBACK first);
-- the code running until then does not know them. RESPOK by its migrator, on
-- push. No twin under supabase/migrations (none since 272).

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.seo_rank_days(
  p_workspace_id uuid,
  p_website_id   uuid,
  p_since        timestamptz
) RETURNS TABLE (
  day          date,
  checks       integer,
  avg_position numeric,
  top10        integer
)
LANGUAGE sql
STABLE
SET search_path = public
AS $fn_rank_days$
  SELECT (c.checked_at AT TIME ZONE 'UTC')::date,
         count(*)::int,
         round(avg(c.position), 1),
         (count(*) FILTER (WHERE c.position <= 10))::int
    FROM public.seo_rank_checks c
   WHERE c.workspace_id = p_workspace_id
     AND c.website_id = p_website_id
     AND c.checked_at >= p_since
   GROUP BY 1
   ORDER BY 1;
$fn_rank_days$;

COMMENT ON FUNCTION public.seo_rank_days(uuid, uuid, timestamptz) IS
  'A website''s rank checks per UTC day since p_since: checks, average position of those that found it, how many in the top 10. Rank Tracking''s landscape. Server-only. Migration 390.';

CREATE OR REPLACE FUNCTION public.seo_platform_usage()
RETURNS TABLE (
  module     text,
  workspaces integer,
  results    bigint
)
LANGUAGE sql
STABLE
SET search_path = public
AS $fn_platform_usage$
  SELECT 'backlinks'::text, count(DISTINCT s.workspace_id)::int,
         COALESCE(sum(s.total_backlinks) FILTER (WHERE s.status = 'completed'), 0)::bigint
    FROM public.seo_backlink_scans s
  UNION ALL
  SELECT 'keywords', count(DISTINCT r.workspace_id)::int,
         COALESCE(sum(r.total_keywords) FILTER (WHERE r.status = 'completed'), 0)::bigint
    FROM public.seo_keyword_research_runs r
  UNION ALL
  SELECT 'performance', count(DISTINCT a.workspace_id)::int,
         COALESCE(sum(a.pages_audited) FILTER (WHERE a.status = 'completed'), 0)::bigint
    FROM public.seo_performance_audits a
  UNION ALL
  SELECT 'rank_tracking', count(DISTINCT k.workspace_id)::int, NULL::bigint
    FROM public.seo_tracked_keywords k
  UNION ALL
  SELECT 'explorer', count(DISTINCT e.workspace_id)::int, NULL::bigint
    FROM (
      SELECT workspace_id FROM public.seo_explorer_backlink_scans
      UNION ALL
      SELECT workspace_id FROM public.seo_explorer_keyword_scans
    ) e;
$fn_platform_usage$;

COMMENT ON FUNCTION public.seo_platform_usage() IS
  'Per SEO module, across all workspaces: the workspaces that used it and the results its completed runs brought. The Super Admin''s SEO provider pages. Server-only. Migration 390.';

-- ─── Access: the backend (service_role) only ──────────────────────────────
DO $acl$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.seo_rank_days(uuid, uuid, timestamptz)',
    'public.seo_platform_usage()'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', f);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM authenticated', f);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
    END IF;
  END LOOP;
END $acl$;

RESET lock_timeout;
