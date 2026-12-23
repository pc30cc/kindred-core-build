-- 320 — indexes for the conversations of one website visitor.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), BEFORE the merge of
-- the code that reads by it, per CLAUDE.md "Migrations": a dry run inside
-- BEGIN … ROLLBACK first. RESPOK's migrator applies it on push. It writes no
-- data; a second run changes nothing. The code works without it, only slower,
-- and the code before it only gains from it.
--
-- The indexes are built CONCURRENTLY beforehand, outside any transaction (the
-- statements below then find them and do nothing):
--
--   SET lock_timeout = '5s';
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS conversations_widget_visitor_idx
--     ON public.conversations (workspace_id, (metadata ->> 'visitor_id'))
--     WHERE (metadata ->> 'visitor_id') IS NOT NULL;
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS conversations_visitor_session_idx
--     ON public.conversations (visitor_session_id)
--     WHERE visitor_session_id IS NOT NULL;
--
-- A failed CONCURRENTLY build leaves an INVALID index of that name: drop it
-- (DROP INDEX CONCURRENTLY) and build again before running this file, which
-- would otherwise find the name and skip it.
--
-- Why: a message left while the team is away by a visitor who is not tracked
-- (tracking off, consent not given, Global Privacy Control) makes a
-- conversation with neither a visitor session nor a contact; only
-- metadata.visitor_id says whose it is. The widget's list and poll now look
-- for it there too (server/services/widget/visitorConversations.ts
-- scopeOrFilter), on every page a visitor opens. That filter asks three
-- things at once: the visitor's sessions, their contact, or that field. It is
-- answered by lookups only when each of the three has an index; the contact
-- has one (conversations_contact_recent_idx), the sessions had none, so the
-- table was read whole. With both indexes below, 200,000 conversations in one
-- workspace are answered from about ten pages instead of about ten thousand.
-- merge_visitor_into_contact() finds a visitor's conversations by session too.
SET lock_timeout = '5s';

CREATE INDEX IF NOT EXISTS conversations_widget_visitor_idx
  ON public.conversations (workspace_id, (metadata ->> 'visitor_id'))
  WHERE (metadata ->> 'visitor_id') IS NOT NULL;

CREATE INDEX IF NOT EXISTS conversations_visitor_session_idx
  ON public.conversations (visitor_session_id)
  WHERE visitor_session_id IS NOT NULL;
