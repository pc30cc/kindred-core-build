-- 317 — A phone whose session has ended is not notified any more.
--
-- mobile_push_devices keeps the phones notifications are sent to. Nothing
-- tied a row to the session it was registered with, so a phone signed out
-- from elsewhere (a password change or reset, "sign out of all other
-- sessions", one session ended in Settings → Security, a password set or an
-- account blocked by the Super Admin) kept its row enabled, and went on
-- showing customers' messages until somebody opened the app there.
--
-- Now:
--   1. mobile_push_devices.session_id (nullable, no foreign key): the session
--      the app registered with, written by POST /api/push/devices on every
--      registration. NULL: registered before this file, or by a backend that
--      does not write it yet.
--   2. push_devices_follow_sessions(), on auth_sessions: when a session is
--      revoked, or its row deleted (cleanup_expired_auth_tokens removes
--      expired ones), every enabled device of that person which no live
--      session stands behind is turned off (enabled = false,
--      disabled_reason = 'session_ended'). A device with a session_id stands
--      on that session alone. One without stands on any live app session of
--      the person that has no device of its own, so a phone still signed in
--      is never turned off for want of the link.
--      In the database because sessions are revoked from the backend and from
--      five functions (change_password_and_revoke_sessions,
--      redeem_password_reset_token, admin_set_password_and_revoke_sessions,
--      admin_set_user_block_status, …): one rule for all of them, in the
--      same transaction as the revocation.
--   3. Once, here: the enabled devices of people who have no live app session
--      at all are turned off the same way (their phones were signed out before
--      this file). The only data it writes; a handful of rows.
-- A phone that signs in again registers again and is turned back on.
--
-- Rollout: applied by hand on WebYar BEFORE the merge of the code that
-- writes the column (CLAUDE.md, Migrations), after a dry run inside BEGIN …
-- ROLLBACK; by its migrator on RESPOK, on push (until then the backend
-- registers without the column). The code running before it keeps working:
-- its rows have no session_id and follow the second half of rule 2.
-- Re-runnable: ADD COLUMN IF NOT EXISTS, CREATE OR REPLACE, triggers dropped
-- and made again, and step 3 finds nothing the triggers have not handled. It
-- opens no transaction of its own; the column and the triggers take a short
-- ACCESS EXCLUSIVE or SHARE ROW EXCLUSIVE lock, bounded by lock_timeout.

SET lock_timeout = '5s';

ALTER TABLE public.mobile_push_devices ADD COLUMN IF NOT EXISTS session_id uuid;

COMMENT ON COLUMN public.mobile_push_devices.session_id IS
  'The auth_sessions row this device registered with; NULL when unknown (before 317).';

CREATE OR REPLACE FUNCTION public.push_devices_follow_sessions()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
BEGIN
  UPDATE mobile_push_devices d
     SET enabled = false, disabled_reason = 'session_ended', updated_at = now()
   WHERE d.user_id = OLD.user_id
     AND d.enabled
     AND NOT EXISTS (
       SELECT 1 FROM auth_sessions s
        WHERE s.user_id = d.user_id
          AND s.revoked_at IS NULL
          AND s.expires_at > now()
          AND (s.absolute_expires_at IS NULL OR s.absolute_expires_at > now())
          AND (s.id = d.session_id
               OR (d.session_id IS NULL
                   AND s.client_type = 'mobile'
                   AND NOT EXISTS (SELECT 1 FROM mobile_push_devices o
                                    WHERE o.user_id = s.user_id AND o.session_id = s.id)))
     );
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.push_devices_follow_sessions() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_push_devices_follow_revoked_session ON public.auth_sessions;
CREATE TRIGGER trg_push_devices_follow_revoked_session
  AFTER UPDATE OF revoked_at ON public.auth_sessions
  FOR EACH ROW WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL)
  EXECUTE FUNCTION public.push_devices_follow_sessions();

DROP TRIGGER IF EXISTS trg_push_devices_follow_deleted_session ON public.auth_sessions;
CREATE TRIGGER trg_push_devices_follow_deleted_session
  AFTER DELETE ON public.auth_sessions
  FOR EACH ROW EXECUTE FUNCTION public.push_devices_follow_sessions();

UPDATE public.mobile_push_devices d
   SET enabled = false, disabled_reason = 'session_ended', updated_at = now()
 WHERE d.enabled
   AND d.session_id IS NULL
   AND NOT EXISTS (
     SELECT 1 FROM public.auth_sessions s
      WHERE s.user_id = d.user_id
        AND s.client_type = 'mobile'
        AND s.revoked_at IS NULL
        AND s.expires_at > now()
        AND (s.absolute_expires_at IS NULL OR s.absolute_expires_at > now())
   );
