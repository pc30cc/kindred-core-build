-- 321b — a visitor's and a messenger's contact is found through an index.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), per CLAUDE.md
-- "Migrations": a dry run inside BEGIN … ROLLBACK first. RESPOK's migrator
-- applies it on push. It adds one index and writes no data; a second run
-- changes nothing. The code running before it already asks in the form it
-- serves, and the code that comes with it works without it, only slower.
--
-- The index is built CONCURRENTLY beforehand, outside any transaction (the
-- statement below then finds it and does nothing):
--
--   SET lock_timeout = '5s';
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS contacts_metadata_lookup_idx
--     ON public.contacts USING gin (metadata jsonb_path_ops) WITH (fastupdate = off);
--
-- A failed CONCURRENTLY build leaves an INVALID index of that name: drop it
-- (DROP INDEX CONCURRENTLY) and build again before running this file, which
-- would otherwise find the name and skip it.
--
-- Why: the contact made for a visitor carries their id in its metadata
-- (`metadata @> '{"visitor_id": …}'`), and a messenger's or a support
-- requester's its `channel_identity`. Opening the chat, its list, a message,
-- the pre-chat form and every inbound messenger message look one up that way
-- (server/services/widget/visitorContact.ts, visitorConversations.ts,
-- crossWidgetIdentity.ts; channels/inboundProcessing.ts;
-- platformSupport/service.ts). Without an index each of those reads every
-- contact of the workspace, and for a visitor who has none yet, most of them,
-- nothing ends the search early. Measured on 60,000 contacts: 1,341 pages and
-- 20 ms before, 3 pages and under 0.1 ms after.
--
-- jsonb_path_ops serves only `@>`, which is all these reads use, in a smaller
-- index than the default. `fastupdate = off`: a lookup never has a pending
-- list to read through. The workspace is checked on the rows found, one or a
-- few: these ids are made for one visitor or one messenger account.
--
-- Needs 002 (contacts). No hosted twin under supabase/migrations, like every
-- file since 272. It opens no transaction of its own.

SET lock_timeout = '5s';

CREATE INDEX IF NOT EXISTS contacts_metadata_lookup_idx
  ON public.contacts USING gin (metadata jsonb_path_ops) WITH (fastupdate = off);

RESET lock_timeout;
