-- 416 — The hourly reliability figures read the events the platform writes.
--
-- sla_reliability_rollup_and_prune() (the Super Admin's Platform SLA card, and
-- the platform's two SLOs, uptime and realtime availability) looked for
-- actions and audit entries under names nothing writes any more, so an hour in
-- degraded mode or with polling forced read as 100%, and failovers as 0. It
-- now reads
--   · degraded minutes: 'mark_system_degraded', 'force_polling_mode',
--     'disable_typing_temporarily' (auto_action_events.action_type);
--   · forced polling minutes: 'force_polling_mode';
--   · failovers: 'failover_engine:failover' and 'failover_engine:last_resort',
--     recoveries: 'failover_engine:failback' (realtime_provider_audit.action,
--     server/services/realtime/failoverTicker.ts), for the platform and per
--     provider.
--
-- Minutes are the time the actions cover: two at once count once. Two kinds of
-- action are left out: those for a single workspace (details.scope_type), and
-- those an enforcement rule started because a target was missed
-- (details.trigger_type 'slo_breach'), which would otherwise lower the figure
-- they answer and keep themselves going.
--
-- Everything else in the function is as it was; the signature, SECURITY
-- DEFINER, search_path and grants (EXECUTE for service_role only) are kept. It
-- writes no data: hours already rolled up keep their figures, the next hour is
-- the first with the new ones.
--
-- Needs nothing and may be applied before or after the code (CLAUDE.md,
-- "Migrations": by hand on WebYar after a dry run inside BEGIN … ROLLBACK; by
-- its migrator on RESPOK, on push). Re-runnable. No twin under
-- supabase/migrations (none since 272). It opens no transaction of its own.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.sla_reliability_rollup_and_prune()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  bucket           timestamptz := date_trunc('hour', now()) - interval '1 hour';
  bucket_end       timestamptz := bucket + interval '1 hour';
  rolled           integer := 0;
  pruned           integer := 0;
  v_critical       integer;
  v_warn           integer;
  v_failovers      integer;
  v_recoveries     integer;
  v_unhealthy_mins numeric;
  v_degraded_mins  numeric;
  v_polling_mins   numeric;
  v_recovery_avg   numeric;
  v_uptime_pct     numeric;
  v_realtime_pct   numeric;
BEGIN
  -- ── Platform-scope ────────────────────────────────────────────
  SELECT
    COUNT(*) FILTER (WHERE severity = 'critical'),
    COUNT(*) FILTER (WHERE severity = 'warn')
  INTO v_critical, v_warn
  FROM public.alert_events
  WHERE fired_at >= bucket AND fired_at < bucket_end;

  SELECT
    COUNT(*) FILTER (WHERE action IN ('failover_engine:failover', 'failover_engine:last_resort')),
    COUNT(*) FILTER (WHERE action = 'failover_engine:failback')
  INTO v_failovers, v_recoveries
  FROM public.realtime_provider_audit
  WHERE created_at >= bucket AND created_at < bucket_end;

  -- Degraded / polling minutes: the time covered by the actions that overlap
  -- the bucket. Two actions at once cover their minutes once. Actions for one
  -- workspace are not the platform's, and an action that answers a missed
  -- target is no downtime of its own.
  WITH spans AS (
    SELECT action_type,
           tstzrange(GREATEST(started_at, bucket), LEAST(COALESCE(ended_at, expires_at), bucket_end)) AS span
      FROM public.auto_action_events
     WHERE action_type IN ('mark_system_degraded', 'force_polling_mode', 'disable_typing_temporarily')
       AND started_at < bucket_end
       AND COALESCE(ended_at, expires_at) > bucket
       AND COALESCE(ended_at, expires_at) > started_at
       AND COALESCE(details->>'scope_type', 'platform') = 'platform'
       AND COALESCE(details->>'trigger_type', '') <> 'slo_breach'
  )
  SELECT
    COALESCE((SELECT SUM(EXTRACT(EPOCH FROM (upper(r) - lower(r))) / 60.0)
                FROM unnest((SELECT range_agg(span) FROM spans)) AS r), 0),
    COALESCE((SELECT SUM(EXTRACT(EPOCH FROM (upper(r) - lower(r))) / 60.0)
                FROM unnest((SELECT range_agg(span) FROM spans WHERE action_type = 'force_polling_mode')) AS r), 0)
  INTO v_degraded_mins, v_polling_mins;

  -- Mean recovery seconds: time between resolution and prior fire of critical alerts
  SELECT AVG(EXTRACT(EPOCH FROM (resolved_at - fired_at)))
    INTO v_recovery_avg
    FROM public.alert_events
   WHERE resolved_at IS NOT NULL
     AND resolved_at >= bucket AND resolved_at < bucket_end
     AND severity IN ('critical','warn','resolved');

  v_unhealthy_mins := LEAST(60, v_degraded_mins);
  v_uptime_pct := GREATEST(0, 100 - (v_unhealthy_mins / 60.0 * 100));
  v_realtime_pct := GREATEST(0, 100 - (v_polling_mins / 60.0 * 100));

  INSERT INTO public.sla_reliability_hourly
    (bucket_hour, scope_type, scope_key, uptime_pct, realtime_availability_pct,
     degraded_minutes, forced_polling_minutes, critical_alert_count, warn_alert_count,
     failover_count, recovery_count, mean_failover_recovery_seconds, unhealthy_minutes, details)
  VALUES
    (bucket, 'platform', 'platform', v_uptime_pct, v_realtime_pct,
     v_degraded_mins, v_polling_mins, COALESCE(v_critical,0), COALESCE(v_warn,0),
     COALESCE(v_failovers,0), COALESCE(v_recoveries,0), v_recovery_avg, v_unhealthy_mins,
     '{}'::jsonb)
  ON CONFLICT (bucket_hour, scope_type, scope_key) DO UPDATE SET
    uptime_pct = EXCLUDED.uptime_pct,
    realtime_availability_pct = EXCLUDED.realtime_availability_pct,
    degraded_minutes = EXCLUDED.degraded_minutes,
    forced_polling_minutes = EXCLUDED.forced_polling_minutes,
    critical_alert_count = EXCLUDED.critical_alert_count,
    warn_alert_count = EXCLUDED.warn_alert_count,
    failover_count = EXCLUDED.failover_count,
    recovery_count = EXCLUDED.recovery_count,
    mean_failover_recovery_seconds = EXCLUDED.mean_failover_recovery_seconds,
    unhealthy_minutes = EXCLUDED.unhealthy_minutes;
  rolled := rolled + 1;

  -- ── Provider-scope (one row per known provider id involved this hour) ──
  INSERT INTO public.sla_reliability_hourly
    (bucket_hour, scope_type, scope_key, failover_count, recovery_count, details)
  SELECT
    bucket,
    'provider',
    vendor,
    COUNT(*) FILTER (WHERE action IN ('failover_engine:failover', 'failover_engine:last_resort')),
    COUNT(*) FILTER (WHERE action = 'failover_engine:failback'),
    '{}'::jsonb
  FROM public.realtime_provider_audit
  WHERE created_at >= bucket AND created_at < bucket_end AND vendor IS NOT NULL
  GROUP BY vendor
  ON CONFLICT (bucket_hour, scope_type, scope_key) DO UPDATE SET
    failover_count = EXCLUDED.failover_count,
    recovery_count = EXCLUDED.recovery_count;

  -- Prune > 90 days
  DELETE FROM public.sla_reliability_hourly WHERE bucket_hour < now() - interval '90 days';
  GET DIAGNOSTICS pruned = ROW_COUNT;

  RETURN jsonb_build_object('rolled', rolled, 'pruned', pruned, 'bucket', bucket, 'ran_at', now());
END $function$;

RESET lock_timeout;
