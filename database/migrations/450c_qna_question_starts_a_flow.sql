-- 450c — A question of the AI's Q&A may start a guided flow (docs/visitor-widget/P3B.md).
--
--   ai_agent_qna.flow_id   the flow the chat widget starts when a visitor
--     presses this suggested question; NULL = none, which is every question
--     now: it is sent, as before. A mark only, as a quick topic's and a home
--     card's are: no foreign key, a deleted flow leaves its question, and one
--     that is not live, not this workspace's or not in the plan
--     (`visitor_flows`) starts nothing: the question is sent.
--
-- No table, so nothing for the purge lists of 331; no function, no grant: the
-- table keeps the policies it has. Before this file a save that gives a
-- question a flow answers 409 (`flows_migration_required`), the widget gets
-- none, and everything else is as before.
--
-- Needs 239 only; of use once 450b is there.
--
-- Rollout: applied by hand on WebYar BEFORE the merge (CLAUDE.md, Migrations),
-- after a dry run inside BEGIN … ROLLBACK; by its migrator on RESPOK, on push.
-- Re-runnable, no transaction of its own, writes no data, touches no financial
-- table or archive schema. No twin under supabase/migrations (that pairing
-- ended at 249).
-- Way back: the older code ignores the column. Nothing has to be dropped.

SET lock_timeout = '5s';

ALTER TABLE public.ai_agent_qna
  ADD COLUMN IF NOT EXISTS flow_id uuid;

COMMENT ON COLUMN public.ai_agent_qna.flow_id IS
  'The guided flow (widget_flows) the chat widget starts when a visitor presses this suggested question; NULL = the question is sent. A mark without a foreign key: one that cannot be started now is ignored. Migration 450c.';

RESET lock_timeout;
