-- 438 — a chat that waits in the Manual queue is given out once the
-- workspace assigns automatically.
--
-- In Manual mode routing marks an unassigned chat metadata.routing_outcome =
-- 'manual_queue' (its place: queued_at) and records no wait, so
-- chat_routing_due() never lists it. When the workspace then turned Auto or
-- Round robin on (or its plan began to include automatic assignment), those
-- chats stayed where they were until their visitors wrote again. The routing
-- ticker now asks, before every pass:
--
--   chat_routing_manual_waits(limit)       which workspaces have such chats
--                                          and do not store the Manual mode;
--                                          the backend then reads the mode in
--                                          force (the plan can hold a
--                                          workspace on Manual);
--   chat_routing_release_manual_queue(ws)  that workspace's queued chats
--                                          become ordinary waits: a row in
--                                          chat_routing_state waiting since
--                                          queued_at (so the oldest goes
--                                          first), due at once, and
--                                          routing_outcome 'all_agents_busy',
--                                          what a waiting chat carries. From
--                                          there chat_routing_due(),
--                                          chat_route_claim() (each member's
--                                          maximum) and the inactivity close
--                                          treat it as any other wait.
--
-- A chat the AI holds, an assigned, finished or spam one is left alone, and
-- so is conversations.updated_at (the list's order): nothing was said.
--
-- Both read the partial index conversations_manual_queue_idx (276). They are
-- new functions, called only by the backend that comes with them; the one
-- running today is not affected. Creating them writes no data. Safe to run
-- twice. Needs 276 and 278.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.chat_routing_manual_waits(p_limit integer DEFAULT 100)
RETURNS SETOF uuid
LANGUAGE sql
VOLATILE
SET search_path = public, pg_temp
AS $fn_manual_waits$
  SELECT c.workspace_id
    FROM public.conversations c
    LEFT JOIN public.widget_settings w ON w.workspace_id = c.workspace_id
   WHERE c.assigned_to IS NULL
     AND (c.metadata->>'routing_outcome') = 'manual_queue'
     AND c.status IN ('open', 'pending')
     AND c.is_spam = false
     AND (c.metadata->>'ai_state') IS DISTINCT FROM 'ai_managed'
     AND w.assignment_mode IS DISTINCT FROM 'manual'
   GROUP BY c.workspace_id
   -- Workspaces their plan holds on Manual come back every time: in no fixed
   -- order, so past the limit they never keep the others out.
   ORDER BY random()
   LIMIT least(greatest(coalesce(p_limit, 100), 1), 1000);
$fn_manual_waits$;

COMMENT ON FUNCTION public.chat_routing_manual_waits(integer) IS
  'The workspaces with chats in the manual queue whose stored assignment mode is not manual. The routing ticker reads the mode in force (the plan) and releases them with chat_routing_release_manual_queue. Server-only. Migration 438.';

CREATE OR REPLACE FUNCTION public.chat_routing_release_manual_queue(p_workspace_id uuid)
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SET search_path = public, pg_temp
AS $fn_release_manual$
DECLARE
  v_count integer;
BEGIN
  WITH queued AS (
    SELECT c.id
      FROM public.conversations c
     WHERE c.workspace_id = p_workspace_id
       AND c.assigned_to IS NULL
       AND (c.metadata->>'routing_outcome') = 'manual_queue'
       AND c.status IN ('open', 'pending')
       AND c.is_spam = false
       AND (c.metadata->>'ai_state') IS DISTINCT FROM 'ai_managed'
     ORDER BY (c.metadata->>'queued_at')
     LIMIT 1000
     FOR UPDATE SKIP LOCKED
  ), released AS (
    UPDATE public.conversations c
       SET metadata = c.metadata || jsonb_build_object(
             'routing_outcome', 'all_agents_busy',
             'routing_outcome_at', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
           )
      FROM queued
     WHERE c.id = queued.id
    RETURNING c.id, c.created_at, c.metadata->>'queued_at' AS queued_at
  )
  INSERT INTO public.chat_routing_state AS s (
    conversation_id, workspace_id, waiting_since, wait_reason, waiting_retry_at, waiting_active_at, updated_at
  )
  SELECT r.id, p_workspace_id,
         least(now(), CASE WHEN r.queued_at ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}'
                           THEN r.queued_at::timestamptz ELSE r.created_at END),
         'all_busy', now(), now(), now()
    FROM released r
  ON CONFLICT (conversation_id) DO UPDATE SET
    waiting_since = least(s.waiting_since, EXCLUDED.waiting_since),
    wait_reason = EXCLUDED.wait_reason,
    waiting_retry_at = EXCLUDED.waiting_retry_at,
    waiting_active_at = EXCLUDED.waiting_active_at,
    prechat_deadline = NULL,
    updated_at = now();
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$fn_release_manual$;

COMMENT ON FUNCTION public.chat_routing_release_manual_queue(uuid) IS
  'The workspace assigns automatically again: its chats in the manual queue become ordinary waits of the routing ticker (chat_routing_state, waiting since queued_at, due at once). Returns how many. Server-only. Migration 438.';

-- ─── Access: the backend (service_role) only ──────────────────────────────
DO $acl$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.chat_routing_manual_waits(integer)',
    'public.chat_routing_release_manual_queue(uuid)'
  ] LOOP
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
  END LOOP;
END $acl$;

RESET lock_timeout;
