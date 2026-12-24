-- 413c — A "Login as user" session ends with the Super Admin's own.
--
-- "Login as user" (POST /api/auth/impersonate) makes a session of the user,
-- valid for eight hours, and parks the Super Admin's own beside it. The row
-- did not say whose it was, so when the Super Admin was blocked or deleted,
-- lost the role, changed the password or signed out elsewhere, the user's
-- session stayed for the rest of its eight hours.
--
--   1. auth_sessions.impersonator_session_id (nullable, no foreign key): the
--      Super Admin session behind it, written when it is made. NULL: somebody
--      signed in as themselves, or a session from before this file.
--   2. impersonations_follow_sessions(), on auth_sessions: when a session is
--      revoked or its row deleted, the live sessions made through it are
--      revoked (revoke_reason 'admin_action').
--   3. impersonations_follow_admin_role(), on user_roles: when somebody is no
--      longer an admin, the live sessions made through any session of theirs
--      are revoked. Their own sessions stay: they are still a user.
--      In the database for 317's reason: sessions are revoked and roles taken
--      from the backend and from several functions, and one rule covers them
--      in the same transaction.
--
-- Rollout: applied by hand on WebYar BEFORE the merge of the code that writes
-- the column (CLAUDE.md, Migrations), after a dry run inside BEGIN …
-- ROLLBACK; by its migrator on RESPOK, on push ("Login as user" answers an
-- error there until then, and nothing else is touched). The code running
-- before it never writes the column, so nothing changes for it. It writes no
-- data. auth_sessions is small: the partial index holds no row at first.
-- Re-runnable: IF NOT EXISTS, CREATE OR REPLACE, triggers dropped and made
-- again. It opens no transaction of its own; the column and the triggers take
-- a short lock, bounded by lock_timeout.

SET lock_timeout = '5s';

ALTER TABLE public.auth_sessions ADD COLUMN IF NOT EXISTS impersonator_session_id uuid;

COMMENT ON COLUMN public.auth_sessions.impersonator_session_id IS
  'The Super Admin session a "Login as user" session was made through, and ends with; NULL otherwise (413c).';

CREATE INDEX IF NOT EXISTS auth_sessions_impersonator_idx
  ON public.auth_sessions (impersonator_session_id)
  WHERE impersonator_session_id IS NOT NULL AND revoked_at IS NULL;

CREATE OR REPLACE FUNCTION public.impersonations_follow_sessions()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
BEGIN
  UPDATE auth_sessions
     SET revoked_at = now(), revoke_reason = 'admin_action'
   WHERE impersonator_session_id = OLD.id
     AND revoked_at IS NULL;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.impersonations_follow_sessions() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_impersonations_follow_revoked_session ON public.auth_sessions;
CREATE TRIGGER trg_impersonations_follow_revoked_session
  AFTER UPDATE OF revoked_at ON public.auth_sessions
  FOR EACH ROW WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL)
  EXECUTE FUNCTION public.impersonations_follow_sessions();

DROP TRIGGER IF EXISTS trg_impersonations_follow_deleted_session ON public.auth_sessions;
CREATE TRIGGER trg_impersonations_follow_deleted_session
  AFTER DELETE ON public.auth_sessions
  FOR EACH ROW EXECUTE FUNCTION public.impersonations_follow_sessions();

CREATE OR REPLACE FUNCTION public.impersonations_follow_admin_role()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
BEGIN
  UPDATE auth_sessions s
     SET revoked_at = now(), revoke_reason = 'admin_action'
   WHERE s.impersonator_session_id IS NOT NULL
     AND s.revoked_at IS NULL
     AND s.impersonator_session_id IN (SELECT a.id FROM auth_sessions a WHERE a.user_id = OLD.user_id)
     AND NOT EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = OLD.user_id AND r.role = 'admin');
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.impersonations_follow_admin_role() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_impersonations_follow_admin_role ON public.user_roles;
CREATE TRIGGER trg_impersonations_follow_admin_role
  AFTER DELETE OR UPDATE ON public.user_roles
  FOR EACH ROW WHEN (OLD.role = 'admin')
  EXECUTE FUNCTION public.impersonations_follow_admin_role();
