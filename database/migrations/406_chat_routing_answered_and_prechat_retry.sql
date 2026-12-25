-- 406_chat_routing_answered_and_prechat_retry.sql
--
-- Chat routing (278), two rules of the ticker's functions:
--
-- 1. The first-response timeout moves a chat only while its operator has not
--    answered. chat_routing_due() checks that when it lists the chat; a reply
--    stored between that and the move now counts too: chat_routing_release()
--    answers false and chat_route_claim(p_expected_assignee) answers
--    'assignment_changed', and the chat stays with whoever answered.
-- 2. A chat whose pre-chat wait ran out is routed until routing has an
--    outcome. chat_routing_due() moves its deadline two minutes on instead of
--    clearing it, so an attempt that failed, or that a restart cut short, is
--    made again. An assignment and a recorded wait clear the deadline, as
--    before; so does any chat that no longer waits for the form.
--
-- The bodies are the live ones (278) with those lines added. Same
-- signatures, same answers: the backend running today works with them, before
-- and after its next deploy.
--
-- Needs 278. Writes no data. Safe to run twice.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.chat_routing_due(p_limit integer DEFAULT 100)
 RETURNS TABLE(due_conversation_id uuid, due_workspace_id uuid, due_kind text, due_assignee uuid)
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 1000);
BEGIN
  -- Pre-chat deadlines that fell due. One still owed moves two minutes on,
  -- so an attempt that failed or was cut short is made again; the claim and
  -- the wait clear it. Any other is spent.
  RETURN QUERY
  WITH due AS (
    SELECT s.conversation_id
      FROM public.chat_routing_state s
     WHERE s.prechat_deadline IS NOT NULL AND s.prechat_deadline <= now()
     ORDER BY s.prechat_deadline
     LIMIT v_limit
     FOR UPDATE OF s SKIP LOCKED
  ), spent AS (
    UPDATE public.chat_routing_state s
       SET prechat_deadline = CASE
             WHEN EXISTS (
               SELECT 1 FROM public.conversations c
                WHERE c.id = s.conversation_id
                  AND c.assigned_to IS NULL
                  AND c.status IN ('open', 'pending')
                  AND c.is_spam = false
                  AND (c.metadata->>'routing_pending') = 'true'
             ) THEN now() + interval '2 minutes'
           END,
           updated_at = now()
      FROM due
     WHERE s.conversation_id = due.conversation_id
    RETURNING s.conversation_id, s.workspace_id
  )
  SELECT sp.conversation_id, sp.workspace_id, 'prechat'::text, NULL::uuid
    FROM spent sp
    JOIN public.conversations c ON c.id = sp.conversation_id
   WHERE c.assigned_to IS NULL
     AND c.status IN ('open', 'pending')
     AND c.is_spam = false
     AND (c.metadata->>'routing_pending') = 'true';

  -- Waits that are over (someone has it, or it is no longer open), and waits
  -- nothing but the ticker touched for 24 hours.
  UPDATE public.chat_routing_state s
     SET waiting_since = NULL, wait_reason = NULL, waiting_retry_at = NULL, waiting_active_at = NULL, updated_at = now()
    FROM public.conversations c
   WHERE s.waiting_since IS NOT NULL
     AND c.id = s.conversation_id
     AND (c.assigned_to IS NOT NULL OR c.status NOT IN ('open', 'pending') OR c.is_spam
          OR coalesce(s.waiting_active_at, s.waiting_since) < now() - interval '24 hours');

  RETURN QUERY
  WITH due AS (
    SELECT s.conversation_id
      FROM public.chat_routing_state s
      JOIN public.conversations c ON c.id = s.conversation_id
     WHERE s.waiting_since IS NOT NULL
       AND coalesce(s.waiting_retry_at, s.waiting_since) <= now()
       AND c.assigned_to IS NULL
       AND c.status IN ('open', 'pending')
       AND c.is_spam = false
       AND (c.metadata->>'ai_state') IS DISTINCT FROM 'ai_managed'
     ORDER BY coalesce(s.waiting_retry_at, s.waiting_since), s.waiting_since
     LIMIT v_limit
     FOR UPDATE OF s SKIP LOCKED
  ), handed AS (
    UPDATE public.chat_routing_state s
       SET waiting_retry_at = now() + CASE
             WHEN coalesce(s.waiting_active_at, s.waiting_since) > now() - interval '1 hour' THEN interval '25 seconds'
             ELSE interval '2 minutes'
           END,
           updated_at = now()
      FROM due
     WHERE s.conversation_id = due.conversation_id
    RETURNING s.conversation_id, s.workspace_id, s.waiting_since
  )
  SELECT h.conversation_id, h.workspace_id, 'waiting'::text, NULL::uuid
    FROM handed h
   ORDER BY h.waiting_since, h.conversation_id;

  -- Timeouts that no longer apply.
  UPDATE public.chat_routing_state s
     SET timeout_due_at = NULL, updated_at = now()
    FROM public.conversations c
   WHERE s.timeout_due_at IS NOT NULL
     AND s.timeout_due_at <= now()
     AND c.id = s.conversation_id
     AND (c.assigned_to IS DISTINCT FROM s.assigned_to
          OR c.status NOT IN ('open', 'pending')
          OR c.is_spam
          OR s.assigned_at IS NULL
          OR s.assigned_at < now() - interval '24 hours'
          OR coalesce((SELECT w.first_response_timeout_minutes FROM public.widget_settings w
                        WHERE w.workspace_id = s.workspace_id), 5) = 0
          OR EXISTS (
            SELECT 1 FROM public.conversation_messages m
             WHERE m.conversation_id = s.conversation_id
               AND m.sender_type = 'agent'
               AND m.sender_id = s.assigned_to
               AND m.created_at >= s.assigned_at
          ));

  RETURN QUERY
  WITH due AS (
    SELECT s.conversation_id
      FROM public.chat_routing_state s
     WHERE s.timeout_due_at IS NOT NULL AND s.timeout_due_at <= now()
     ORDER BY s.timeout_due_at
     LIMIT v_limit
     FOR UPDATE OF s SKIP LOCKED
  )
  UPDATE public.chat_routing_state s
     SET timeout_due_at = now() + interval '2 minutes', updated_at = now()
    FROM due
   WHERE s.conversation_id = due.conversation_id
  RETURNING s.conversation_id, s.workspace_id, 'timeout'::text, s.assigned_to;
