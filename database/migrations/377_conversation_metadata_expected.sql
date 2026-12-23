-- 377: a conversation's state is written only while it still reads as it did
--
-- `patch_conversation_metadata(id, workspace, patch)` (057) merges in one
-- statement, but the decision behind the patch was made on a row read before
-- it: an operator who took the chat in between had the AI's state written
-- over theirs. This adds the same function with a fourth argument,
-- `p_expected`: the values the caller decided on. The row is locked, compared
-- and only then patched; when any of them has changed nothing is written and
-- NULL is returned, and the caller reads the row again and decides again
-- (server/services/ai-agent/handoffState.ts).
--
-- `p_expected` is a flat object of texts and nulls. `assigned_to` and
-- `status` are the conversation's columns, every other key is a metadata key,
-- compared as text (`metadata->>key`), absent and null being the same.
--
-- The three-argument function is unchanged and keeps its callers, so the code
-- that runs today works before and after this file. The new code falls back
-- to it while this one is not there yet.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app) before the code that
-- calls it is deployed, per CLAUDE.md "Migrations": a dry run inside
-- BEGIN … ROLLBACK first. RESPOK's migrator applies it on push. It writes no
-- data; a second run changes nothing.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.patch_conversation_metadata(
  p_conversation_id uuid,
  p_workspace_id    uuid,
  p_patch           jsonb,
  p_expected        jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_row  public.conversations%ROWTYPE;
  v_meta jsonb;
  v_key  text;
  v_now  text;
BEGIN
  IF p_conversation_id IS NULL OR p_workspace_id IS NULL THEN RETURN NULL; END IF;

  SELECT * INTO v_row
    FROM public.conversations
   WHERE id = p_conversation_id
     AND workspace_id = p_workspace_id
     FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  FOR v_key IN SELECT jsonb_object_keys(COALESCE(p_expected, '{}'::jsonb)) LOOP
    v_now := CASE v_key
      WHEN 'assigned_to' THEN v_row.assigned_to::text
      WHEN 'status'      THEN v_row.status::text
      ELSE v_row.metadata ->> v_key
    END;
    IF v_now IS DISTINCT FROM (p_expected ->> v_key) THEN RETURN NULL; END IF;
  END LOOP;

  UPDATE public.conversations
     SET metadata = COALESCE(metadata, '{}'::jsonb) || COALESCE(p_patch, '{}'::jsonb),
         updated_at = now()
   WHERE id = v_row.id
  RETURNING metadata INTO v_meta;
  RETURN v_meta;
END;
$$;

COMMENT ON FUNCTION public.patch_conversation_metadata(uuid, uuid, jsonb, jsonb) IS
  'Patches a conversation''s metadata only while the row still reads as p_expected; NULL when it does not. Server-only.';

REVOKE ALL ON FUNCTION public.patch_conversation_metadata(uuid, uuid, jsonb, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.patch_conversation_metadata(uuid, uuid, jsonb, jsonb) FROM anon;
REVOKE ALL ON FUNCTION public.patch_conversation_metadata(uuid, uuid, jsonb, jsonb) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.patch_conversation_metadata(uuid, uuid, jsonb, jsonb) TO service_role;
