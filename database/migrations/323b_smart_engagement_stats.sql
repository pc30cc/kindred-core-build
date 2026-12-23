-- 323b — the smart rules' and the AI nudges' 30-day figures, counted whole.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), BEFORE the merge of
-- the code that calls these functions, per CLAUDE.md "Migrations": a dry run
-- inside BEGIN … ROLLBACK first. RESPOK's migrator applies it on push. It only
-- adds two functions and writes no data; a second run changes nothing. The
-- code running today does not call them. Until they exist the new code's
-- statistics answer an error and the panel shows none.
--
-- What was wrong: the two statistics routes (server/routes/
-- workspaceSmartRules.ts) read rows, up to 5000 events or AI runs and 2000
-- nudges in the order of their random ids, and counted those: past the bound
-- the panel's totals were a sample that stopped growing. The rules' figures
-- also spent their bound on the AI nudges' events, which are in the same table.
--
--   widget_smart_rule_stats(workspace, since)
--     { "<rule id>": { "<event type>": n } }, the rules' own events only
--     (source 'rule').
--   widget_ai_nudge_stats(workspace, since)
--     { events: { "<event type>": n }   the nudges' events (source 'ai_proactive'),
--       nudges: n,                      the nudges generated,
--       topics: [{ topic, count }],     the ten most frequent,
--       pages:  [{ page, count }],      the ten most frequent,
--       runs: n, charge_irr: n }        the AI runs of nudges and what the
--                                       workspace was charged for them, in the
--                                       AI wallet's IRR (never the provider's
--                                       cost).
-- One JSON value each, so no cap on rows applies. Each part reads one
-- workspace by time on an index that exists (widget_smart_events_ws_created_idx,
-- idx_widget_ai_nudges_ws_created, ai_runs_ws_created_idx).
-- SECURITY INVOKER, EXECUTE for service_role only (as 303).

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.widget_smart_rule_stats(
  p_workspace_id uuid,
  p_since        timestamptz
) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $fn_rule_stats$
  SELECT coalesce(jsonb_object_agg(r.rule_id, r.counts), '{}'::jsonb)
    FROM (
      SELECT e.rule_id, jsonb_object_agg(e.event_type, e.n) AS counts
        FROM (
          SELECT w.rule_id, w.event_type, count(*) AS n
            FROM public.widget_smart_events w
           WHERE w.workspace_id = p_workspace_id
             AND w.created_at >= p_since
             AND w.source = 'rule'
           GROUP BY w.rule_id, w.event_type
        ) e
       GROUP BY e.rule_id
    ) r;
$fn_rule_stats$;

COMMENT ON FUNCTION public.widget_smart_rule_stats(uuid, timestamptz) IS
  'The events of a workspace''s smart rules since a time, counted per rule and event type: { rule id: { event type: n } }. GET /api/workspaces/:id/smart-rules/stats. Server-only. Migration 323b.';

CREATE OR REPLACE FUNCTION public.widget_ai_nudge_stats(
  p_workspace_id uuid,
  p_since        timestamptz
) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $fn_nudge_stats$
  WITH nudges AS (
    SELECT n.topic, n.page_path
      FROM public.widget_ai_nudges n
     WHERE n.workspace_id = p_workspace_id
       AND n.created_at >= p_since
  )
  SELECT jsonb_build_object(
    'events', (
      SELECT coalesce(jsonb_object_agg(e.event_type, e.n), '{}'::jsonb)
        FROM (
          SELECT w.event_type, count(*) AS n
            FROM public.widget_smart_events w
           WHERE w.workspace_id = p_workspace_id
             AND w.created_at >= p_since
             AND w.source = 'ai_proactive'
           GROUP BY w.event_type
        ) e
    ),
    'nudges', (SELECT count(*) FROM nudges),
    'topics', (
      SELECT coalesce(jsonb_agg(jsonb_build_object('topic', t.topic, 'count', t.n) ORDER BY t.n DESC, t.topic), '[]'::jsonb)
        FROM (
          SELECT topic, count(*) AS n FROM nudges
           WHERE topic <> '' GROUP BY topic ORDER BY n DESC, topic LIMIT 10
        ) t
    ),
    'pages', (
      SELECT coalesce(jsonb_agg(jsonb_build_object('page', p.page_path, 'count', p.n) ORDER BY p.n DESC, p.page_path), '[]'::jsonb)
        FROM (
          SELECT page_path, count(*) AS n FROM nudges
           WHERE page_path <> '' GROUP BY page_path ORDER BY n DESC, page_path LIMIT 10
        ) p
    ),
    'runs', a.runs,
    'charge_irr', a.charge_irr
  )
    FROM (
      SELECT count(*) AS runs, coalesce(sum(r.customer_charge_irr), 0) AS charge_irr
        FROM public.ai_runs r
       WHERE r.workspace_id = p_workspace_id
         AND r.created_at >= p_since
         AND r.entry_point = 'proactive_nudge'
    ) a;
$fn_nudge_stats$;

COMMENT ON FUNCTION public.widget_ai_nudge_stats(uuid, timestamptz) IS
  'A workspace''s AI nudges since a time: events per type, nudges generated, the ten most frequent topics and pages, the AI runs and the workspace''s own charge for them (IRR). GET /api/workspaces/:id/ai-nudge-settings/stats. Server-only. Migration 323b.';

-- ─── Access: the backend (service_role) only ──────────────────────────────
DO $acl$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.widget_smart_rule_stats(uuid, timestamptz)',
    'public.widget_ai_nudge_stats(uuid, timestamptz)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', f);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM authenticated', f);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
    END IF;
  END LOOP;
END $acl$;

RESET lock_timeout;
