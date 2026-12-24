-- 411f — a deletion retried by hand gets its automatic retries back.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app) BEFORE the deploy of
-- the code that comes with it, per CLAUDE.md "Migrations": a dry run inside
-- BEGIN … ROLLBACK first. RESPOK's migrator applies it on push. The code
-- running today works with it. A second run changes nothing.
--
-- It writes no data. retry_workspace_deletion_job() (181) and
-- retry_user_deletion_job() (183) put a failed job back in the queue and left
-- attempt_count at its limit, so the next passing error failed the job again
-- at once. They set it to 0 now. The rest is their text, unchanged.
--
-- Needs 181 and 183. No hosted twin under supabase/migrations. It opens no
-- transaction of its own and touches no archive schema or table.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.retry_workspace_deletion_job(_job_id uuid, _actor_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _job record;
BEGIN
  SELECT * INTO _job FROM public.workspace_deletion_jobs WHERE id = _job_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'job_not_found');
  END IF;
  IF _job.status != 'failed' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'job_not_failed', 'status', _job.status);
  END IF;

  UPDATE public.workspace_deletion_jobs
  SET status = 'storage_cleanup',
      attempt_count = 0,
      next_retry_at = NULL,
      locked_by = NULL,
      lease_expires_at = NULL,
      error_message = NULL,
      retried_by = _actor_user_id,
      retried_at = now()
  WHERE id = _job_id;

  RETURN jsonb_build_object('ok', true);
END;
$function$;

REVOKE ALL ON FUNCTION public.retry_workspace_deletion_job(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.retry_workspace_deletion_job(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.retry_user_deletion_job(_job_id uuid, _actor_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _job record;
BEGIN
  SELECT * INTO _job FROM public.user_deletion_jobs WHERE id = _job_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'job_not_found');
  END IF;
  IF _job.status != 'failed' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'job_not_failed', 'status', _job.status);
  END IF;
  UPDATE public.user_deletion_jobs
    SET status = 'awaiting_workspace_deletions', attempt_count = 0, next_retry_at = NULL, locked_by = NULL, lease_expires_at = NULL,
        error_message = NULL, retried_by = _actor_user_id, retried_at = now()
    WHERE id = _job_id;
  RETURN jsonb_build_object('ok', true);
END;
$function$;

REVOKE ALL ON FUNCTION public.retry_user_deletion_job(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.retry_user_deletion_job(uuid, uuid) TO service_role;
