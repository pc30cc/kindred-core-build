-- 443b — the platform always keeps a Super Admin who can sign in.
--
-- Three things a Super Admin does to an account can end the last way into
-- Super Admin: taking the role, blocking the account and deleting it. Nobody
-- does them to their own account, and none of them takes the last admin; two
-- admins who do it to each other at the same moment leave one.
--
-- What this file does:
--   1. platform_admin_remains_without(user): is there another account with
--      the admin role that is not blocked and not being deleted?
--   2. admin_revoke_role(user, role, actor): new; takes a platform role from
--      an account. It answers {ok} or {ok: false, error} with
--      cannot_remove_own_admin, last_platform_admin or forbidden (the
--      actor's own role was taken a moment earlier).
--   3. admin_set_user_block_status (317's text) and enqueue_user_deletion
--      (183's text): refuse the last admin, last_platform_admin.
--   4. delete_own_account (413's text): counts the same admins as the others.
--   All four take one lock for the length of their transaction, and only when
--   the account is an admin's.
--
-- It writes no data and is safe to run twice. The code before it keeps
-- working (it does not call 2, and shows a refusal of 3 as a failed request);
-- the code after it needs 2.
--
-- Rollout: applied by hand on WebYar BEFORE the merge (CLAUDE.md,
-- Migrations), after a dry run inside BEGIN … ROLLBACK; by its migrator on
-- RESPOK, on push. It opens no transaction of its own.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.platform_admin_remains_without(_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.user_roles r
      LEFT JOIN public.user_credentials c ON c.user_id = r.user_id
     WHERE r.role = 'admin'
       AND r.user_id <> _user_id
       AND COALESCE(c.status, 'active') <> 'disabled'
       AND NOT EXISTS (
         SELECT 1 FROM public.user_deletion_jobs j
          WHERE j.user_id = r.user_id
            AND j.status IN ('collecting_workspaces', 'awaiting_workspace_deletions', 'purging_user')))
$function$;

CREATE OR REPLACE FUNCTION public.admin_revoke_role(_user_id uuid, _role app_role, _actor_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF _role = 'admin' THEN
    IF _user_id = _actor_user_id THEN
      RETURN jsonb_build_object('ok', false, 'error', 'cannot_remove_own_admin');
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('platform_admins'));
  END IF;
  -- Read inside the lock: the actor may have lost the role a moment ago.
  IF NOT public.has_role(_actor_user_id, 'admin') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden');
  END IF;
  IF _role = 'admin' AND NOT public.platform_admin_remains_without(_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'last_platform_admin');
  END IF;

  DELETE FROM public.user_roles WHERE user_id = _user_id AND role = _role;
  RETURN jsonb_build_object('ok', true, 'removed', FOUND);
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_set_user_block_status(_user_id uuid, _blocked boolean)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _revoked_count integer := 0;
BEGIN
  IF _blocked AND public.has_role(_user_id, 'admin') THEN
    PERFORM pg_advisory_xact_lock(hashtext('platform_admins'));
    IF NOT public.platform_admin_remains_without(_user_id) THEN
      RAISE EXCEPTION 'last_platform_admin';
    END IF;
  END IF;

  INSERT INTO public.user_credentials (user_id, status)
  VALUES (_user_id, CASE WHEN _blocked THEN 'disabled' ELSE 'active' END)
  ON CONFLICT (user_id) DO UPDATE
    SET status = EXCLUDED.status,
        updated_at = now();

  IF _blocked THEN
    UPDATE public.auth_sessions
    SET revoked_at = now(), revoke_reason = 'admin_action'
    WHERE user_id = _user_id
      AND revoked_at IS NULL;
    GET DIAGNOSTICS _revoked_count = ROW_COUNT;
  END IF;

  RETURN _revoked_count;
END;
$function$;

CREATE OR REPLACE FUNCTION public.enqueue_user_deletion(_user_id uuid, _actor_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _profile record;
  _existing record;
  _job record;
  _is_admin boolean;
BEGIN
  IF _user_id = _actor_user_id THEN
    RETURN jsonb_build_object('ok', false, 'error', 'cannot_delete_self');
  END IF;

  _is_admin := public.has_role(_user_id, 'admin');
  IF _is_admin THEN
    PERFORM pg_advisory_xact_lock(hashtext('platform_admins'));
  END IF;

  SELECT id, email INTO _profile FROM public.profiles WHERE id = _user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'user_not_found');
  END IF;

  SELECT * INTO _existing FROM public.user_deletion_jobs
    WHERE user_id = _user_id AND status IN ('collecting_workspaces', 'awaiting_workspace_deletions', 'purging_user')
    ORDER BY requested_at DESC LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('ok', true, 'started', false, 'job', to_jsonb(_existing));
  END IF;

  IF _is_admin AND NOT public.platform_admin_remains_without(_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'last_platform_admin');
  END IF;

  INSERT INTO public.user_deletion_jobs (user_id, user_email, requested_by)
    VALUES (_user_id, _profile.email, _actor_user_id)
    RETURNING * INTO _job;
  RETURN jsonb_build_object('ok', true, 'started', true, 'job', to_jsonb(_job));
END;
$function$;

CREATE OR REPLACE FUNCTION public.delete_own_account(_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _uploads_end timestamptz;
  _rows jsonb;
  _workspace uuid;
BEGIN
  IF public.has_role(_user_id, 'admin') THEN
    PERFORM pg_advisory_xact_lock(hashtext('platform_admins'));
  END IF;

  -- Routing takes a workspace's lock and then names an operator, so the same
  -- order here: the locks of their workspaces, then their own row.
  FOR _workspace IN SELECT m.workspace_id FROM workspace_members m WHERE m.user_id = _user_id ORDER BY 1 LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('chat_route_claim:' || _workspace::text, 0));
  END LOOP;

  -- Held to the end: a workspace created for them, or handed to them, waits.
  PERFORM 1 FROM profiles WHERE id = _user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'user_not_found');
  END IF;
  IF EXISTS (SELECT 1 FROM workspaces WHERE owner_id = _user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'owns_workspaces');
  END IF;
  IF public.has_role(_user_id, 'admin') AND NOT public.platform_admin_remains_without(_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'last_platform_admin');
  END IF;

  SELECT max(lease_expires_at) + interval '10 minutes' INTO _uploads_end
    FROM owner_write_leases WHERE owner_kind = 'user' AND owner_id = _user_id;

  UPDATE audit_logs SET ip_address = NULL WHERE user_id = _user_id AND ip_address IS NOT NULL;
  UPDATE security_events e
     SET ip_address = CASE WHEN e.user_id = _user_id THEN NULL ELSE e.ip_address END,
         user_email = NULL,
         metadata = CASE WHEN jsonb_typeof(e.metadata) = 'object' THEN e.metadata - 'email' - 'userId' ELSE e.metadata END
   WHERE e.user_id = _user_id
      OR lower(e.user_email) = (SELECT lower(p.email) FROM profiles p WHERE p.id = _user_id);

  _rows := _delete_user_rows(_user_id);

  -- Their files, for the deletion worker.
  INSERT INTO user_deletion_jobs (user_id, requested_by, status, next_retry_at)
  VALUES (_user_id, _user_id, 'purging_user', _uploads_end)
  ON CONFLICT DO NOTHING;

  RETURN jsonb_build_object('ok', true) || _rows;
END;
$function$;

REVOKE ALL ON FUNCTION public.platform_admin_remains_without(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_revoke_role(uuid, app_role, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_set_user_block_status(uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.enqueue_user_deletion(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.delete_own_account(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.platform_admin_remains_without(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_revoke_role(uuid, app_role, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_set_user_block_status(uuid, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.enqueue_user_deletion(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.delete_own_account(uuid) TO service_role;
