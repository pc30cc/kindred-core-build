-- 320 — an index for the conversations that name their visitor themselves.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), BEFORE the merge of
-- the code that reads by it, per CLAUDE.md "Migrations": a dry run inside
-- BEGIN … ROLLBACK first. RESPOK's migrator applies it on push. It writes no
-- data; a second run changes nothing. The code works without it, only slower,
-- and the code before it does not read by it.
--
-- The index is built CONCURRENTLY beforehand, outside any transaction (the
-- statement below then finds it and does nothing):
--
--   SET lock_timeout = '5s';
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS conversations_widget_visitor_idx
--     ON public.conversations (workspace_id, (metadata ->> 'visitor_id'))
--     WHERE (metadata ->> 'visitor_id') IS NOT NULL;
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
-- scopeOrFilter), on every page such a visitor opens. Beside
-- conversations_contact_recent_idx this one answers that by a lookup instead
-- of reading every conversation of the workspace. Few conversations carry
-- the field, so the index stays small.
SET lock_timeout = '5s';

CREATE INDEX IF NOT EXISTS conversations_widget_visitor_idx
  ON public.conversations (workspace_id, (metadata ->> 'visitor_id'))
  WHERE (metadata ->> 'visitor_id') IS NOT NULL;
