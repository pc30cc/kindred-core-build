-- 387 — an AI knowledge file is added within the plan's file count, counted
-- under the workspace's lock.
--
-- The upload (queueAiFileIngest, server/services/ai-agent/files/
-- fileIngestion.ts) counted the workspace's files and then wrote the new
-- one's row, in two steps: files sent at the same time were all counted
-- before the first was written. It now writes the row through
-- ai_file_source_create(), which takes a lock per workspace, counts the files
-- that are not deleted and either answers
-- {"verdict": "limit_reached", "used": n, "max": m} with nothing written, or
-- writes the row and answers {"verdict": "created", "source": <the row>}.
-- A NULL or negative limit is no limit (no lock, no count).
--
-- APPLIED BY HAND on WebYar's database BEFORE the code that calls it is
-- deployed, per CLAUDE.md "Migrations" (a dry run inside BEGIN … ROLLBACK
-- first); the code running today does not know it and keeps working. RESPOK by
-- its migrator, on push. It needs ai_data_sources only, adds one function and
-- writes no data; a second run changes nothing. No twin under
-- supabase/migrations. It opens no transaction of its own.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.ai_file_source_create(
  p_workspace_id uuid,
  p_name         text,
  p_metadata     jsonb,
  p_max_files    integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_used   integer;
  v_source jsonb;
BEGIN
  IF p_workspace_id IS NULL OR p_name IS NULL THEN
    RAISE EXCEPTION 'ai_file_source_create: a workspace and a name are required' USING ERRCODE = '22023';
  END IF;

  IF p_max_files >= 0 THEN
    -- One file at a time per workspace, so the count and the row are one step.
    -- Released with the transaction.
    PERFORM pg_advisory_xact_lock(hashtextextended('ai_file_source:' || p_workspace_id::text, 0));
    SELECT count(*)::integer
      INTO v_used
      FROM public.ai_data_sources s
     WHERE s.workspace_id = p_workspace_id
       AND s.source_type = 'file'
       AND s.status <> 'deleted';
    IF v_used >= p_max_files THEN
      RETURN jsonb_build_object('verdict', 'limit_reached', 'used', v_used, 'max', p_max_files);
    END IF;
  END IF;

  -- 'syncing' until the worker has read it: the table has no 'queued'.
  INSERT INTO public.ai_data_sources AS s (
    workspace_id, source_type, name, status, crawl_depth, max_pages, refresh_interval, metadata
  ) VALUES (
    p_workspace_id, 'file', p_name, 'syncing', 1, 1, 'manual', COALESCE(p_metadata, '{}'::jsonb)
  )
  RETURNING to_jsonb(s.*) INTO v_source;

  RETURN jsonb_build_object('verdict', 'created', 'source', v_source);
END;
$$;

REVOKE ALL ON FUNCTION public.ai_file_source_create(uuid, text, jsonb, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_file_source_create(uuid, text, jsonb, integer) TO service_role;
