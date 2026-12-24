-- 394 — contacts and knowledge base articles are counted and written in one
-- step, so the plan's max_contacts and max_kb_articles hold for requests that
-- arrive together too.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), BEFORE the merge of
-- the code that calls these functions, per CLAUDE.md "Migrations": a dry run
-- inside BEGIN … ROLLBACK first. RESPOK's migrator applies it on push. It only
-- adds two functions and writes no data; a second run changes nothing. The
-- code running before it does not know them, and the code that uses them
-- writes as before while they are missing.
--
-- Why: the API counts what the workspace has, compares it with the plan and
-- then writes, in separate statements. Seats and calls are already recounted
-- under a lock per workspace (298, 302); these two now are as well. The API's
-- own check stays in front of them as the quick answer; what a plan allows is
-- still worked out in the API only, and passed in as p_limit / _max_articles
-- (NULL or negative: no limit, no lock, no count).
--
-- insert_within_plan_limit(kind, workspace, rows, limit): the workspace's
-- lock for that kind, the count, and either
-- {"verdict": "limit_reached", "used": n, "max": m} with nothing written, or
-- all the rows and {"verdict": "inserted", "count": n, "row": <the row, when
-- one was asked for>}. The counts are the API's own (usageResolvers.ts):
-- billing_countable_count (265) for contacts, every stored article for
-- articles. p_rows is an array of rows as JSON; only the columns they name are
-- written, so every other column keeps its default, and a name that is no
-- column is refused by PostgreSQL itself (42703). Every row must be of
-- p_workspace_id.
--
-- ai_kb_apply_within_limit(...): the AI KB builder's accept and publish write
-- the article inside their own function (265); this takes the same lock,
-- counts when the draft has no article yet, answers
-- {"ok": false, "error": "limit_reached", "used": n, "max": m}, and otherwise
-- answers exactly what accept_/publish_ai_kb_generated_article answers.
--
-- Needs 265. No hosted twin under supabase/migrations, like every file since
-- 272. It opens no transaction of its own.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.insert_within_plan_limit(
  p_kind         text,
  p_workspace_id uuid,
  p_rows         jsonb,
  p_limit        integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_table   regclass;
  v_adding  integer;
  v_used    bigint;
  v_columns text;
  v_row     jsonb;
BEGIN
  v_table := CASE p_kind
    WHEN 'contact'    THEN 'public.contacts'::regclass
    WHEN 'kb_article' THEN 'public.knowledge_base_articles'::regclass
  END;
  IF v_table IS NULL THEN
    RAISE EXCEPTION 'insert_within_plan_limit: unknown kind' USING ERRCODE = '22023';
  END IF;
  IF p_workspace_id IS NULL OR p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) = 0 THEN
    RAISE EXCEPTION 'insert_within_plan_limit: a workspace and its rows are required' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_rows) AS e
     WHERE (e->>'workspace_id')::uuid IS DISTINCT FROM p_workspace_id
  ) THEN
    RAISE EXCEPTION 'insert_within_plan_limit: a row of another workspace' USING ERRCODE = '22023';
  END IF;
  v_adding := jsonb_array_length(p_rows);

  IF p_limit IS NOT NULL AND p_limit >= 0 THEN
    -- One creation at a time per workspace and kind, so the count below and
    -- the rows written are one step. Released with the transaction.
    PERFORM pg_advisory_xact_lock(hashtextextended('plan_limit:' || p_kind || ':' || p_workspace_id::text, 0));
    IF p_kind = 'contact' THEN
      v_used := public.billing_countable_count(p_workspace_id, 'contact');
    ELSE
      SELECT count(*) INTO v_used FROM public.knowledge_base_articles a WHERE a.workspace_id = p_workspace_id;
    END IF;
    IF v_used + v_adding > p_limit THEN
      RETURN jsonb_build_object('verdict', 'limit_reached', 'used', v_used, 'max', p_limit);
    END IF;
  END IF;

  SELECT string_agg(quote_ident(c.k), ', ')
    INTO v_columns
    FROM (SELECT DISTINCT k FROM jsonb_array_elements(p_rows) AS e, jsonb_object_keys(e) AS k) AS c;
  IF v_adding = 1 THEN
    EXECUTE format(
      'INSERT INTO %1$s AS t (%2$s) SELECT %2$s FROM jsonb_populate_record(NULL::%1$s, $1) RETURNING to_jsonb(t.*)',
      v_table, v_columns
    ) USING p_rows->0 INTO v_row;
  ELSE
    EXECUTE format(
      'INSERT INTO %1$s (%2$s) SELECT %2$s FROM jsonb_populate_recordset(NULL::%1$s, $1)',
      v_table, v_columns
    ) USING p_rows;
  END IF;

  RETURN jsonb_build_object('verdict', 'inserted', 'count', v_adding, 'row', v_row);
END;
$$;

REVOKE ALL ON FUNCTION public.insert_within_plan_limit(text, uuid, jsonb, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.insert_within_plan_limit(text, uuid, jsonb, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.ai_kb_apply_within_limit(
  _mode         text,
  _generated_id uuid,
  _workspace_id uuid,
  _reviewer     uuid,
  _content      text,
  _slug_seed    text,
  _max_articles integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_used bigint;
BEGIN
  IF _mode IS NULL OR _mode NOT IN ('accept', 'publish') THEN
    RAISE EXCEPTION 'ai_kb_apply_within_limit: unknown mode' USING ERRCODE = '22023';
  END IF;

  IF _max_articles IS NOT NULL AND _max_articles >= 0 THEN
    -- The lock insert_within_plan_limit takes for articles.
    PERFORM pg_advisory_xact_lock(hashtextextended('plan_limit:kb_article:' || _workspace_id::text, 0));
    -- A draft that already has its article updates it: nothing is added.
    IF EXISTS (
      SELECT 1 FROM public.ai_kb_generated_articles g
       WHERE g.id = _generated_id AND g.workspace_id = _workspace_id AND g.kb_article_id IS NULL
    ) THEN
      SELECT count(*) INTO v_used FROM public.knowledge_base_articles a WHERE a.workspace_id = _workspace_id;
      IF v_used >= _max_articles THEN
        RETURN jsonb_build_object('ok', false, 'error', 'limit_reached', 'used', v_used, 'max', _max_articles);
      END IF;
    END IF;
  END IF;

  IF _mode = 'publish' THEN
    RETURN public.publish_ai_kb_generated_article(_generated_id, _workspace_id, _reviewer, _content, _slug_seed);
  END IF;
  RETURN public.accept_ai_kb_generated_article(_generated_id, _workspace_id, _reviewer, _content, _slug_seed);
END;
$$;

REVOKE ALL ON FUNCTION public.ai_kb_apply_within_limit(text, uuid, uuid, uuid, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_kb_apply_within_limit(text, uuid, uuid, uuid, text, text, integer) TO service_role;

RESET lock_timeout;
