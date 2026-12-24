-- 433 — what a purge does with the tables of the visitor's reply email.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app) BEFORE the deploy of
-- the code that comes with it, per CLAUDE.md "Migrations": a dry run inside
-- BEGIN … ROLLBACK first. RESPOK's migrator applies it on push. It writes no
-- data, and a second run changes nothing.
--
-- Every table of `public` is named in one of 331's four lists. The two of 310
-- came at the same time as 331 and are in none of them, so Super Admin →
-- Database → "Delete the data" would keep both:
--
--   visitor_reply_notices   goes with the conversations it is about;
--   visitor_email_optouts   stays, like email_suppressions: a person asked for
--                           no more mail, and that outlives the data. It goes
--                           with the workspaces ('full').
--
-- Each is added to the list as it stands, where there is one and it does not
-- have it. Needs 310 and 331. No hosted twin under supabase/migrations. It
-- opens no transaction of its own and touches no archive schema or table.

SET lock_timeout = '5s';

DO $purge$
DECLARE
  v_tables text[];
BEGIN
  IF to_regprocedure('public.admin_reset_operational_tables()') IS NULL
     OR to_regprocedure('public.admin_reset_settings_tables()') IS NULL THEN
    RETURN;
  END IF;

  EXECUTE 'SELECT public.admin_reset_operational_tables()' INTO v_tables;
  IF NOT ('visitor_reply_notices' = ANY (v_tables)) THEN
    EXECUTE format(
      'CREATE OR REPLACE FUNCTION public.admin_reset_operational_tables() RETURNS text[]
       LANGUAGE sql IMMUTABLE SET search_path = public AS $list$ SELECT %L::text[] $list$',
      array_append(v_tables, 'visitor_reply_notices'));
  END IF;

  EXECUTE 'SELECT public.admin_reset_settings_tables()' INTO v_tables;
  IF NOT ('visitor_email_optouts' = ANY (v_tables)) THEN
    EXECUTE format(
      'CREATE OR REPLACE FUNCTION public.admin_reset_settings_tables() RETURNS text[]
       LANGUAGE sql IMMUTABLE SET search_path = public AS $list$ SELECT %L::text[] $list$',
      array_append(v_tables, 'visitor_email_optouts'));
  END IF;
END $purge$;

RESET lock_timeout;
