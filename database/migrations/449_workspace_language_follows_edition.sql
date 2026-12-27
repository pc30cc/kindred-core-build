-- 449 — A workspace's language follows the edition.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), per CLAUDE.md
-- "Migrations": a dry run inside BEGIN … ROLLBACK first. RESPOK's migrator
-- applies it on push and changes nothing there. It needs no code: the code
-- running today works with it. A second run changes nothing.
--
-- workspaces.default_locale, panel_locale and widget_locale defaulted to a
-- fixed 'en' since 001, and nothing sets them when a workspace is made, so
-- every WebYar workspace was stored as English. In the Iranian edition they
-- are Persian now: for new workspaces (the columns' default) and for the
-- existing ones (no screen lets a customer choose them, so none is a
-- choice). Every other region mode keeps 'en', as before.
--
-- The App Review demo's seed (411g) writes 'en' for its own workspace on each
-- run; that stays.

SET lock_timeout = '5s';

-- SECURITY DEFINER: the default is computed for whoever inserts the row, and
-- it tells nothing but a language.
CREATE OR REPLACE FUNCTION public.workspace_default_language()
 RETURNS text
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE WHEN public.platform_edition() = 'iran' THEN 'fa' ELSE 'en' END;
$function$;

REVOKE ALL ON FUNCTION public.workspace_default_language() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.workspace_default_language() TO authenticated, service_role;

ALTER TABLE public.workspaces
  ALTER COLUMN default_locale SET DEFAULT public.workspace_default_language(),
  ALTER COLUMN panel_locale SET DEFAULT public.workspace_default_language(),
  ALTER COLUMN widget_locale SET DEFAULT public.workspace_default_language();

UPDATE public.workspaces
   SET default_locale = 'fa', panel_locale = 'fa', widget_locale = 'fa'
 WHERE public.workspace_default_language() = 'fa'
   AND (default_locale, panel_locale, widget_locale) IS DISTINCT FROM ('fa', 'fa', 'fa');
