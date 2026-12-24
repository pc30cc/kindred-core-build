-- 436 — a reply that is being looked at for the visitor's email is held, not
-- forgotten.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), BEFORE the deploy of
-- the code that comes with it, per CLAUDE.md "Migrations": a dry run inside
-- BEGIN … ROLLBACK first. RESPOK's migrator applies it on push. It writes no
-- data, and a second run changes nothing.
--
-- Why: 310's visitor_reply_notice_claim() clears due_at when it hands a
-- conversation to a backend. When the database is away for the moment the
-- backend works on it, the backend can neither mail the visitor nor note the
-- reply again, and nobody looks at it any more.
--
--   visitor_reply_notices.claimed_until   until when the backend that took the
--     conversation holds it; it clears this once the conversation is settled.
--     One it could not settle is due again when the time has passed. (Not
--     due_at itself: a reply written while the conversation is held is noted
--     only while due_at is empty, and must not be lost with it.)
--   visitor_reply_notice_take()           takes the due rows, those whose hold
--     has run out among them, each once (FOR UPDATE SKIP LOCKED).
--
-- The code running before it keeps calling visitor_reply_notice_claim(),
-- which stays as it is and never sees a held row; the new code uses that one
-- too until this file is applied. Needs 310.
--
-- No hosted twin under supabase/migrations. It opens no transaction of its own
-- and touches no archive schema or table.

SET lock_timeout = '5s';

ALTER TABLE public.visitor_reply_notices
  ADD COLUMN IF NOT EXISTS claimed_until timestamptz;

COMMENT ON COLUMN public.visitor_reply_notices.claimed_until IS
  'Until when the backend looking at this conversation holds it; cleared once it is settled, due again when it has passed. Migration 436.';

CREATE INDEX IF NOT EXISTS visitor_reply_notices_claimed_idx
  ON public.visitor_reply_notices (claimed_until) WHERE claimed_until IS NOT NULL;

CREATE OR REPLACE FUNCTION public.visitor_reply_notice_take(p_limit integer, p_hold_seconds integer)
RETURNS TABLE (conversation_id uuid, workspace_id uuid, last_sent_at timestamptz)
LANGUAGE sql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $fn$
  WITH due AS (
    SELECT d.conversation_id
      FROM public.visitor_reply_notices d
     WHERE d.due_at <= now() OR d.claimed_until <= now()
     ORDER BY least(d.due_at, d.claimed_until)
     LIMIT greatest(1, least(coalesce(p_limit, 50), 200))
     FOR UPDATE SKIP LOCKED
  )
  UPDATE public.visitor_reply_notices n
     SET due_at = NULL,
         claimed_until = now() + make_interval(secs => greatest(coalesce(p_hold_seconds, 300), 60))
    FROM due
   WHERE n.conversation_id = due.conversation_id
  RETURNING n.conversation_id, n.workspace_id, n.last_sent_at;
$fn$;

COMMENT ON FUNCTION public.visitor_reply_notice_take(integer, integer) IS
  'Takes the due visitor_reply_notices rows, each once, and holds them for p_hold_seconds: one not settled by then is due again. Server-only. Migration 436.';

DO $m436$
DECLARE
  r text;
BEGIN
  REVOKE ALL ON FUNCTION public.visitor_reply_notice_take(integer, integer) FROM PUBLIC;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION public.visitor_reply_notice_take(integer, integer) FROM %I', r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.visitor_reply_notice_take(integer, integer) TO service_role;
  END IF;
END
$m436$;

RESET lock_timeout;
