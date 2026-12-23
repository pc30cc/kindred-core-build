-- 317c — A person who deletes their own account has their files deleted too.
--
-- delete_own_account (316) deletes the account's rows. Their files, everything
-- under users/<id>/ in storage (the profile photo, the exports of their data),
-- were left where they were, on the public CDN for the photo, and with the
-- profile the only record of them was gone.
--
-- A Super Admin's deletion already removes them: the deletion worker
-- (server/services/userDeletion/worker.ts) walks every place they can be in,
-- with retries, and evicts the CDN's copies. delete_own_account now leaves the
-- same worker a job, in the same transaction as the rows, so the files are
-- remembered exactly when the account is gone:
--
--   - `purging_user`, the worker's last step: a person who may delete
--     themselves owns no workspace, so the steps before it have nothing to do;
--   - requested_by = user_id says who asked, which only this function writes
--     (enqueue_user_deletion refuses it). The address is not kept;
--   - an upload of theirs that is still running holds a write lease, which goes
--     with the account: the job starts once that lease has ended, plus the ten
--     minutes writerLease.ts gives a write after it;
--   - a deletion a Super Admin asked for before keeps its own job, which finds
--     the rows gone and removes the same files.
--
-- Nothing else changes: the same refusals, the same rows, the same answer.
--
-- Rollout: applied by hand on WebYar BEFORE the merge, after 316 (CLAUDE.md,
-- Migrations), after a dry run inside BEGIN … ROLLBACK; by its migrator on
-- RESPOK, on push. No code running before it calls the function, and the
-- worker that runs today completes such a job as well. It writes no data: it
-- replaces one function. Server-only: SECURITY DEFINER, search_path pinned,
-- service_role only. Re-runnable. It opens no transaction of its own.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.delete_own_account(_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _uploads_end timestamptz;
  _rows jsonb;
BEGIN
  -- Held to the end: a workspace created for them, or handed to them, waits.
  PERFORM 1 FROM profiles WHERE id = _user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'user_not_found');
  END IF;
  IF EXISTS (SELECT 1 FROM workspaces WHERE owner_id = _user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'owns_workspaces');
  END IF;
  IF EXISTS (SELECT 1 FROM user_roles WHERE user_id = _user_id AND role = 'admin')
     AND NOT EXISTS (SELECT 1 FROM user_roles WHERE user_id <> _user_id AND role = 'admin') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'last_platform_admin');
  END IF;

  SELECT max(lease_expires_at) + interval '10 minutes' INTO _uploads_end
    FROM owner_write_leases WHERE owner_kind = 'user' AND owner_id = _user_id;

  _rows := _delete_user_rows(_user_id);

  -- Their files, for the deletion worker.
  INSERT INTO user_deletion_jobs (user_id, requested_by, status, next_retry_at)
  VALUES (_user_id, _user_id, 'purging_user', _uploads_end)
  ON CONFLICT DO NOTHING;

  RETURN jsonb_build_object('ok', true) || _rows;
END;
$function$;

REVOKE ALL ON FUNCTION public.delete_own_account(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_own_account(uuid) TO service_role;

DO $verify$
BEGIN
  IF has_function_privilege('anon', 'public.delete_own_account(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.delete_own_account(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.delete_own_account(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION '317c: delete_own_account is not service_role-only';
  END IF;
END;
$verify$;
