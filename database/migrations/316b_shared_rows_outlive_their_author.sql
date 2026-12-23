-- 316b — A workspace's saved replies and the audit log outlive the person who
-- wrote them.
--
-- Two foreign keys to profiles were ON DELETE CASCADE, so deleting a person
-- (their own DELETE /api/account, or a Super Admin's deletion job) also
-- deleted rows that are not theirs alone:
--
--   canned_responses.created_by: the workspace's shared saved replies. Every
--     member uses them; the author only decides who may edit one. Now ON
--     DELETE SET NULL, so the column is nullable: a reply without an author is
--     edited by the workspace's owner and admins, which is what the code
--     already does for everyone who is not the author.
--   audit_logs.user_id: the record of who did what. The foreign key goes and
--     the column stays NOT NULL: the row keeps the id it was written with,
--     pointing at nobody, as the balance ledger, the payments and a
--     conversation note's author already do (296, points 3 and 4). The name
--     and the address behind the id leave with the profile. How long the log
--     is kept is its retention policy's to say (169), not a deletion's.
--
-- _delete_user_rows (316) needs no change: it clears every nullable
-- `created_by`, and leaves a NOT NULL reference without a foreign key as it
-- is.
--
-- Rollout: applied by hand on WebYar BEFORE the merge, after 316 (CLAUDE.md,
-- Migrations), after a dry run inside BEGIN … ROLLBACK; by its migrator on
-- RESPOK, on push. The code running before it works with it: no reader needs
-- an author, and the apps never read the column. It writes no data and
-- deletes none. Each ALTER holds its table and profiles for a moment;
-- canned_responses, a small table, is checked once for the new key.
-- Re-runnable: a second run finds both as they should be. It opens no
-- transaction of its own.

SET lock_timeout = '5s';

ALTER TABLE public.canned_responses ALTER COLUMN created_by DROP NOT NULL;

DO $keys$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.canned_responses'::regclass
       AND conname = 'canned_responses_created_by_profiles_fkey'
       AND confdeltype = 'n'
  ) THEN
    ALTER TABLE public.canned_responses
      DROP CONSTRAINT IF EXISTS canned_responses_created_by_profiles_fkey;
    ALTER TABLE public.canned_responses
      ADD CONSTRAINT canned_responses_created_by_profiles_fkey
      FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;
  END IF;
END;
$keys$;

ALTER TABLE public.audit_logs DROP CONSTRAINT IF EXISTS audit_logs_user_id_profiles_fkey;

DO $verify$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint k
      JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY (k.conkey)
     WHERE k.contype = 'f' AND k.confdeltype <> 'n'
       AND ((k.conrelid = 'public.canned_responses'::regclass AND a.attname = 'created_by')
         OR (k.conrelid = 'public.audit_logs'::regclass AND a.attname = 'user_id'))
  ) THEN
    RAISE EXCEPTION '316b: a foreign key still deletes saved replies or audit rows with their author';
  END IF;
END;
$verify$;
