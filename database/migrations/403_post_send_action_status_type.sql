-- 403 — "Send & wait" and "Send & resolve" move the conversation in one step.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), per CLAUDE.md
-- "Migrations": a dry run inside BEGIN … ROLLBACK first. RESPOK's migrator
-- applies it on push. It writes no data: it only replaces one function, and a
-- second run replaces it with itself. The code running before it already calls
-- the function, and works with or without this file.
--
-- conversation_apply_post_send_action() (070) sets the conversation's status
-- after an operator's reply, under a row lock, unless the customer has written
-- again since. It assigned its text argument to conversations.status, which is
-- the enum conversation_status, so every call that got as far as the UPDATE
-- ended in a type error, and the backend took its fallback, two steps with a
-- gap in between (server/services/conversationPostSend.ts).
--
-- This is 070's function, verbatim, with that one value cast. The signature,
-- the lock, the guards, SECURITY DEFINER, SET search_path and EXECUTE
-- (service_role only) are unchanged.
--
-- Needs 070 (the function it replaces). No hosted twin under
-- supabase/migrations. It opens no transaction of its own.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.conversation_apply_post_send_action(p_workspace_id uuid, p_conversation_id uuid, p_target_status text, p_allowed_from text[], p_after_message_id uuid)
 RETURNS TABLE(changed boolean, new_status text, changed_at timestamp with time zone, blocked_reason text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_status text;
  v_after_created timestamptz;
  v_newer boolean;
  v_now timestamptz := now();
BEGIN
  SELECT c.status INTO v_status
  FROM public.conversations c
  WHERE c.id = p_conversation_id AND c.workspace_id = p_workspace_id
  FOR UPDATE;

  IF v_status IS NULL THEN
    RETURN QUERY SELECT false, NULL::text, NULL::timestamptz, 'not_found'::text;
    RETURN;
  END IF;

  IF NOT (v_status = ANY (p_allowed_from)) THEN
    RETURN QUERY SELECT false, v_status, NULL::timestamptz, 'status_conflict'::text;
    RETURN;
  END IF;

  IF p_after_message_id IS NOT NULL THEN
    SELECT m.created_at INTO v_after_created
    FROM public.conversation_messages m
    WHERE m.id = p_after_message_id;

    IF v_after_created IS NOT NULL THEN
      SELECT EXISTS (
        SELECT 1 FROM public.conversation_messages m
        WHERE m.conversation_id = p_conversation_id
          AND m.sender_type = 'contact'
          AND (m.created_at, m.id) > (v_after_created, p_after_message_id)
      ) INTO v_newer;

      IF v_newer THEN
        -- The ball is back in the agent's court: never park/resolve.
        RETURN QUERY SELECT false, v_status, NULL::timestamptz, 'customer_replied'::text;
        RETURN;
      END IF;
    END IF;
  END IF;

  UPDATE public.conversations c
  SET status = p_target_status::public.conversation_status, updated_at = v_now
  WHERE c.id = p_conversation_id AND c.workspace_id = p_workspace_id;

  RETURN QUERY SELECT true, p_target_status, v_now, NULL::text;
END;
$function$;

DO $acl$
DECLARE
  f text := 'public.conversation_apply_post_send_action(uuid, uuid, text, text[], uuid)';
BEGIN
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', f);
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM authenticated', f);
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END IF;
END $acl$;

RESET lock_timeout;
