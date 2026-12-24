-- 438b: the Inbox list's preview is the visitor's words, not a line about
-- routing. Replaces conversation_list_summaries() (303) only.
--
-- APPLIED BY HAND on WebYar's database BEFORE the merge of the code that
-- comes with it, per CLAUDE.md "Migrations": a dry run inside
-- BEGIN ... ROLLBACK first. RESPOK's migrator applies it on push. It replaces
-- one function and writes no data; a second run changes nothing. The backend
-- running before the merge reads the same columns and works with it.
--
-- A visitor's question followed by "your message is in the queue" (or
-- "nobody is available") read as that line in the team's list. Since this:
--   - routing_in_queue and routing_no_agent_available are never the last
--     message, unless the conversation has nothing else;
--   - routing_agent_joined, conversation_transferred and
--     conversation_unassigned are not, while the last thing anybody wrote is
--     the visitor's;
--   - every other system line (closed, a call, a rating) is, as before.
-- server/services/conversationListSummaries.ts keeps the same rule for the
-- message window (QUEUE_LINES, ASSIGNMENT_LINES): change both together.
--
-- The text is 303's but for the reading of `last`; signature, security,
-- search_path and access are unchanged, and so are the contact's last
-- message, the unread number, handled_by, needs_reply and waiting_since.
--
-- Needs 303 (its row type public._cls_turn_at) and 286.

DO $guard$
BEGIN
  IF to_regtype('public._cls_turn_at') IS NULL
     OR to_regprocedure('public.conversation_list_summaries(uuid, uuid[])') IS NULL THEN
    RAISE EXCEPTION '438b needs 303 (public.conversation_list_summaries) applied first';
  END IF;
