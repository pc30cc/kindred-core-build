-- 416c — SEO audit: a crawl whose job has ended is not left open.
--
-- A crawl is a row beside its background job, and an open row (queued,
-- running, processing) takes the website's place and one of the workspace's.
-- When the worker was stopped during every attempt of a crawl, the queue gave
-- the job up and the crawl stayed at 'running', so the website could not be
-- audited again. The worker now closes the run of a job that is given up, and
-- cancelling closes such a crawl too (server/services/jobs/queue.ts,
-- worker/seo-crawler, server/services/seo/crawlService.ts); this closes the
-- crawls that are open already, as 390b did for the paid lookups. The lookups
-- are looked at once more, for those left since.
--
-- WRITES DATA, in these seven tables only: rows still open although their own
-- job is completed, failed or cancelled become 'failed' (error_category
-- 'internal_error', no message: the page shows its own text). A worker stores
-- a result before it ends the job, so nothing that still runs matches. Nothing
-- is deleted. The same statement again finds nothing, and may be run again
-- after the worker (Seo-Crawler) carries the new code.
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
    'seo_crawls', 'seo_backlink_scans', 'seo_keyword_research_runs', 'seo_performance_audits',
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
      RAISE NOTICE '416c: % open run(s) of an ended job closed in %', n, t;
    END IF;
  END LOOP;
END $close$;

RESET lock_timeout;
