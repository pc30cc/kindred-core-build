-- 441 — SEO: a run that failed on our side holds the next one back for an hour
-- at most.
--
-- The plan's cooldown counts from the last run of a kind started for the same
-- website (or crawl, for performance audits), whatever its outcome. That is
-- right for a run that was made, or that failed for the site's own reason. A
-- run that failed because the vendor refused our account, had no credit left,
-- was switched off, answered an error or nothing, or because of a fault of our
-- own, gave the customer nothing and still took the whole cooldown: a week for
-- backlinks.
--
-- seo_run_start() now counts such a run for one hour, or for the plan's
-- cooldown when that is shorter. The hour keeps a vendor that is down from
-- being asked again and again. Every other run counts as before, and so does a
-- Site Explorer lookup (a failed one never waited). A job whose run went with
-- a removed website is read by its own error, by the same rule.
--
-- The rest of the function is 390c's text, unchanged; its grants and comment
-- stay. It writes no data and may run twice.
--
-- Needs 390c. The running code does not depend on it and works with it: the
-- function's arguments and answers are the same. Applied by hand on WebYar's
-- database (CLAUDE.md, "Migrations": a dry run inside BEGIN … ROLLBACK first);
-- RESPOK by its migrator, on push. No twin under supabase/migrations (none
-- since 272). It opens no transaction of its own.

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
  -- Why a run failed when the cause was ours or the vendor's: these hold the
  -- next one back for an hour at most. The categories are the workers'
  -- (server/services/seo/{backlinks,keywords,performance}/types.ts); the rest
  -- (an address the vendor refuses, a site that cannot be read) is the
  -- customer's.
  v_not_theirs constant text[] := ARRAY[
    'internal_error',
    'backlinks_provider_not_configured', 'backlinks_provider_disabled', 'backlinks_auth_failed',
    'backlinks_account_unverified', 'backlinks_subscription_required', 'backlinks_ip_not_allowed',
    'backlinks_insufficient_credit', 'backlinks_rate_limited', 'backlinks_timeout',
    'backlinks_network_error', 'backlinks_provider_error',
    'keywords_provider_not_configured', 'keywords_provider_disabled', 'keywords_auth_failed',
    'keywords_account_unverified', 'keywords_subscription_required', 'keywords_ip_not_allowed',
    'keywords_insufficient_credit', 'keywords_rate_limited', 'keywords_timeout',
    'keywords_network_error', 'keywords_provider_error',
    'performance_provider_not_configured', 'performance_provider_disabled', 'performance_auth_failed',
    'performance_rate_limited', 'performance_timeout', 'performance_network_error',
    'performance_provider_error'
  ];
  -- When the next run may start, in seconds since 1970.
  v_until     numeric;
  v_until_job numeric;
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
      EXECUTE format('SELECT extract(epoch FROM max(finished_at)) + $3 * 3600 FROM public.%I WHERE workspace_id = $1 AND target_domain = $2 AND status = ''completed''', v_table)
        INTO v_until USING v_workspace, p_run->>'target_domain', p_cooldown_hours;
    ELSE
      EXECUTE format(
        'SELECT max(extract(epoch FROM r.created_at)
                    + 3600 * CASE WHEN r.status = ''failed'' AND r.error_category = ANY ($2) THEN LEAST($3, 1) ELSE $3 END)
           FROM public.%I r WHERE r.%I = $1',
        v_table, CASE WHEN p_kind = 'seo_performance_audit' THEN 'crawl_id' ELSE 'website_id' END
      ) INTO v_until USING CASE WHEN p_kind = 'seo_performance_audit' THEN v_crawl ELSE v_website END, v_not_theirs, p_cooldown_hours;
    END IF;
    IF p_kind NOT LIKE 'seo_explorer_%' AND p_kind <> 'seo_performance_audit' THEN
      -- The host's jobs, whose runs went with a removed website: the run says
      -- how it ended while it is there, the job itself after that.
      EXECUTE format(
        'SELECT max(extract(epoch FROM j.created_at)
                    + 3600 * CASE WHEN COALESCE(r.status, j.status) = ''failed''
                                   AND (CASE WHEN r.id IS NOT NULL THEN r.error_category
                                             -- Given up by the queue: its workers were stopped at every attempt (416e).
                                             WHEN j.error_message = ''max_attempts_exceeded'' THEN ''internal_error''
                                             ELSE j.error_category END) = ANY ($4)
                                  THEN LEAST($5, 1) ELSE $5 END)
           FROM public.background_jobs j
           LEFT JOIN public.%I r ON r.job_id = j.id
          WHERE j.workspace_id = $1
            AND j.job_type = $2
            AND j.payload->>''host'' = $3', v_table)
        INTO v_until_job USING v_workspace, p_kind, p_host, v_not_theirs, p_cooldown_hours;
      v_until := GREATEST(v_until, v_until_job);
    END IF;
    -- LEAST() passes over a NULL, so a subject without a last run is asked for first.
    v_wait := LEAST(ceil(v_until - extract(epoch FROM clock_timestamp())), 2147483647)::integer;
    IF v_until IS NOT NULL AND v_wait > 0 THEN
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

RESET lock_timeout;
