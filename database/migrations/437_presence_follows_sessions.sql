-- 437 — Somebody who signed out is not online any more.
--
-- operator_presence_live holds who has the panel or an app open: every beat
-- stamps its source (a panel tab, an app) in `sources` (282b), and an
-- operator counts as connected for five minutes after the last one. A
-- session that ended left its stamps there, so new chats could still be
-- given to somebody who had just signed out.
--
-- The backend now writes the session beside the source, `<source>.<session
-- id>`. presence_follows_sessions(), on auth_sessions: when a session is
-- revoked, or its row deleted, the stamps written under it end at once, in
-- every workspace, through 282b's own operator_presence_leave(). What another
-- session of the same person stamped (another device, another browser) stays
-- and keeps them online; the last one gone takes the lease with it.
--     In the database for 317's and 413c's reason: sessions are ended by the
--     backend and by several functions (a password change or reset, a blocked
--     or deleted account), and one rule covers them in the same transaction.
--     It covers a tab closed right after signing out, the apps, and panels
--     from before this file.
--
-- Rollout: applied by hand on WebYar BEFORE the merge of the code that writes
-- the session (CLAUDE.md, Migrations), after a dry run inside BEGIN …
-- ROLLBACK; by its migrator on RESPOK, on push. Either order is safe: a stamp
-- without a session, and one whose trigger is not there yet, expires after
-- five minutes as before. It writes no data. Re-runnable: CREATE OR REPLACE,
-- triggers dropped and made again. It opens no transaction of its own; the
-- triggers take a short SHARE ROW EXCLUSIVE lock, bounded by lock_timeout.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.presence_follows_sessions()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
DECLARE
  v record;
BEGIN
  FOR v IN
    SELECT l.workspace_id, k.source
      FROM operator_presence_live l
     CROSS JOIN LATERAL jsonb_object_keys(
             CASE WHEN jsonb_typeof(l.sources) = 'object' THEN l.sources ELSE '{}'::jsonb END) AS k(source)
     WHERE l.user_id = OLD.user_id
       AND right(k.source, 37) = '.' || OLD.id::text
     ORDER BY l.workspace_id  -- two sessions ending together lock in one order
  LOOP
    -- 300000 ms: PRESENCE_LIVENESS_MS (operatorPresenceSource.ts).
    PERFORM operator_presence_leave(v.workspace_id, OLD.user_id, v.source, now(), 300000);
  END LOOP;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.presence_follows_sessions() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_presence_follows_revoked_session ON public.auth_sessions;
CREATE TRIGGER trg_presence_follows_revoked_session
  AFTER UPDATE OF revoked_at ON public.auth_sessions
  FOR EACH ROW WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL)
  EXECUTE FUNCTION public.presence_follows_sessions();

DROP TRIGGER IF EXISTS trg_presence_follows_deleted_session ON public.auth_sessions;
CREATE TRIGGER trg_presence_follows_deleted_session
  AFTER DELETE ON public.auth_sessions
  FOR EACH ROW EXECUTE FUNCTION public.presence_follows_sessions();
