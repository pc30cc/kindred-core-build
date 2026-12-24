-- 439 — Calls: when the visitor waiting in the line was last seen.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), BEFORE the merge of
-- the code that follows it, per CLAUDE.md "Migrations": a dry run inside
-- BEGIN … ROLLBACK first. RESPOK's migrator applies it on push.
--
-- Why: a visitor who closes the page while their call waits sends nothing, so
-- the call went on ringing on every desk until its place in the line ran out.
-- The call widget asks for the call's status every few seconds (a tab in the
-- background about once a minute); the server now notes when it last did, at
-- most every 30 seconds, and a waiting call nobody has asked about for 150
-- seconds is missed (server/services/calls/queue.ts missLeftCalls).
--
-- What it does: one nullable column of call_queue_entries, without a default.
-- An entry without a value is never ended by this rule.
--
-- Writes no data. The code running before it does not read or write the
-- column; the code that follows needs it.

SET lock_timeout = '5s';

ALTER TABLE public.call_queue_entries
  ADD COLUMN IF NOT EXISTS visitor_seen_at timestamptz;

COMMENT ON COLUMN public.call_queue_entries.visitor_seen_at IS
  'When the waiting visitor''s page last asked for the call''s status (written at most every 30 s); null: not noted.';
