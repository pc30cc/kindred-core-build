-- 388 — a funnel (Web Analytics) and an AI-visibility topic (Brand Radar) are
-- saved within the plan's limit, counted under the workspace's lock.
--
-- Both were counted first and inserted afterwards, in two statements, so
-- savings that arrived together were each counted before the others were
-- written and a workspace could end with more than its plan's
-- web_analytics_max_funnels or brand_radar_max_topics. Each now goes through
-- one function that takes a lock per workspace, counts, and either answers
-- {"verdict": "limit_reached"} with nothing written, or inserts the row and
-- answers {"verdict": "created", "funnel" | "topic": <the row>}. A NULL or
-- negative limit is no limit (no lock, no count), as in 302. The callers
-- validate what they save (server/services/webAnalytics/eventsService.ts,
-- server/services/brandRadar/settingsService.ts).
--
-- Like 302, neither is SECURITY DEFINER: EXECUTE for service_role only, the
-- backend's role, which writes both tables already.
--
-- Applied by hand on WebYar's database BEFORE the merge of the code that
-- calls them (CLAUDE.md, "Migrations": a dry run inside BEGIN … ROLLBACK
-- first); RESPOK by its migrator, on push. The code before it keeps working:
-- the file only adds two functions. Re-runnable (CREATE OR REPLACE); it
-- writes no data, and no row over a limit is removed. No twin under
-- supabase/migrations (none since 272). It opens no transaction of its own
-- and touches no archive schema or table.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.web_analytics_funnel_create(
  p_workspace_id uuid,
  p_name         text,
  p_steps        jsonb,
  p_created_by   uuid,
  p_max_funnels  integer
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_row public.web_analytics_funnels;
BEGIN
  IF p_max_funnels IS NOT NULL AND p_max_funnels >= 0 THEN
    -- One saving at a time per workspace; released with the transaction.
    PERFORM pg_advisory_xact_lock(hashtextextended('web_analytics_funnels:' || p_workspace_id::text, 0));
    IF (SELECT count(*) FROM public.web_analytics_funnels f WHERE f.workspace_id = p_workspace_id) >= p_max_funnels THEN
      RETURN jsonb_build_object('verdict', 'limit_reached');
    END IF;
  END IF;

  INSERT INTO public.web_analytics_funnels (workspace_id, name, steps, created_by)
  VALUES (p_workspace_id, p_name, p_steps, p_created_by)
  RETURNING * INTO v_row;
  RETURN jsonb_build_object('verdict', 'created', 'funnel', to_jsonb(v_row));
END;
$$;

CREATE OR REPLACE FUNCTION public.brand_radar_topic_create(
  p_workspace_id uuid,
  p_label        text,
  p_prompt       text,
  p_created_by   uuid,
  p_max_topics   integer
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_row public.brand_radar_topics;
BEGIN
  IF p_max_topics IS NOT NULL AND p_max_topics >= 0 THEN
    -- One saving at a time per workspace; released with the transaction.
    PERFORM pg_advisory_xact_lock(hashtextextended('brand_radar_topics:' || p_workspace_id::text, 0));
    IF (SELECT count(*) FROM public.brand_radar_topics t WHERE t.workspace_id = p_workspace_id) >= p_max_topics THEN
      RETURN jsonb_build_object('verdict', 'limit_reached');
    END IF;
  END IF;

  INSERT INTO public.brand_radar_topics (workspace_id, label, prompt, created_by)
  VALUES (p_workspace_id, p_label, p_prompt, p_created_by)
  RETURNING * INTO v_row;
  RETURN jsonb_build_object('verdict', 'created', 'topic', to_jsonb(v_row));
END;
$$;

REVOKE ALL ON FUNCTION public.web_analytics_funnel_create(uuid, text, jsonb, uuid, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brand_radar_topic_create(uuid, text, text, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.web_analytics_funnel_create(uuid, text, jsonb, uuid, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.brand_radar_topic_create(uuid, text, text, uuid, integer) TO service_role;