END $guard$;

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.conversation_list_summaries(
  p_workspace_id     uuid,
  p_conversation_ids uuid[]
) RETURNS TABLE (
  conversation_id    uuid,
  last_id            uuid,
  last_body          text,
  last_created_at    timestamptz,
  last_sender_type   text,
  last_sender_id     uuid,
  last_metadata      jsonb,
  contact_body       text,
  contact_created_at timestamptz,
  contact_seen_at    timestamptz,
  unread_count       bigint,
  handled_by         uuid[],
  needs_reply        boolean,
  waiting_since      timestamptz
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $fn_list_summaries$
  WITH listed AS (
    SELECT c.id, c.status::text AS status
      FROM public.conversations c
     WHERE c.workspace_id = p_workspace_id
       AND c.id = ANY (p_conversation_ids)
  ),
  turns AS (
    SELECT l.id, l.status,
           vt.created_at AS v_at, vt.id AS v_id,
           tt.created_at AS t_at, tt.id AS t_id
      FROM listed l
      -- The newest visitor turn and the newest team turn (a person's or the
      -- AI's), only where something can be owed. Each reads the newest few
      -- rows of its sender in index order and classifies only those; a whole
      -- run of rows that are no turn (menu taps, echoes) falls back to every
      -- row. Classifying every row first made the planner, which cannot tell
      -- how many rows are turns, read and sort a busy conversation whole.
      LEFT JOIN LATERAL (
        SELECT coalesce(
          (SELECT ROW(c.created_at, c.id)::public._cls_turn_at
             FROM (SELECT m.created_at, m.id, m.sender_type, m.body, m.metadata
                     FROM public.conversation_messages m
                    WHERE m.conversation_id = l.id AND m.sender_type = 'contact'
                    ORDER BY m.created_at DESC, m.id DESC
                    LIMIT 3) c
            WHERE public.conversation_message_turn(c.sender_type::text, c.body, c.metadata) = 'visitor'
            ORDER BY c.created_at DESC, c.id DESC
            LIMIT 1),
          (SELECT ROW(m.created_at, m.id)::public._cls_turn_at
             FROM public.conversation_messages m
            WHERE m.conversation_id = l.id AND m.sender_type = 'contact'
              AND public.conversation_message_turn(m.sender_type::text, m.body, m.metadata) = 'visitor'
            ORDER BY m.created_at DESC, m.id DESC
            LIMIT 1)) AS v
         WHERE l.status = 'open'
        -- OFFSET 0: computed once, not again for each field read below.
        OFFSET 0
      ) vt0 ON true
      CROSS JOIN LATERAL (SELECT (vt0.v).created_at, (vt0.v).id) vt
      LEFT JOIN LATERAL (
        SELECT (
          SELECT ROW(x.created_at, x.id)::public._cls_turn_at
            FROM (
              SELECT coalesce(
                (SELECT ROW(c.created_at, c.id)::public._cls_turn_at
                   FROM (SELECT m.created_at, m.id, m.sender_type, m.body, m.metadata
                           FROM public.conversation_messages m
                          WHERE m.conversation_id = l.id AND m.sender_type = st.sender_type
                          ORDER BY m.created_at DESC, m.id DESC
                          LIMIT 3) c
                  WHERE public.conversation_message_turn(c.sender_type::text, c.body, c.metadata) = 'team'
                  ORDER BY c.created_at DESC, c.id DESC
                  LIMIT 1),
                (SELECT ROW(m.created_at, m.id)::public._cls_turn_at
                   FROM public.conversation_messages m
                  WHERE m.conversation_id = l.id AND m.sender_type = st.sender_type
                    AND public.conversation_message_turn(m.sender_type::text, m.body, m.metadata) = 'team'
                  ORDER BY m.created_at DESC, m.id DESC
                  LIMIT 1)) AS r
                FROM (VALUES ('agent'::public.sender_type), ('ai'::public.sender_type)) AS st(sender_type)
               OFFSET 0
            ) y CROSS JOIN LATERAL (SELECT (y.r).created_at, (y.r).id) x
           WHERE x.created_at IS NOT NULL
           ORDER BY x.created_at DESC, x.id DESC
           LIMIT 1) AS t
         WHERE l.status = 'open'
        OFFSET 0
      ) tt0 ON true
      CROSS JOIN LATERAL (SELECT (tt0.t).created_at, (tt0.t).id) tt
  )
  SELECT t.id,
         last.id, last.body, last.created_at, last.sender_type::text, last.sender_id, last.metadata,
         vis.body, vis.created_at, vis.seen_at,
         coalesce(unread.n, 0),
         coalesce(agents.ids, '{}'::uuid[]),
         owed.needs_reply,
         -- The first visitor turn after the team's last answer (or from the
         -- start): the first few rows up the index from there, classified;
         -- every row only when none of them is a turn.
         CASE WHEN owed.needs_reply THEN coalesce(
           (SELECT min(c.created_at)
              FROM (SELECT m.created_at, m.sender_type, m.body, m.metadata
                      FROM public.conversation_messages m
                     WHERE m.conversation_id = t.id AND m.sender_type = 'contact'
                       AND m.created_at >= coalesce(t.t_at, '-infinity'::timestamptz)
                       -- The pair decides a tie with the answer.
                       AND (t.t_at IS NULL OR (m.created_at, m.id) > (t.t_at, t.t_id))
                     ORDER BY m.created_at, m.id
                     LIMIT 3) c
             WHERE public.conversation_message_turn(c.sender_type::text, c.body, c.metadata) = 'visitor'),
           (SELECT min(m.created_at)
              FROM public.conversation_messages m
             WHERE m.conversation_id = t.id AND m.sender_type = 'contact'
               AND m.created_at >= coalesce(t.t_at, '-infinity'::timestamptz)
               AND (t.t_at IS NULL OR (m.created_at, m.id) > (t.t_at, t.t_id))
               AND public.conversation_message_turn(m.sender_type::text, m.body, m.metadata) = 'visitor')
         ) END
    FROM turns t
    CROSS JOIN LATERAL (
      SELECT t.status = 'open' AND t.v_at IS NOT NULL
             AND (t.t_at IS NULL OR (t.v_at, t.v_id) > (t.t_at, t.t_id)) AS needs_reply
    ) owed
    -- The newest message somebody wrote (no system line) that is not a menu
    -- tap: the newest of one probe per sender type.
    LEFT JOIN LATERAL (
      SELECT p.*
        FROM unnest(array_remove(enum_range(NULL::public.sender_type), 'system'::public.sender_type)) AS st(sender_type)
        CROSS JOIN LATERAL (
          SELECT m.id, m.body, m.created_at, m.sender_type, m.sender_id, m.metadata
            FROM public.conversation_messages m
           WHERE m.conversation_id = t.id AND m.sender_type = st.sender_type
             AND coalesce(m.metadata->>'channel_menu_event', '') <> 'true'
             AND coalesce(m.metadata->'channel_menu_command', 'null'::jsonb) IN ('null'::jsonb, 'false'::jsonb, '0'::jsonb, '""'::jsonb)
           ORDER BY m.created_at DESC, m.id DESC
           LIMIT 1
        ) p
       ORDER BY p.created_at DESC, p.id DESC
       LIMIT 1
    ) wrote ON true
    -- The newest system line that may be the preview: never a queue line, and
    -- no assignment line while the visitor wrote last.
    LEFT JOIN LATERAL (
      SELECT m.id, m.body, m.created_at, m.sender_type, m.sender_id, m.metadata
        FROM public.conversation_messages m
       WHERE m.conversation_id = t.id AND m.sender_type = 'system'
         AND coalesce(m.metadata->>'channel_menu_event', '') <> 'true'
         AND coalesce(m.metadata->'channel_menu_command', 'null'::jsonb) IN ('null'::jsonb, 'false'::jsonb, '0'::jsonb, '""'::jsonb)
         AND coalesce(m.metadata->>'kind', '') NOT IN ('routing_in_queue', 'routing_no_agent_available')
         AND (wrote.sender_type IS DISTINCT FROM 'contact'
              OR coalesce(m.metadata->>'kind', '') NOT IN ('routing_agent_joined', 'conversation_transferred', 'conversation_unassigned'))
       ORDER BY m.created_at DESC, m.id DESC
       LIMIT 1
    ) line ON true
    LEFT JOIN LATERAL (
      SELECT p.*
        FROM (
          SELECT wrote.id, wrote.body, wrote.created_at, wrote.sender_type, wrote.sender_id, wrote.metadata
           WHERE wrote.id IS NOT NULL
          UNION ALL
          SELECT line.id, line.body, line.created_at, line.sender_type, line.sender_id, line.metadata
           WHERE line.id IS NOT NULL
          UNION ALL
          -- Nothing but queue lines: the newest of them.
          (SELECT m.id, m.body, m.created_at, m.sender_type, m.sender_id, m.metadata
             FROM public.conversation_messages m
            WHERE wrote.id IS NULL AND line.id IS NULL
              AND m.conversation_id = t.id AND m.sender_type = 'system'
              AND coalesce(m.metadata->>'channel_menu_event', '') <> 'true'
              AND coalesce(m.metadata->'channel_menu_command', 'null'::jsonb) IN ('null'::jsonb, 'false'::jsonb, '0'::jsonb, '""'::jsonb)
            ORDER BY m.created_at DESC, m.id DESC
            LIMIT 1)
        ) p
       ORDER BY p.created_at DESC, p.id DESC
       LIMIT 1
    ) last ON true
    LEFT JOIN LATERAL (
      SELECT m.body, m.created_at, m.seen_at
        FROM public.conversation_messages m
       WHERE m.conversation_id = t.id AND m.sender_type = 'contact'
         AND coalesce(m.metadata->>'channel_menu_event', '') <> 'true'
         AND coalesce(m.metadata->'channel_menu_command', 'null'::jsonb) IN ('null'::jsonb, 'false'::jsonb, '0'::jsonb, '""'::jsonb)
       ORDER BY m.created_at DESC, m.id DESC
       LIMIT 1
    ) vis ON true
    LEFT JOIN LATERAL (
      SELECT count(*) AS n
        FROM public.conversation_messages m
       WHERE m.conversation_id = t.id AND m.sender_type = 'contact' AND m.seen_at IS NULL
         AND coalesce(m.metadata->>'channel_menu_event', '') <> 'true'
         AND coalesce(m.metadata->'channel_menu_command', 'null'::jsonb) IN ('null'::jsonb, 'false'::jsonb, '0'::jsonb, '""'::jsonb)
    ) unread ON true
    LEFT JOIN LATERAL (
      SELECT array_agg(DISTINCT m.sender_id ORDER BY m.sender_id) AS ids
        FROM public.conversation_messages m
       WHERE m.conversation_id = t.id AND m.sender_type = 'agent' AND m.sender_id IS NOT NULL
    ) agents ON true;
$fn_list_summaries$;

COMMENT ON FUNCTION public.conversation_list_summaries(uuid, uuid[]) IS
  'One Inbox row summary per listed conversation of the workspace, each read on its own: the last message (menu taps left out; a queue line never, an assignment line not while the visitor wrote last), the last visitor message, unread, the members who wrote, needs_reply and waiting_since (conversation_message_turn). GET /api/conversations. Server-only. Migrations 303, 438b.';

-- ─── Access: the backend (service_role) only ──────────────────────────────
DO $acl$
DECLARE
  f text := 'public.conversation_list_summaries(uuid, uuid[])';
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
