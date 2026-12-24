-- 413b — The audit log records what no person did, too.
--
-- audit_logs.user_id is NOT NULL, so a row about something the platform or a
-- connected shop did by itself could not be written: a shop that disconnects
-- from its own side, a store claim given up because it was never proven. The
-- column is nullable from here on: NULL means nobody signed in did it.
--
-- A row that names a person keeps the id, as before, also once the person is
-- deleted (316b): _delete_user_rows clears nullable references, and since 413
-- it leaves audit_logs out of that. This file therefore refuses to run before
-- 413.
--
-- Rollout: applied by hand on WebYar BEFORE the merge, after 413 (CLAUDE.md,
-- Migrations), after a dry run inside BEGIN … ROLLBACK; by its migrator on
-- RESPOK, on push. The code running before it always names somebody, or has
-- its row refused as today; the readers already take a missing person. It
-- writes no data. The ALTER holds the table for a moment and scans nothing.
-- Re-runnable. It opens no transaction of its own.

SET lock_timeout = '5s';

DO $after$
BEGIN
  IF pg_get_functiondef('public._delete_user_rows(uuid)'::regprocedure) NOT LIKE '%''audit_logs''%' THEN
    RAISE EXCEPTION '413b: apply 413 first, or a deletion would clear who acted from the audit log';
  END IF;
END;
$after$;

ALTER TABLE public.audit_logs ALTER COLUMN user_id DROP NOT NULL;

COMMENT ON COLUMN public.audit_logs.user_id IS
  'Who acted. Kept as written when the person is deleted (316b); NULL when the platform or a connected service acted by itself (413b).';
