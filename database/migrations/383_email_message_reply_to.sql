-- 383 — Email Inbox: where a received mail asks to be answered.
--
-- A mail may name another address than its sender for the answer (Reply-To):
-- a website's contact form writes from the site's own address and names the
-- customer there. The panel answered such a mail at its sender. A Gmail
-- mailbox is read live, so its messages carry the header as they are; a Yahoo
-- mailbox's mail is stored, and the table had no place for it.
--
-- email_messages.reply_to_addresses: the addresses of the mail's Reply-To, as
-- `[{ "email": … }]` like to_addresses; NULL when it named none, for outbound
-- mail and for every row written before this file. Written by the Yahoo
-- ingest (server/routes/internalChannels.ts), read by the thread
-- (server/services/email/inbox.ts).
--
-- The table keeps its RLS and grants (service_role only); nothing is granted
-- here. A nullable column without a default rewrites no row.
--
-- Rollout: applied by hand on WebYar BEFORE the merge of the code that uses
-- it (CLAUDE.md, Migrations); by its migrator on RESPOK, on push. The code
-- also runs without it (a mail is then kept without its Reply-To), and the
-- code before it never names the column, so the order is safe either way. It
-- needs no other migration than the table's own, writes no data and drops
-- nothing. Safe to run twice. Dry run: wrap the file in BEGIN; … ROLLBACK;
-- (it opens no transaction of its own).

SET lock_timeout = '5s';

ALTER TABLE public.email_messages
  ADD COLUMN IF NOT EXISTS reply_to_addresses jsonb;

COMMENT ON COLUMN public.email_messages.reply_to_addresses IS
  'Where a received mail asks to be answered (Reply-To), as [{"email": …}]. NULL when it named no address, for outbound mail and for rows older than migration 383.';
