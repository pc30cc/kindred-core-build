-- 382 — a sent channel message is found by its provider's id (2026-12-23).
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), BEFORE the merge of
-- the code that reads by it, per CLAUDE.md "Migrations": a dry run inside
-- BEGIN … ROLLBACK first. RESPOK's migrator applies it on push. It writes no
-- data; a second run changes nothing. The code before it works with it too.
--
-- The index is built CONCURRENTLY beforehand, outside any transaction (the
-- statement below then finds it and does nothing):
--
--   SET lock_timeout = '5s';
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS conversation_messages_channel_message_id_idx
--     ON public.conversation_messages ((metadata ->> 'channel_message_id'))
--     WHERE (metadata ->> 'channel_message_id') IS NOT NULL;
--
-- A failed CONCURRENTLY build leaves an INVALID index of that name: drop it
-- (DROP INDEX CONCURRENTLY) and build again before running this file, which
-- would otherwise find the name and skip it.
--
-- Why: WhatsApp reports what became of a reply (sent, delivered, read,
-- failed) by the id it gave the message, which Core keeps in the message's
-- metadata (channel_message_id). Every such receipt is looked up by that id
-- (server/services/channels/deliveryStatus.ts) and no index served it, so
-- each one read the messages of every workspace. Only the channels' messages
-- carry an id, so only they are in the index.
--
-- The lookup's `= ANY (…)` already implies the index's IS NOT NULL, so the
-- query needs no condition of its own for it.
--
-- Needs nothing from an earlier file. No hosted twin under
-- supabase/migrations, like 304. It opens no transaction of its own and
-- touches no archive schema or table.

SET lock_timeout = '5s';

CREATE INDEX IF NOT EXISTS conversation_messages_channel_message_id_idx
  ON public.conversation_messages ((metadata ->> 'channel_message_id'))
  WHERE (metadata ->> 'channel_message_id') IS NOT NULL;
