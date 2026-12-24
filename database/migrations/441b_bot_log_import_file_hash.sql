-- 441b — A bot log import knows its file, so the same one is not counted twice.
--
-- An access log uploaded a second time was read again, and every figure of
-- Bot analytics counted its visits twice until one of the two imports was
-- deleted.
--
-- One column on bot_log_imports:
--   file_sha256  the SHA-256 of the file's bytes as they were uploaded, in hex
-- and a unique index over (workspace_id, file_sha256), so that two uploads of
-- one file at the same moment keep one import too. Two workspaces may each
-- upload the same file, and a deleted import's file may be uploaded again.
--
-- It writes no data: an import made before this file has no hash, and its file
-- is not recognised when it is uploaded again. The code that runs today does
-- not name the column and keeps working; the code that comes with this file
-- writes it on every import, so apply it BEFORE that code is live, by hand on
-- WebYar's database (CLAUDE.md, "Migrations": a dry run inside BEGIN …
-- ROLLBACK first); RESPOK by its migrator, on push. A second run changes
-- nothing.
--
-- Needs 146 (bot_log_imports). No twin under supabase/migrations (none since
-- 272). It opens no transaction of its own and touches no archive schema or
-- table.

SET lock_timeout = '5s';

ALTER TABLE public.bot_log_imports
  ADD COLUMN IF NOT EXISTS file_sha256 text;

COMMENT ON COLUMN public.bot_log_imports.file_sha256 IS
  'SHA-256 (hex) of the uploaded file''s bytes; null for an import from before migration 441b.';

-- Rows without a hash never conflict. The table holds one row per uploaded
-- log, so the build is a moment's work.
CREATE UNIQUE INDEX IF NOT EXISTS bot_log_imports_workspace_file_uniq
  ON public.bot_log_imports (workspace_id, file_sha256);