END;
$function$;

CREATE OR REPLACE FUNCTION public.chat_routing_release(p_workspace_id uuid, p_conversation_id uuid, p_from uuid, p_reason text)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF p_reason IS NULL OR p_reason NOT IN ('nobody_online', 'all_busy') THEN
    RAISE EXCEPTION 'chat_routing_release: invalid reason %', p_reason;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('chat_route_claim:' || p_workspace_id::text, 0));
  -- The row first: a reply being stored holds it, so it is waited for and seen.
  PERFORM 1
     FROM public.conversations c
    WHERE c.id = p_conversation_id AND c.workspace_id = p_workspace_id
    FOR UPDATE;
  -- They have answered: the chat stays theirs.
  IF EXISTS (
    SELECT 1
      FROM public.chat_routing_state s
      JOIN public.conversation_messages m ON m.conversation_id = s.conversation_id
     WHERE s.conversation_id = p_conversation_id
       AND s.assigned_to = p_from
       AND m.sender_type = 'agent'
       AND m.sender_id = p_from
       AND m.created_at >= s.assigned_at
  ) THEN
    RETURN false;
  END IF;
  UPDATE public.conversations
     SET assigned_to = NULL, updated_at = now()
   WHERE id = p_conversation_id
     AND workspace_id = p_workspace_id
     AND assigned_to = p_from
     AND status IN ('open', 'pending');
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  INSERT INTO public.chat_routing_state AS s (
    conversation_id, workspace_id, skip_user_ids, waiting_since, wait_reason, waiting_retry_at, waiting_active_at, updated_at
  ) VALUES (
    p_conversation_id, p_workspace_id, ARRAY[p_from], now(), p_reason, now() + interval '25 seconds', now(), now()
  )
  ON CONFLICT (conversation_id) DO UPDATE SET
    assigned_to = NULL,
    assigned_at = NULL,
    assign_method = NULL,
    timeout_due_at = NULL,
    skip_user_ids = CASE
      WHEN p_from = ANY (s.skip_user_ids) THEN s.skip_user_ids
      ELSE (s.skip_user_ids || p_from)[greatest(1, cardinality(s.skip_user_ids) - 48):]
    END,
    waiting_since = coalesce(s.waiting_since, now()),
    wait_reason = p_reason,
    waiting_retry_at = now() + interval '25 seconds',
    waiting_active_at = now(),
    updated_at = now();
  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION public.chat_route_claim(p_workspace_id uuid, p_conversation_id uuid, p_candidates uuid[], p_order text, p_pool_key text, p_method text, p_expected_assignee uuid DEFAULT NULL::uuid)
 RETURNS TABLE(outcome text, picked_user_id uuid)
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_assigned uuid;
  v_status text;
  v_spam boolean;
  v_default_cap integer;
  v_timeout integer;
  v_skip uuid[];
  v_cursor uuid;
  v_any boolean;
  v_pick uuid;
