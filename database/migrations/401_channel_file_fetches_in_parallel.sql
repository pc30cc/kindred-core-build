-- 401 — several customer files on one channel are fetched at once.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), per CLAUDE.md
-- "Migrations": a dry run inside BEGIN … ROLLBACK first. RESPOK's migrator
-- applies it on push. It changes indexes only and writes no data. The code
-- running before it works with it unchanged, and the code that comes with it
-- needs nothing from it, so the order does not matter; until it runs, only one
-- file per channel is fetched at a time. A second run changes nothing.
--
-- Why: migration 052 allows one open provider operation of a kind per
-- integration, so that a double click never queues two connects of the same
-- bot. Downloading a customer's file is such an operation too. An album arrives
-- as one message per photo, and two customers may write at the same moment: the
-- first photo was fetched, and each of the others was recorded as failed, with
-- nothing to fetch it later.
--
-- The rule now:
--   * operations that change or read the bot itself (connect, disconnect,
--     webhook_repair, diagnostics, profile_sync, outbound_action): one open
--     operation of a kind per integration, as before;
--   * a file (media_fetch): any number, one per message;
--   * a contact's photo (avatar_fetch): one per contact, so an album from a new
--     customer asks for it once, and every other new customer gets theirs.
--
-- The two new indexes are made before the old one goes, so the first rule holds
-- throughout. The rows open now satisfy them: they satisfied a stricter one.
-- The table is small (one row per operation) and the partial indexes hold the
-- open ones only, so they are built here, not CONCURRENTLY.
--
-- Needs 052. No hosted twin under supabase/migrations, like every file since
-- 272. It opens no transaction of its own.

SET lock_timeout = '5s';

CREATE UNIQUE INDEX IF NOT EXISTS channel_provider_operations_change_inflight_uq
  ON public.channel_provider_operations (integration_id, operation)
  WHERE status IN ('pending', 'running')
    AND integration_id IS NOT NULL
    AND operation NOT IN ('media_fetch', 'avatar_fetch');

CREATE UNIQUE INDEX IF NOT EXISTS channel_provider_operations_avatar_inflight_uq
  ON public.channel_provider_operations (integration_id, (request ->> 'contact_id'))
  WHERE status IN ('pending', 'running')
    AND integration_id IS NOT NULL
    AND operation = 'avatar_fetch';

DROP INDEX IF EXISTS public.channel_provider_operations_inflight_unique;

RESET lock_timeout;
