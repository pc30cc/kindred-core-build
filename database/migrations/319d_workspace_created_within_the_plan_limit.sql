-- 319d — a workspace is created within the plan's limit, counted under the
-- account's lock.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app) BEFORE the deploy of
-- the code that calls create_workspace_within_limit(), per CLAUDE.md
-- "Migrations": a dry run inside BEGIN … ROLLBACK first. RESPOK's migrator
-- applies it on push. It only adds a function and writes no data; a second
-- run changes nothing. The code running today does not call it.
--
-- POST /api/workspaces compared the account's workspaces with its plan's
-- max_workspaces and created the new one in a later, separate step, so
-- requests sent together were all measured against the same count. The new
-- workspace is now written through create_workspace_within_limit(), as calls
-- are through call_session_create() (302): under the account's lock it counts
-- the account's workspaces and either answers
-- {"verdict": "limit_reached", "used": n, "max": m} with nothing written, or
-- creates the workspace (create_workspace_atomic, unchanged) and answers
-- {"verdict": "created", "workspace_id": <id>}. A NULL or negative limit is no
-- limit (no lock, no count). The limit itself is the server's to resolve.
--
-- Someone who is not a member of the account is refused before the count, with
-- the words of create_workspace_atomic.
--
-- The caller's profile is locked before the account:
-- provision_account_on_signup() locks the profile first too, then writes rows
-- that need the account, so the two wait for each other in one order.
--
-- Needs 151. No hosted twin under supabase/migrations. It opens no
-- transaction of its own and touches no archive schema or table.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.create_workspace_within_limit(
  _account_id     uuid,
  _name           text,
  _user_id        uuid,
  _max_workspaces integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _used integer;
BEGIN
  IF NOT public.is_account_member(_account_id, _user_id) THEN
    RAISE EXCEPTION 'Not an account member';
  END IF;

  IF _max_workspaces IS NOT NULL AND _max_workspaces >= 0 THEN
    -- One creation at a time per account, so the count and the row written
    -- are one step. Released with the transaction.
    PERFORM 1 FROM public.profiles WHERE id = _user_id FOR NO KEY UPDATE;
    PERFORM 1 FROM public.accounts WHERE id = _account_id FOR NO KEY UPDATE;
    SELECT count(*)::integer INTO _used
    FROM public.workspaces w
    WHERE w.account_id = _account_id;
    IF _used >= _max_workspaces THEN
      RETURN jsonb_build_object('verdict', 'limit_reached', 'used', _used, 'max', _max_workspaces);
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'verdict', 'created',
    'workspace_id', public.create_workspace_atomic(_account_id, _name, '', _user_id)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.create_workspace_within_limit(uuid, text, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_workspace_within_limit(uuid, text, uuid, integer) TO service_role;
