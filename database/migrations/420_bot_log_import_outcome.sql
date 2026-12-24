-- 420 — A bot log import remembers how much of its file was read.
--
-- An access log uploaded to Bot analytics is read up to the plan's number of
-- lines per import, and a line that is no log line is left out. The upload's
-- answer said both, but the import's row did not keep them, so the list of
-- recent imports could not tell a whole file from a part of one.
--
-- Two columns on bot_log_imports:
--   truncated       the file had more lines than one import may read, and the
--                   rest was left out (total_lines is the number read)
--   unparsed_lines  how many of the lines read were no log lines
--
-- Writes no data beyond the columns' defaults: an import made before this
-- file reads false and 0, which is what the list answered for it until now.
-- The defaults are constants, so no row is rewritten. The code that runs today
-- does not name the columns and keeps working; the code that comes with this
-- file writes them on every import, so apply it BEFORE that code is live, by
-- hand on WebYar's database (CLAUDE.md, "Migrations": a dry run inside BEGIN …
-- ROLLBACK first); RESPOK by its migrator, on push. A second run changes
-- nothing.
--
-- Needs 146 (bot_log_imports). No twin under supabase/migrations (none since
-- 272). It opens no transaction of its own and touches no archive schema or
-- table.

SET lock_timeout = '5s';

ALTER TABLE public.bot_log_imports
  ADD COLUMN IF NOT EXISTS truncated boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS unparsed_lines integer NOT NULL DEFAULT 0;

COMMENT ON COLUMN public.bot_log_imports.truncated IS
  'The file had more lines than one import may read; the rest was left out.';
COMMENT ON COLUMN public.bot_log_imports.unparsed_lines IS
  'Lines read that were no log lines and were left out.';
