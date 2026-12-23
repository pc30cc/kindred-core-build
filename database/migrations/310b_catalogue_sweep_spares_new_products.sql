-- 310b — a full catalogue sync's sweep spares what was indexed while it ran.
--
-- commerce_sweep_absent_products(connection, epoch) removes, at the end of a
-- full sync, the products the walk of the store's catalogue did not meet:
-- never stamped, or stamped before the walk began (199, 239). A product the
-- store created while the walk was running reaches the index through the
-- store's own event, after its page was read, so it carries no stamp and was
-- removed (and recorded as deleted) seconds after it was put on sale.
--
-- The rule now: a row first indexed at or after the sync's start is not the
-- sweep's to judge; the next full sync meets it or removes it. Everything
-- else is 239's function, verbatim: the same DELETE, the same record in
-- commerce_deleted_entities, the same count returned.
--
-- Same signature, SECURITY DEFINER and search_path; EXECUTE for service_role
-- only. Re-runnable (CREATE OR REPLACE); it writes no data. Its one caller
-- (server/services/commerce/sync.ts, in the commerce-sync workers) passes the
-- same arguments before and after this release, so it may be applied before or
-- after the merge.
--
-- Applied by hand on WebYar's database (CLAUDE.md, "Migrations": a dry run
-- inside BEGIN … ROLLBACK first); RESPOK by its migrator, on push. No twin
-- under supabase/migrations (none since 272). It opens no transaction of its
-- own and touches no archive schema or table.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.commerce_sweep_absent_products(p_connection_id uuid, p_sweep_epoch timestamp with time zone)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_count integer;
  v_now text := to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
BEGIN
  WITH gone AS (
    DELETE FROM public.commerce_products
     WHERE connection_id = p_connection_id
       AND (last_seen_at IS NULL OR last_seen_at < p_sweep_epoch)
       -- (310b) indexed before the sync began; a newer row is not absent.
       AND created_at < p_sweep_epoch
    RETURNING external_id
  ), recorded AS (
    INSERT INTO public.commerce_deleted_entities (connection_id, kind, external_id, entity_version)
    SELECT p_connection_id, 'product', external_id, v_now FROM gone
    ON CONFLICT (connection_id, kind, external_id) DO UPDATE
      SET entity_version = GREATEST(EXCLUDED.entity_version, public.commerce_deleted_entities.entity_version),
          deleted_at     = now()
    RETURNING 1
  )
  SELECT count(*) INTO v_count FROM recorded;

  PERFORM public.commerce_purge_expired_deletions();
  RETURN v_count;
END;
$function$;

REVOKE ALL ON FUNCTION public.commerce_sweep_absent_products(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commerce_sweep_absent_products(uuid, timestamptz) TO service_role;
