-- 326 — a visitor session has one presence row.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), BEFORE the merge of
-- the code that writes presence this way, per CLAUDE.md "Migrations": a dry
-- run inside BEGIN … ROLLBACK first. RESPOK's migrator applies it on push. A
-- second run changes nothing.
--
-- Why: visitor_presence keeps the live state of a visitor session, and every
-- reader takes it as one row per visitor_session_id (the Visitors list, the
-- Inbox's presence dot, the visitor card). Nothing in the database said so:
-- the chat widget and the call widget of one page start at the same moment,
-- each could look, find no row and add one. The readers that ask for "the"
-- row of such a session then got an error or the older of the two.
--
-- What it does, in one transaction (one DO block), under ACCESS EXCLUSIVE:
--   1. removes the extra rows of a session, keeping the one touched last
--      (updated_at, then id). Only live-state duplicates go: no session, page
--      view, conversation or contact is touched, and the kept row says the
--      same thing newer;
--   2. builds the unique index visitor_presence_session_unique
--      (visitor_session_id);
--   3. drops idx_visitor_presence_session (218), a plain index on that same
--      column: the unique one serves the same reads, and two of them would
--      only make every heartbeat's write dearer.
-- With the index there already (and valid) it does none of the three. An
-- INVALID index of that name, left by an interrupted CONCURRENTLY build, is
-- dropped and built again.
--
-- The code that runs today keeps working: its second insert for a session is
-- refused (23505), which it ignores as it ignores every presence error, and
-- the row that is there is kept current by the heartbeat.
--
-- Locks: ACCESS EXCLUSIVE on visitor_presence while the index builds (one
-- small row per session; under a second at 100,000 rows). lock_timeout 5s is
-- set here, so a run that cannot get the lock stops and is simply run again.
-- On a much larger table remove the duplicates first (step 1 by hand), then
--   CREATE UNIQUE INDEX CONCURRENTLY visitor_presence_session_unique
--     ON public.visitor_presence (visitor_session_id);
-- outside a transaction; this file then finds the index, and only step 3 is
-- left to do by hand: DROP INDEX CONCURRENTLY idx_visitor_presence_session.
--
-- It touches no archive schema or table.

SET lock_timeout = '5s';

DO $$
DECLARE
  v_valid boolean;
BEGIN
  SELECT i.indisvalid AND i.indisunique
    INTO v_valid
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
   WHERE c.relname = 'visitor_presence_session_unique'
     AND i.indrelid = 'public.visitor_presence'::regclass;
  IF v_valid THEN
    RETURN;
  END IF;

  LOCK TABLE public.visitor_presence IN ACCESS EXCLUSIVE MODE;

  IF v_valid IS NOT NULL THEN
    DROP INDEX public.visitor_presence_session_unique;
  END IF;

  DELETE FROM public.visitor_presence p
   USING (
     SELECT id,
            row_number() OVER (
              PARTITION BY visitor_session_id
              ORDER BY updated_at DESC NULLS LAST, id DESC
            ) AS n
       FROM public.visitor_presence
   ) ranked
   WHERE ranked.id = p.id
     AND ranked.n > 1;

  CREATE UNIQUE INDEX visitor_presence_session_unique
    ON public.visitor_presence (visitor_session_id);

  DROP INDEX IF EXISTS public.idx_visitor_presence_session;
END;
$$;

COMMENT ON INDEX public.visitor_presence_session_unique IS
  'One presence row per visitor session (migration 326).';
