-- 414 — Email Inbox: a file of a mail that could not be stored.
--
-- A Yahoo mailbox's mail is stored with its files. When a file could not be
-- kept, after the poller tried it a limited number of times, the thread showed
-- the mail as if it had never carried one.
--
-- email_attachments.storage_key may now be NULL: the mail had this file (its
-- name, type and size are in the row) and it is not stored. The thread shows
-- the name with a note, and a later upload of the same file fills the key.
-- Written by the Yahoo ingest (server/routes/internalChannels.ts), read by the
-- thread (server/services/email/inbox.ts). The table's check on where a key may
-- point holds for every key there is; a NULL passes it.
--
-- Rollout: applied by hand on WebYar BEFORE the merge of the code that uses it
-- (CLAUDE.md, Migrations); by its migrator on RESPOK, on push. The code before
-- it writes a key in every row and answers a row without one with no link, so
-- the order is safe; the code after it, on a database without this file, only
-- logs that the missing file could not be noted. It needs no other migration
-- than the table's own (163, 178), writes no data and drops nothing but the
-- NOT NULL. Safe to run twice. Dry run: wrap the file in BEGIN; … ROLLBACK;
-- (it opens no transaction of its own).

SET lock_timeout = '5s';

ALTER TABLE public.email_attachments
  ALTER COLUMN storage_key DROP NOT NULL;

COMMENT ON COLUMN public.email_attachments.storage_key IS
  'Where the file is stored. NULL (since migration 414) when the mail had this file and it could not be stored.';
