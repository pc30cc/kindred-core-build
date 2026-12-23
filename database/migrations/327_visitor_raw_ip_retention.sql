-- 327 — the raw visitor IP is removed after its retention period.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), BEFORE the merge of
-- the code that calls it, per CLAUDE.md "Migrations": a dry run inside BEGIN
-- … ROLLBACK first. RESPOK's migrator applies it on push. It only adds a
-- function: it writes no data and removes nothing when it runs, and a second
-- run replaces the function with itself.
--
-- Why: a workspace may choose to keep its visitors' raw IP
-- (widget_settings.store_raw_ip, off by default), and Super Admin → Map & Geo
-- → "Raw IP retention (days)" (app_runtime_config.map_geo_settings,
-- geo.raw_ip_retention_days, 7 unless changed) says for how long. Nothing
-- applied that period. The backend now does, four times a day
-- (server/services/geo/rawIpRetention.ts), through this function.
--
-- visitor_raw_ip_clear_expired(p_retention_days, p_batch) clears, at most
-- p_batch rows of each, the raw IP kept
--   - on a visitor session last seen before the period (visitor_sessions.
--     ip_raw becomes NULL),
--   - on the contact a widget visitor became, created before it
--     (contacts.metadata loses first_ip),
--   - on the record of that merge (identity_merges.metadata loses ip),
-- and answers how many rows of each it changed, so the caller can go on until
-- none is left. Only the raw address goes: the rows, the salted ip_hash, the
-- country and city already resolved, and updated_at stay as they are. A row
-- another transaction holds is left for the next call (SKIP LOCKED). A period
-- that is NULL or outside 0..365 is refused (22023) and nothing is cleared.
--
-- Reads: the partial index idx_visitor_sessions_geo_warm (ip_raw IS NOT NULL)
-- serves the sessions; contacts and identity_merges are scanned, which a run
-- a few times a day affords. No new index.
--
-- SECURITY DEFINER, search_path pinned, EXECUTE for service_role only. It
-- touches no archive schema or table.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.visitor_raw_ip_clear_expired(
  p_retention_days integer,
  p_batch integer DEFAULT 1000
)
RETURNS TABLE (sessions integer, contacts integer, merges integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_cutoff timestamptz;
  v_batch  integer := least(greatest(coalesce(p_batch, 1000), 1), 5000);
BEGIN
  IF p_retention_days IS NULL OR p_retention_days NOT BETWEEN 0 AND 365 THEN
    RAISE EXCEPTION 'retention_days_out_of_range' USING ERRCODE = '22023';
  END IF;
  v_cutoff := now() - make_interval(days => p_retention_days);

  WITH due AS (
    SELECT s.id
      FROM public.visitor_sessions s
     WHERE s.ip_raw IS NOT NULL
       AND s.last_seen_at < v_cutoff
     LIMIT v_batch
       FOR UPDATE SKIP LOCKED
  )
  UPDATE public.visitor_sessions s
     SET ip_raw = NULL
    FROM due
   WHERE s.id = due.id;
  GET DIAGNOSTICS sessions = ROW_COUNT;

  WITH due AS (
    SELECT c.id
      FROM public.contacts c
     WHERE c.metadata ->> 'first_ip' IS NOT NULL
       AND c.created_at < v_cutoff
     LIMIT v_batch
       FOR UPDATE SKIP LOCKED
  )
  UPDATE public.contacts c
     SET metadata = c.metadata - 'first_ip'
    FROM due
   WHERE c.id = due.id;
  GET DIAGNOSTICS contacts = ROW_COUNT;

  WITH due AS (
    SELECT m.id
      FROM public.identity_merges m
     WHERE m.metadata ->> 'ip' IS NOT NULL
       AND m.merged_at < v_cutoff
     LIMIT v_batch
       FOR UPDATE SKIP LOCKED
  )
  UPDATE public.identity_merges m
     SET metadata = m.metadata - 'ip'
    FROM due
   WHERE m.id = due.id;
  GET DIAGNOSTICS merges = ROW_COUNT;

  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.visitor_raw_ip_clear_expired(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.visitor_raw_ip_clear_expired(integer, integer) TO service_role;

COMMENT ON FUNCTION public.visitor_raw_ip_clear_expired(integer, integer) IS
  'Clears raw visitor IPs older than the platform''s retention period, one batch per call (migration 327; Super Admin → Map & Geo).';
