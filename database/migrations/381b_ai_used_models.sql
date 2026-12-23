-- 381b: The provider/model pairs that ran, for the pricing coverage report
-- (docs/AI_BILLING_READINESS.md, "Active pricing configuration").
--
-- Super Admin → Finance → AI lists every model that was used and has no
-- price. The pairs come from the usage events (named by the model that
-- answered, else the one asked for, as runContext prices them) and from the
-- older ai_usage_logs, which only ever grow: the server read a window of
-- both. This function names each pair once, over all rows.
--
-- New function, SECURITY DEFINER with a pinned search_path, EXECUTE for
-- service_role only. It writes no data and changes no table. The backend of
-- today does not call it. Re-runnable, opens no transaction of its own.
--
-- Rollout: applied by hand on WebYar before the merge of the code that goes
-- with it (CLAUDE.md, Migrations), after a dry run inside BEGIN ... ROLLBACK;
-- by its migrator on RESPOK, on push.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.ai_billing_used_models()
RETURNS TABLE(provider text, model text, source text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT DISTINCT e.provider, coalesce(nullif(e.actual_model, ''), e.requested_model), 'usage_event'
    FROM public.ai_usage_events e
   WHERE coalesce(nullif(e.actual_model, ''), e.requested_model) <> ''
  UNION ALL
  SELECT DISTINCT l.provider_name, l.model, 'legacy_log'
    FROM public.ai_usage_logs l
   WHERE l.model <> ''
   ORDER BY 3 DESC, 1, 2
$$;

COMMENT ON FUNCTION public.ai_billing_used_models() IS
  'Every provider/model pair that ran, once per source (usage_event, legacy_log). Read by the pricing coverage report. Migration 381b.';

REVOKE ALL ON FUNCTION public.ai_billing_used_models() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_billing_used_models() TO service_role;
