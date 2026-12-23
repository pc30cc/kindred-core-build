-- 390b — SEO: a run whose job has ended is not left open.
--
-- A backlink scan, keyword lookup, performance audit or Site Explorer lookup
-- is a row beside its background job, and an open row (queued, running,
-- processing) takes one of the workspace's places. A Site Explorer keyword
-- lookup whose totals could not be stored had its job completed and its row
-- left at 'running', so the workspace, with one place by default, could start
-- no Site Explorer lookup again. The workers now close the row in every case
-- (server/services/seo/runResults.ts), and cancelling closes such a row too;
-- this closes the ones that are open already.
--
-- WRITES DATA, in these six tables only: rows still open although their own
-- job is completed, failed or cancelled become 'failed' (error_category
-- 'internal_error', no message: the page shows its own text). A worker stores
-- a result before it ends the job, so nothing that still runs matches. Nothing
-- is deleted. The same statement again finds nothing, and may be run again
-- after the worker (Seo-Crawler) carries the new code, for a lookup made
-- between the two. seo_crawls is not touched here.
--
-- Applied by hand on WebYar's database (CLAUDE.md, "Migrations": a dry run
-- inside BEGIN … ROLLBACK first, whose notices give the counts); the running
-- code does not depend on it. RESPOK by its migrator, on push. No twin under
-- supabase/migrations (none since 272). It opens no transaction of its own.

SET lock_timeout = '5s';

DO $close$
DECLARE
  t text;
  n bigint;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'seo_backlink_scans', 'seo_keyword_research_runs', 'seo_performance_audits',
    'seo_explorer_backlink_scans', 'seo_explorer_keyword_scans', 'seo_explorer_competitor_scans'
  ] LOOP
    EXECUTE format($sql$
      UPDATE public.%I r
         SET status = 'failed',
             error_category = 'internal_error',
             finished_at = COALESCE(r.finished_at, now())
        FROM public.background_jobs j
       WHERE j.id = r.job_id
         AND j.status IN ('completed', 'failed', 'cancelled')
         AND r.status IN ('queued', 'running', 'processing')
    $sql$, t);
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n > 0 THEN
      RAISE NOTICE '390b: % open run(s) of an ended job closed in %', n, t;
    END IF;
  END LOOP;
END $close$;

RESET lock_timeout;
