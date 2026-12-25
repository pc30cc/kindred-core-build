-- 394b — a stored file frees the bytes it was counted with once, for deletes
-- of it that arrive together too.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), BEFORE the merge of
-- the code it comes with, per CLAUDE.md "Migrations": a dry run inside
-- BEGIN … ROLLBACK first. RESPOK's migrator applies it on push. It adds one
-- trigger with its function and writes no data; a second run changes nothing.
-- The code running before it keeps working: it looks up the size a delete
-- frees and writes it on the log row, as the code after it does.
--
-- Why: the API reads the file's latest log row and then writes the delete, in
-- two statements, so deletes of one file sent at once all read the same upload
-- and each frees its bytes. S3-type and local storage answer every one of them
-- with success. A delete's log row now keeps its file_size only while the
-- file's latest sized row is not a delete already, decided one row at a time
-- per file. The row itself is always written, and storage_bytes
-- (apply_storage_usage_log, 221, unchanged) stays the net of the log's sized
-- rows, which is how docs/STORAGE_COUNTER_ARCHITECTURE.md checks it.
--
-- A sized delete of a file the log never saw uploaded is counted as before.
--
-- Needs 239 or the hosted schema (storage_usage_logs). No hosted twin under
-- supabase/migrations, like every file since 272. It opens no transaction of
-- its own.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.storage_usage_log_free_once()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_last text;
BEGIN
  -- One delete of a file at a time, so the row read below is the latest one
  -- committed. Released with the transaction.
  PERFORM pg_advisory_xact_lock(hashtextextended('storage_free:' || NEW.workspace_id::text || ':' || NEW.file_key, 0));
  SELECT l.operation INTO v_last
    FROM public.storage_usage_logs l
   WHERE l.workspace_id = NEW.workspace_id
     AND l.file_key = NEW.file_key
     AND l.operation IN ('upload', 'delete')
     AND l.success
     AND l.file_size > 0
   ORDER BY l.created_at DESC
   LIMIT 1;
  IF v_last = 'delete' THEN
    NEW.file_size := NULL;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.storage_usage_log_free_once() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.storage_usage_log_free_once() TO service_role;

COMMENT ON FUNCTION public.storage_usage_log_free_once() IS
  'A delete''s storage_usage_logs row carries file_size only when the file''s latest sized row is not already a delete (394b).';

CREATE OR REPLACE TRIGGER trg_storage_usage_logs_free_once
  BEFORE INSERT ON public.storage_usage_logs
  FOR EACH ROW
  WHEN (NEW.operation = 'delete' AND NEW.success AND NEW.file_size > 0 AND NEW.file_key IS NOT NULL)
  EXECUTE FUNCTION public.storage_usage_log_free_once();
