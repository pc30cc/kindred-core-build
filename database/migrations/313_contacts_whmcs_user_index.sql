-- 313 — a WHMCS customer's contact is found by their WHMCS user id through an
-- index.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), BEFORE the merge of
-- the code that reads by it, per CLAUDE.md "Migrations": a dry run inside
-- BEGIN … ROLLBACK first. RESPOK's migrator applies it on push. It adds one
-- index and writes no data; a second run changes nothing. The code running
-- before it is unaffected, and the code that uses it works without it, only
-- slower on a workspace with many contacts.
--
-- The index is built CONCURRENTLY beforehand, outside any transaction (the
-- statement below then finds it and does nothing):
--
--   SET lock_timeout = '5s';
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS contacts_whmcs_user_idx
--     ON public.contacts (workspace_id, (metadata->>'whmcs_installation_id'), (metadata->>'whmcs_user_id'))
--     WHERE metadata->>'whmcs_user_id' IS NOT NULL;
--
-- A failed CONCURRENTLY build leaves an INVALID index of that name: drop it
-- (DROP INDEX CONCURRENTLY) and build again before running this file, which
-- would otherwise find the name and skip it.
--
-- Why: a signed-in WHMCS customer is recognised by installation and user id
-- (contacts.metadata.whmcs_installation_id / whmcs_user_id), whatever device
-- they come from, and by their address only when WHMCS has confirmed it
-- (server/services/commerce/whmcs/contact.ts findByUser). That read happens
-- on a visitor's first signed-in page; without the index it goes through
-- every contact of the workspace. The index holds only the contacts of WHMCS
-- customers. It is not unique: one user may have two contacts from before
-- (the older one is used).
--
-- Needs 002 (contacts). No hosted twin under supabase/migrations, like every
-- file since 272. It opens no transaction of its own.

SET lock_timeout = '5s';

CREATE INDEX IF NOT EXISTS contacts_whmcs_user_idx
  ON public.contacts (workspace_id, (metadata->>'whmcs_installation_id'), (metadata->>'whmcs_user_id'))
  WHERE metadata->>'whmcs_user_id' IS NOT NULL;

RESET lock_timeout;
