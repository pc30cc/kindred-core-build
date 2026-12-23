-- 390c — SEO: a run starts in one step with the plan's limits, and a check's
-- clock outlives the keyword and the website it was made for.
--
-- An audit, a backlink scan, a keyword lookup, a performance audit and the
-- three Site Explorer lookups each counted the workspace's open runs, read
-- when the last one started, and then wrote the job and the run in two more
-- statements, so requests sent together all saw room. They now start through
--
--   seo_run_start(kind, run, host, max_workspace, max_site, cooldown_hours)
--     one start at a time per workspace (advisory lock, as 302 does for
--     calls): counts, checks the cooldown, then writes the job and the run
--     together, or answers why not with nothing written:
--     {"verdict": "started", "run": <the row>},
--     {"verdict": "workspace_concurrency_limit"},
--     {"verdict": "site_concurrency_limit"},
--     {"verdict": "frequency_limit", "retry_after_seconds": n}.
--     A NULL or negative limit is no limit; a cooldown of 0 or less waits for
--     nothing. The cooldown counts from the last run of the kind started for
--     the same website (whatever its outcome), crawl (performance audits), or
--     from the domain's last completed lookup (Site Explorer), as
--     docs/SEO_AUDIT.md "Cooldowns" says; Site Explorer checked it for
--     competing domains only.
--     A website's runs go with it when it is removed, its jobs do not: the
--     job now names the host, and a website removed and added again keeps the
--     clock of its last run.
--
--   seo_tracked_keyword_add(…)
--     a keyword joins a website's list within the plan's number, counted
--     under the website's lock: {"verdict": "added", "keyword": <the row>} or
--     {"verdict": "max_keywords_reached"}. A keyword already on the list is
--     the unique constraint's error, as before.
--
--   seo_rank_check_times
--     when a keyword's position was last asked for, per workspace, host,
--     keyword and device. The keyword's row and its checks go when it is
--     removed; this stays, so "check now" (once an hour) and the scheduled
--     check (the plan's interval) count from the last check made, also for a
--     keyword removed and added again. The ticker deletes rows older than 60
--     days (server/services/seo/rankTrackingTicker.ts).
--
-- It adds two functions and one empty table, names that table in 331's list of
-- operational tables, writes no data and may run twice. Server-only: RLS on,
-- EXECUTE and the table for service_role only.
--
-- Applied by hand on WebYar's database BEFORE the merge of the code that calls
-- them (CLAUDE.md, "Migrations": a dry run inside BEGIN … ROLLBACK first);
-- the code running until then does not know them. RESPOK by its migrator, on
-- push. No twin under supabase/migrations (none since 272). It opens no
-- transaction of its own.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.seo_run_start(
  p_kind           text,
  p_run            jsonb,
  p_host           text,
  p_max_workspace  integer,
  p_max_site       integer,
  p_cooldown_hours numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $fn_run_start$
DECLARE
  v_open      constant text[] := ARRAY['queued', 'running', 'processing'];
  v_table     text;
  v_workspace uuid;
  v_website   uuid;
  v_crawl     uuid;
  v_unknown   text;
  v_columns   text;
  v_used      integer;
  v_last      timestamptz;
  v_wait      integer;
  v_job       uuid;
  v_row       jsonb;
BEGIN
  v_table := CASE p_kind
    WHEN 'seo_crawl'                    THEN 'seo_crawls'
    WHEN 'seo_backlink_scan'            THEN 'seo_backlink_scans'
    WHEN 'seo_keyword_research'         THEN 'seo_keyword_research_runs'
    WHEN 'seo_performance_audit'        THEN 'seo_performance_audits'
    WHEN 'seo_explorer_backlink_scan'   THEN 'seo_explorer_backlink_scans'
    WHEN 'seo_explorer_keyword_scan'    THEN 'seo_explorer_keyword_scans'
    WHEN 'seo_explorer_competitor_scan' THEN 'seo_explorer_competitor_scans'
  END;
  IF v_table IS NULL OR p_run IS NULL OR jsonb_typeof(p_run) <> 'object' THEN
    RAISE EXCEPTION 'seo_run_start: a known kind and a run object are required' USING ERRCODE = '22023';
  END IF;
  v_workspace := NULLIF(p_run->>'workspace_id', '')::uuid;
  v_website   := NULLIF(p_run->>'website_id', '')::uuid;
  v_crawl     := NULLIF(p_run->>'crawl_id', '')::uuid;
  IF v_workspace IS NULL
     OR (p_kind LIKE 'seo_explorer_%' AND COALESCE(p_run->>'target_domain', '') = '')
     OR (p_kind NOT LIKE 'seo_explorer_%' AND v_website IS NULL)
     OR (p_kind = 'seo_performance_audit' AND v_crawl IS NULL) THEN
    RAISE EXCEPTION 'seo_run_start: % needs its workspace and its subject', p_kind USING ERRCODE = '22023';
  END IF;

  SELECT string_agg(k, ', ' ORDER BY k)
    INTO v_unknown
    FROM jsonb_object_keys(p_run) AS k
   WHERE k = 'job_id' OR NOT EXISTS (
     SELECT 1 FROM pg_attribute a
      WHERE a.attrelid = ('public.' || v_table)::regclass
        AND a.attname = k AND a.attnum > 0 AND NOT a.attisdropped
        AND a.attgenerated = ''
   );
  IF v_unknown IS NOT NULL THEN
    RAISE EXCEPTION 'seo_run_start: not a column a caller sets on %: %', v_table, v_unknown USING ERRCODE = '22023';
  END IF;

  -- One start at a time per workspace, so the counts below and the rows
  -- written are one step. Released with the transaction.
  PERFORM pg_advisory_xact_lock(hashtextextended('seo_run:' || v_workspace::text, 0));

  IF p_max_workspace >= 0 THEN
    IF p_kind LIKE 'seo_explorer_%' THEN
      -- The three Site Explorer lookups share one number.
      SELECT (SELECT count(*) FROM public.seo_explorer_backlink_scans s WHERE s.workspace_id = v_workspace AND s.status = ANY (v_open))
           + (SELECT count(*) FROM public.seo_explorer_keyword_scans s WHERE s.workspace_id = v_workspace AND s.status = ANY (v_open))
           + (SELECT count(*) FROM public.seo_explorer_competitor_scans s WHERE s.workspace_id = v_workspace AND s.status = ANY (v_open))
        INTO v_used;
    ELSE
      EXECUTE format('SELECT count(*) FROM public.%I WHERE workspace_id = $1 AND status = ANY ($2)', v_table)
        INTO v_used USING v_workspace, v_open;
    END IF;
    IF v_used >= p_max_workspace THEN
      RETURN jsonb_build_object('verdict', 'workspace_concurrency_limit');
    END IF;
  END IF;

  IF p_max_site >= 0 AND v_website IS NOT NULL THEN
    EXECUTE format('SELECT count(*) FROM public.%I WHERE website_id = $1 AND status = ANY ($2)', v_table)
      INTO v_used USING v_website, v_open;
    IF v_used >= p_max_site THEN
      RETURN jsonb_build_object('verdict', 'site_concurrency_limit');
    END IF;
  END IF;

  IF p_cooldown_hours > 0 THEN
    IF p_kind LIKE 'seo_explorer_%' THEN
      EXECUTE format('SELECT max(finished_at) FROM public.%I WHERE workspace_id = $1 AND target_domain = $2 AND status = ''completed''', v_table)
        INTO v_last USING v_workspace, p_run->>'target_domain';
    ELSIF p_kind = 'seo_performance_audit' THEN
      SELECT max(a.created_at) INTO v_last FROM public.seo_performance_audits a WHERE a.crawl_id = v_crawl;
    ELSE
      EXECUTE format('SELECT max(created_at) FROM public.%I WHERE website_id = $1', v_table)
        INTO v_last USING v_website;
      SELECT GREATEST(v_last, max(j.created_at))
        INTO v_last
        FROM public.background_jobs j
       WHERE j.workspace_id = v_workspace
         AND j.job_type = p_kind
         AND j.payload->>'host' = p_host;
    END IF;
    -- LEAST() passes over a NULL, so a subject without a last run is asked for first.
    v_wait := LEAST(ceil(extract(epoch FROM v_last - clock_timestamp()) + p_cooldown_hours * 3600), 2147483647)::integer;
    IF v_last IS NOT NULL AND v_wait > 0 THEN
      RETURN jsonb_build_object('verdict', 'frequency_limit', 'retry_after_seconds', v_wait);
    END IF;
  END IF;

  INSERT INTO public.background_jobs (workspace_id, job_type, subject_type, subject_id, created_by, payload)
  VALUES (
    v_workspace,
    p_kind,
    CASE WHEN p_kind LIKE 'seo_explorer_%' THEN 'seo_explorer_domain'
         WHEN p_kind = 'seo_performance_audit' THEN 'seo_crawl'
         ELSE 'seo_site' END,
    CASE WHEN p_kind LIKE 'seo_explorer_%' THEN gen_random_uuid()
         WHEN p_kind = 'seo_performance_audit' THEN v_crawl
         ELSE v_website END,
    NULLIF(p_run->>'created_by', '')::uuid,
    CASE WHEN p_kind LIKE 'seo_explorer_%' THEN jsonb_build_object('domain', p_run->>'target_domain')
         WHEN p_kind = 'seo_performance_audit' THEN jsonb_build_object('crawlId', v_crawl)
         ELSE jsonb_build_object('siteId', v_website, 'host', p_host) END
  )
  RETURNING id INTO v_job;

  SELECT string_agg(quote_ident(k), ', ') INTO v_columns FROM jsonb_object_keys(p_run) AS k;
  EXECUTE format(
    'INSERT INTO public.%1$I AS r (job_id, %2$s) SELECT $2, %2$s FROM jsonb_populate_record(NULL::public.%1$I, $1) RETURNING to_jsonb(r.*)',
    v_table, v_columns
  ) INTO v_row USING p_run, v_job;

  RETURN jsonb_build_object('verdict', 'started', 'run', v_row);
END;
$fn_run_start$;

COMMENT ON FUNCTION public.seo_run_start(text, jsonb, text, integer, integer, numeric) IS
  'Starts one SEO run: the plan''s concurrency and cooldown, the background job and the run row in one step, one start at a time per workspace. Server-only. Migration 390c.';

CREATE OR REPLACE FUNCTION public.seo_tracked_keyword_add(
  p_workspace_id  uuid,
  p_website_id    uuid,
  p_keyword       text,
  p_device        text,
  p_created_by    uuid,
  p_max_keywords  integer
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $fn_keyword_add$
DECLARE
  v_used integer;
  v_row  jsonb;
BEGIN
  IF p_max_keywords >= 0 THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('seo_keywords:' || p_website_id::text, 0));
    SELECT count(*) INTO v_used
      FROM public.seo_tracked_keywords k
     WHERE k.website_id = p_website_id AND k.is_active;
    IF v_used >= p_max_keywords THEN
      RETURN jsonb_build_object('verdict', 'max_keywords_reached');
    END IF;
  END IF;

  INSERT INTO public.seo_tracked_keywords AS k (workspace_id, website_id, keyword, device, created_by)
  VALUES (p_workspace_id, p_website_id, p_keyword, p_device, p_created_by)
  RETURNING to_jsonb(k.*) INTO v_row;
  RETURN jsonb_build_object('verdict', 'added', 'keyword', v_row);
END;
$fn_keyword_add$;

COMMENT ON FUNCTION public.seo_tracked_keyword_add(uuid, uuid, text, text, uuid, integer) IS
  'Adds a keyword to a website''s rank tracking list within the plan''s number, counted under the website''s lock. Server-only. Migration 390c.';

CREATE TABLE IF NOT EXISTS public.seo_rank_check_times (
  workspace_id uuid        NOT NULL,
  host         text        NOT NULL,
  keyword      text        NOT NULL,
  device       text        NOT NULL,
  checked_at   timestamptz NOT NULL,
  CONSTRAINT seo_rank_check_times_pkey PRIMARY KEY (workspace_id, host, keyword, device),
  CONSTRAINT seo_rank_check_times_workspace_fkey FOREIGN KEY (workspace_id)
    REFERENCES public.workspaces (id) ON DELETE CASCADE
);

COMMENT ON TABLE public.seo_rank_check_times IS
  'When a keyword''s position was last asked for, per workspace, host, keyword (lower case) and device. It outlives the tracked keyword and its website. Server-only. Migration 390c.';

-- ─── Access: the backend (service_role) only ──────────────────────────────
DO $acl$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.seo_run_start(text, jsonb, text, integer, integer, numeric)',
    'public.seo_tracked_keyword_add(uuid, uuid, text, text, uuid, integer)'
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

  ALTER TABLE public.seo_rank_check_times ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON public.seo_rank_check_times FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON public.seo_rank_check_times FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON public.seo_rank_check_times FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT ALL ON public.seo_rank_check_times TO service_role;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'seo_rank_check_times' AND policyname = 'service_role_only'
    ) THEN
      CREATE POLICY service_role_only ON public.seo_rank_check_times
        FOR ALL TO service_role USING (true) WITH CHECK (true);
    END IF;
  END IF;
END $acl$;

-- ─── What a purge does with these times (migration 331) ───────────────────
-- Every table is named in one of 331's lists. This one goes with the other
-- operational rows: it is added to the list as it stands, where there is one.
DO $purge$
DECLARE
  v_tables text[];
BEGIN
  IF to_regprocedure('public.admin_reset_operational_tables()') IS NULL THEN
    RETURN;
  END IF;
  EXECUTE 'SELECT public.admin_reset_operational_tables()' INTO v_tables;
  IF NOT ('seo_rank_check_times' = ANY (v_tables)) THEN
    EXECUTE format(
      'CREATE OR REPLACE FUNCTION public.admin_reset_operational_tables() RETURNS text[]
       LANGUAGE sql IMMUTABLE SET search_path = public AS $list$ SELECT %L::text[] $list$',
      array_append(v_tables, 'seo_rank_check_times'));
  END IF;
END $purge$;

RESET lock_timeout;