BEGIN
  IF p_order IS NULL OR p_order NOT IN ('least_busy', 'round_robin', 'given') THEN
    RAISE EXCEPTION 'chat_route_claim: unknown order %', p_order;
  END IF;
  IF p_method IS NULL OR length(p_method) NOT BETWEEN 1 AND 32 THEN
    RAISE EXCEPTION 'chat_route_claim: invalid method';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('chat_route_claim:' || p_workspace_id::text, 0));

  SELECT c.assigned_to, c.status::text, c.is_spam
    INTO v_assigned, v_status, v_spam
    FROM public.conversations c
   WHERE c.id = p_conversation_id AND c.workspace_id = p_workspace_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::uuid;
    RETURN;
  END IF;
  IF v_status NOT IN ('open', 'pending') OR v_spam THEN
    RETURN QUERY SELECT 'not_routable'::text, v_assigned;
    RETURN;
  END IF;
  IF p_expected_assignee IS NULL AND v_assigned IS NOT NULL THEN
    RETURN QUERY SELECT 'already_assigned'::text, v_assigned;
    RETURN;
  END IF;
  IF p_expected_assignee IS NOT NULL AND v_assigned IS DISTINCT FROM p_expected_assignee THEN
    RETURN QUERY SELECT 'assignment_changed'::text, v_assigned;
    RETURN;
  END IF;
  -- Taken from an operator who did not answer: one who has by now keeps it.
  IF p_expected_assignee IS NOT NULL AND EXISTS (
    SELECT 1
      FROM public.chat_routing_state s
      JOIN public.conversation_messages m ON m.conversation_id = s.conversation_id
     WHERE s.conversation_id = p_conversation_id
       AND s.assigned_to = p_expected_assignee
       AND m.sender_type = 'agent'
       AND m.sender_id = p_expected_assignee
       AND m.created_at >= s.assigned_at
  ) THEN
    RETURN QUERY SELECT 'assignment_changed'::text, v_assigned;
    RETURN;
  END IF;

  SELECT w.default_max_concurrent_chats, w.first_response_timeout_minutes
    INTO v_default_cap, v_timeout
    FROM public.widget_settings w
   WHERE w.workspace_id = p_workspace_id;
  v_default_cap := coalesce(v_default_cap, 5);
  v_timeout := coalesce(v_timeout, 5);

  SELECT s.skip_user_ids INTO v_skip
    FROM public.chat_routing_state s
   WHERE s.conversation_id = p_conversation_id;
  v_skip := coalesce(v_skip, '{}'::uuid[]);

  IF p_order = 'round_robin' THEN
    SELECT r.last_user_id INTO v_cursor
      FROM public.chat_routing_cursors r
     WHERE r.workspace_id = p_workspace_id AND r.pool_key = p_pool_key;
  END IF;

  WITH cand AS (
    SELECT DISTINCT ON (u.id) u.id AS user_id, u.ord
      FROM unnest(coalesce(p_candidates, '{}'::uuid[])) WITH ORDINALITY AS u(id, ord)
     WHERE u.id IS NOT NULL
     ORDER BY u.id, u.ord
  ), eligible AS (
    SELECT cand.user_id,
           cand.ord,
           coalesce(m.max_concurrent_chats, v_default_cap) AS cap,
           (SELECT count(*)
              FROM public.conversations c2
             WHERE c2.workspace_id = p_workspace_id
               AND c2.assigned_to = cand.user_id
               AND c2.status IN ('open', 'pending')
               AND c2.is_spam = false) AS open_load,
           rm.last_assigned_at
      FROM cand
      JOIN public.workspace_members m
        ON m.workspace_id = p_workspace_id AND m.user_id = cand.user_id
      LEFT JOIN public.chat_routing_members rm
        ON rm.workspace_id = p_workspace_id AND rm.user_id = cand.user_id
     WHERE m.suspended_at IS NULL
       AND m.receives_chats
       AND NOT (cand.user_id = ANY (v_skip))
       AND cand.user_id IS DISTINCT FROM p_expected_assignee
  )
  SELECT count(*) > 0,
         (array_agg(e.user_id ORDER BY
            CASE WHEN p_order = 'least_busy' THEN e.open_load END,
            CASE WHEN p_order = 'least_busy' THEN e.last_assigned_at END NULLS FIRST,
            CASE WHEN p_order = 'round_robin' THEN v_cursor IS NOT NULL AND e.user_id <= v_cursor END,
            CASE WHEN p_order = 'round_robin' THEN e.user_id END,
            e.ord,
            e.user_id
          ) FILTER (WHERE e.open_load < e.cap))[1]
    INTO v_any, v_pick
    FROM eligible e;

  IF v_pick IS NULL THEN
    RETURN QUERY SELECT (CASE WHEN v_any THEN 'all_busy' ELSE 'none' END)::text, NULL::uuid;
    RETURN;
  END IF;

  UPDATE public.conversations
     SET assigned_to = v_pick, updated_at = now()
   WHERE id = p_conversation_id;

  INSERT INTO public.chat_routing_members (workspace_id, user_id, last_assigned_at)
  VALUES (p_workspace_id, v_pick, now())
  ON CONFLICT (workspace_id, user_id) DO UPDATE SET last_assigned_at = EXCLUDED.last_assigned_at;

  IF p_order = 'round_robin' THEN
    INSERT INTO public.chat_routing_cursors (workspace_id, pool_key, last_user_id, updated_at)
    VALUES (p_workspace_id, p_pool_key, v_pick, now())
    ON CONFLICT (workspace_id, pool_key) DO UPDATE SET last_user_id = EXCLUDED.last_user_id, updated_at = now();
  END IF;

  INSERT INTO public.chat_routing_state AS s (
    conversation_id, workspace_id, assigned_to, assigned_at, assign_method, timeout_due_at, skip_user_ids, updated_at
  ) VALUES (
    p_conversation_id, p_workspace_id, v_pick, now(), p_method,
    CASE WHEN v_timeout > 0 THEN now() + make_interval(mins => v_timeout) END,
    CASE WHEN p_expected_assignee IS NULL THEN '{}'::uuid[] ELSE ARRAY[p_expected_assignee] END,
    now()
  )
  ON CONFLICT (conversation_id) DO UPDATE SET
    assigned_to = EXCLUDED.assigned_to,
    assigned_at = EXCLUDED.assigned_at,
    assign_method = EXCLUDED.assign_method,
    timeout_due_at = EXCLUDED.timeout_due_at,
    skip_user_ids = CASE
      WHEN p_expected_assignee IS NULL OR p_expected_assignee = ANY (s.skip_user_ids) THEN s.skip_user_ids
      ELSE (s.skip_user_ids || p_expected_assignee)[greatest(1, cardinality(s.skip_user_ids) - 48):]
    END,
    waiting_since = NULL,
    wait_reason = NULL,
    waiting_retry_at = NULL,
    waiting_active_at = NULL,
    prechat_deadline = NULL,
    updated_at = now();

  RETURN QUERY SELECT 'assigned'::text, v_pick;
END;
$function$;

REVOKE ALL ON FUNCTION public.chat_routing_due(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.chat_routing_due(integer) TO service_role;
REVOKE ALL ON FUNCTION public.chat_routing_release(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.chat_routing_release(uuid, uuid, uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.chat_route_claim(uuid, uuid, uuid[], text, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.chat_route_claim(uuid, uuid, uuid[], text, text, text, uuid) TO service_role;
