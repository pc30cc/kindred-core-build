-- 325 — a page of the Inbox list is a page of the operator's own list.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), BEFORE the merge of
-- the code that calls conversation_inbox_page(), per CLAUDE.md "Migrations": a
-- dry run inside BEGIN … ROLLBACK first. RESPOK's migrator applies it on push.
-- It only adds a function and writes no data; a second run replaces it with
-- itself. Until it is applied the list reads as before (GET
-- /api/conversations falls back on PGRST202 / 42883).
--
-- GET /api/conversations reads the newest 1000 conversations of a queue (the
-- data layer's cap on one read). A finished (resolved or closed) conversation
-- belongs to who handled it: an operator sees it only when nobody else holds
-- it and either no operator wrote in it or they did themselves. That rule was
-- applied to the 1000 rows already read, so once colleagues had 1000 newer
-- finished ones an operator's own finished list came back short or empty,
-- while the tab (conversation_inbox_counters, 241) still counted them.
--
-- conversation_inbox_page() applies the queue's filters and that rule first
-- (the same condition as the counters' Resolved number, so the list and the
-- tab agree) and answers one page of (id, updated_at), newest first, ties by
-- id; `p_before`/`p_before_id` is the last row of the page before. The route
-- reads those rows by id, as it reads any other. Main Inbox only, for an
-- operator's own view; the full-workspace view and the queues without that
-- rule are read directly.
--   p_statuses     the statuses listed, NULL for every one;
--   p_needs_human  only conversations handed to the team by the AI;
--   p_with_ai      the AI's own conversations too (the Closed box);
--   p_assigned_to  only this member's conversations; NULL: nobody's or
--                  p_user_id's own.
-- SECURITY INVOKER, EXECUTE for service_role only (as 241/303). No new index:
-- it reads what the counters read, with the indexes they use.
--
-- No hosted twin under supabase/migrations. It opens no transaction of its
-- own.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.conversation_inbox_page(
  p_workspace_id uuid,
  p_user_id      uuid,
  p_statuses     text[]      DEFAULT NULL,
  p_needs_human  boolean     DEFAULT false,
  p_with_ai      boolean     DEFAULT false,
  p_assigned_to  uuid        DEFAULT NULL,
  p_before       timestamptz DEFAULT NULL,
  p_before_id    uuid        DEFAULT NULL,
  p_limit        integer     DEFAULT 1000
) RETURNS TABLE (id uuid, updated_at timestamptz)
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $fn_inbox_page$
  SELECT c.id, c.updated_at
    FROM (
      SELECT c.id, c.updated_at, c.status, c.assigned_to
        FROM public.conversations c
       WHERE c.workspace_id = p_workspace_id
         AND NOT c.is_spam
         AND (p_statuses IS NULL OR c.status::text = ANY (p_statuses))
         AND CASE WHEN p_needs_human THEN c.ai_state IS NOT DISTINCT FROM 'needs_human'
                  ELSE p_with_ai OR c.ai_state IS DISTINCT FROM 'ai_managed' END
         AND CASE WHEN p_assigned_to IS NOT NULL THEN c.assigned_to IS NOT DISTINCT FROM p_assigned_to
                  ELSE c.assigned_to IS NULL OR c.assigned_to = p_user_id END
         AND (p_before IS NULL OR (c.updated_at, c.id) < (p_before, p_before_id))
       ORDER BY c.updated_at DESC, c.id DESC
       -- Sorted first: who answered is then read, by conversation, only until
       -- the page is full.
       OFFSET 0
    ) c
   WHERE c.status IS NULL OR c.status NOT IN ('resolved', 'closed')
      OR (
        (c.assigned_to IS NULL OR c.assigned_to = p_user_id)
        -- No operator wrote in it, or this one did.
        AND coalesce((SELECT bool_or(m.sender_id IS NOT DISTINCT FROM p_user_id)
                        FROM public.conversation_messages m
                       WHERE m.conversation_id = c.id AND m.sender_type = 'agent'
                         AND m.sender_id IS NOT NULL), true)
      )
   ORDER BY c.updated_at DESC, c.id DESC
   LIMIT least(greatest(coalesce(p_limit, 1000), 1), 1000);
$fn_inbox_page$;

COMMENT ON FUNCTION public.conversation_inbox_page(uuid, uuid, text[], boolean, boolean, uuid, timestamptz, uuid, integer) IS
  'One page of an operator''s own Main Inbox list, newest first: (id, updated_at), a finished conversation only when it is theirs (as conversation_inbox_counters'' Resolved number). GET /api/conversations. Server-only. Migration 325.';

-- ─── Access: the backend (service_role) only ──────────────────────────────
DO $acl$
DECLARE
  f text := 'public.conversation_inbox_page(uuid, uuid, text[], boolean, boolean, uuid, timestamptz, uuid, integer)';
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
