-- 432 — AI nudges: a ceiling per workspace and day.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), BEFORE the merge of
-- the code that follows it, per CLAUDE.md "Migrations": a dry run inside
-- BEGIN … ROLLBACK first. RESPOK's migrator applies it on push.
--
-- Why: an evaluation of the AI nudge spends the workspace's AI credit. Its
-- ceilings counted one visitor's session only; a site with very many sessions
-- had none for the whole workspace.
--
-- What it does: one column of the platform's AI settings (one row), 2000 by
-- default, that the Super Admin changes on the AI agent's control page. The
-- count itself uses ai_nudge_acquire_evaluation() (134) with the workspace's
-- own row, so no table or function is added.
--
-- Writes no data beyond the column's default. The code running before it does
-- not read the column.

SET lock_timeout = '5s';

ALTER TABLE public.platform_ai_agent_settings
  ADD COLUMN IF NOT EXISTS ai_proactive_max_evaluations_per_day_ceiling integer DEFAULT 2000 NOT NULL;
