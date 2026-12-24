-- 416e — SEO: a run ends with its job.
--
-- Every SEO run (audit, backlink scan, keyword lookup, performance audit, the
-- three Site Explorer lookups) is a row beside a background job, and an open
-- row takes one of the workspace's places. The worker ends the job first and
-- closes the row in a second statement, so a worker stopped between the two,
-- a second write that failed, or a worker that runs older code left the row
-- open with nothing to close it.
--
-- A trigger on background_jobs now closes the row in the same step that ends
-- the job, whoever ends it: a cancelled job's run is 'cancelled', any other
-- run still open is 'failed', with the job's own error. What the worker or the
-- server closed before is not touched, and what they write after finds nothing
-- open. A job queued again is not over and its run waits with it.
--
-- It adds one function and one trigger and writes no data: the runs that are
-- open already beside an ended job are closed by 416c. Safe to run twice.
--
-- Needs nothing; after 416c by its number. The running code does not depend on
-- it and works with it. Applied by hand on WebYar's database (CLAUDE.md,
-- "Migrations": a dry run inside BEGIN … ROLLBACK first); RESPOK by its
-- migrator, on push. No twin under supabase/migrations (none since 272). It
-- opens no transaction of its own.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.seo_run_ends_with_its_job()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_table text := CASE NEW.job_type
    WHEN 'seo_crawl'                    THEN 'seo_crawls'
    WHEN 'seo_backlink_scan'            THEN 'seo_backlink_scans'
    WHEN 'seo_keyword_research'         THEN 'seo_keyword_research_runs'
    WHEN 'seo_performance_audit'        THEN 'seo_performance_audits'
    WHEN 'seo_explorer_backlink_scan'   THEN 'seo_explorer_backlink_scans'
    WHEN 'seo_explorer_keyword_scan'    THEN 'seo_explorer_keyword_scans'
    WHEN 'seo_explorer_competitor_scan' THEN 'seo_explorer_competitor_scans'
  END;
  -- A job the queue gave up (its workers were stopped at every attempt), and
  -- one completed beside an open run, failed on our side: the page puts
  -- 'internal_error' in words of its own and shows any other message as it is.
  v_error text := CASE
    WHEN NEW.status = 'cancelled' THEN NULL
    WHEN NEW.status = 'completed' OR NEW.error_message = 'max_attempts_exceeded' THEN 'internal_error'
    ELSE COALESCE(NEW.error_category, 'internal_error')
  END;
BEGIN
  IF v_table IS NULL THEN
    RETURN NULL;
  END IF;
  EXECUTE format($sql$
    UPDATE public.%I
       SET status = CASE WHEN $2 = 'cancelled' THEN 'cancelled' ELSE 'failed' END,
           error_category = COALESCE($3, error_category),
           error_message = COALESCE($4, error_message),
           finished_at = COALESCE(finished_at, now())
     WHERE job_id = $1
       AND status IN ('queued', 'running', 'processing')
  $sql$, v_table) USING NEW.id, NEW.status, v_error, CASE WHEN NEW.status = 'failed' THEN NEW.error_message END;
  RETURN NULL;
END;
$function$;

COMMENT ON FUNCTION public.seo_run_ends_with_its_job() IS
  'Trigger of background_jobs: an SEO run still open when its job ends is closed with it. Migration 416e.';

DROP TRIGGER IF EXISTS background_jobs_seo_run_ends_t ON public.background_jobs;
CREATE TRIGGER background_jobs_seo_run_ends_t
  AFTER UPDATE OF status ON public.background_jobs
  FOR EACH ROW
  WHEN (NEW.status IN ('completed', 'failed', 'cancelled') AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.seo_run_ends_with_its_job();

-- Only the trigger runs it.
DO $acl$
DECLARE
  r text;
BEGIN
  REVOKE ALL ON FUNCTION public.seo_run_ends_with_its_job() FROM PUBLIC;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION public.seo_run_ends_with_its_job() FROM %I', r);
    END IF;
  END LOOP;
END $acl$;

RESET lock_timeout;
