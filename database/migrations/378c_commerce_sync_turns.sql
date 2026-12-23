-- 378c — a catalogue sync that goes back to the queue goes behind the ones
-- waiting there.
--
-- commerce_claim_sync_job() (148) hands the commerce sync worker its next job,
-- the oldest by created_at. A catalogue is read in runs of twenty pages, and a
-- job with pages left returns to the queue with the created_at it was made
-- with: the worker, which runs one job at a time, was handed the same job again
-- until its whole catalogue was read, and every other shop waited for that.
--
-- The rule now: the job that has waited longest since it was last served goes
-- first. updated_at is that time: a job gets it when it is made, and every
-- claim moves it. A first sync therefore keeps its place in the order the jobs
-- were made in, and a long one takes its turns between the others.
--
-- The function is 148's, verbatim, but for that ORDER BY: same signature, same
-- result, SECURITY DEFINER, search_path, and EXECUTE for service_role only.
--
-- APPLIED BY HAND on WebYar's database before the merge (CLAUDE.md,
-- "Migrations": a dry run inside BEGIN ... ROLLBACK first); RESPOK by its
-- migrator, on push. The worker before and after this release calls it the
-- same way, so the order does not matter. It writes no data, adds no index
-- (the queue holds one active job per shop), locks no table, opens no
-- transaction of its own and touches no archive schema or table. Re-runnable: a
-- second run replaces the function with itself. No twin under
-- supabase/migrations (none since 272).

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.commerce_claim_sync_job(p_worker_id text, p_lease_seconds integer DEFAULT 300)
 RETURNS SETOF commerce_sync_jobs
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_job_id uuid;
BEGIN
  SELECT id INTO v_job_id
  FROM public.commerce_sync_jobs
  WHERE (status = 'queued') OR (status = 'running' AND leased_until < now())
  -- (378c) the longest since it was made or last claimed.
  ORDER BY updated_at ASC, created_at ASC
  FOR UPDATE SKIP LOCKED
  LIMIT 1;

  IF v_job_id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  UPDATE public.commerce_sync_jobs
  SET status = 'running',
      leased_by = p_worker_id,
      leased_until = now() + make_interval(secs => p_lease_seconds),
      attempts = attempts + 1,
      updated_at = now()
  WHERE id = v_job_id
  RETURNING *;
END;
$function$;

REVOKE ALL ON FUNCTION public.commerce_claim_sync_job(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commerce_claim_sync_job(text, integer) TO service_role;

RESET lock_timeout;
