-- 411 — a restore drill can be recorded.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app) BEFORE the deploy of
-- the code that comes with it, per CLAUDE.md "Migrations": a dry run inside
-- BEGIN … ROLLBACK first. RESPOK's migrator applies it on push. It writes no
-- data: it only replaces one function, and a second run replaces it with
-- itself. The code running today works with it.
--
-- backup_reject_credentials() (239) is the trigger that keeps credentials out
-- of backup_runs and backup_restore_drills. It read NEW.destination and
-- NEW.metadata before looking at which table fired it, and
-- backup_restore_drills has neither column, so every insert there failed and
-- no drill was ever recorded. Each table's own columns are read now. The
-- checks, search_path and grants are those of 239.
--
-- Needs 239. No hosted twin under supabase/migrations. It opens no
-- transaction of its own and touches no archive schema or table.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.backup_reject_credentials()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  blob text;
BEGIN
  IF TG_TABLE_NAME = 'backup_restore_drills' THEN
    blob := coalesce(NEW.notes, '') || ' ' || coalesce(NEW.findings::text, '');
  ELSE
    blob := coalesce(NEW.destination, '') || ' ' || coalesce(NEW.metadata::text, '');
  END IF;
  IF blob ~* '(://[^/[:space:]]*:[^/@[:space:]]+@)'
     OR blob ~* '(password|passwd|secret_access_key|aws_secret|private_key|service_role_key)[[:space:]]*[:=]'
     OR blob ~* 'AKIA[0-9A-Z]{16}'
  THEN
    RAISE EXCEPTION 'backup_metadata_contains_credentials';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.backup_reject_credentials() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.backup_reject_credentials() TO service_role;
