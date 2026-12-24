-- 416d — An auto action the Super Admin ended stays ended.
--
-- activate_auto_actions() started an action again as soon as its cooldown,
-- counted from the action's start, was over: an action that had run for longer
-- than that came back on the next pass, a minute after the Super Admin had
-- ended it, because its alert was still open. An override now answers every
-- alert that was open when it was made: the action starts again only for an
-- alert that fires later. The same rule for the action any critical alert
-- starts, and for the enforcement rules, is in the code
-- (server/services/observability/autoActions.ts and enforcementEngine.ts).
--
-- Everything else in the function is as it was; the signature, SECURITY
-- DEFINER, search_path and grants (EXECUTE for service_role only) are kept. A
-- small index holds the overridden actions, which both look for every minute.
-- It writes no data.
--
-- Needs nothing and may be applied before or after the code (CLAUDE.md,
-- "Migrations": by hand on WebYar after a dry run inside BEGIN … ROLLBACK; by
-- its migrator on RESPOK, on push). Re-runnable. No twin under
-- supabase/migrations (none since 272). It opens no transaction of its own.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.activate_auto_actions()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_def RECORD;
  v_alert RECORD;
  v_active RECORD;
  v_last_started TIMESTAMPTZ;
  v_last_override TIMESTAMPTZ;
  v_expired INTEGER := 0;
  v_activated INTEGER := 0;
  v_resolved INTEGER := 0;
  v_now TIMESTAMPTZ := now();
BEGIN
  -- Step A: auto-expire any active action past its expires_at.
  UPDATE public.auto_action_events
     SET state = 'expired',
         ended_at = v_now,
         ended_reason = 'expired'
   WHERE state = 'active'
     AND expires_at <= v_now;
  GET DIAGNOSTICS v_expired = ROW_COUNT;

  -- Step B: auto-resolve any active action whose trigger alert is no longer open.
  UPDATE public.auto_action_events e
     SET state = 'resolved',
         ended_at = v_now,
         ended_reason = 'alert_resolved'
   WHERE e.state = 'active'
     AND e.trigger_alert_event_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM public.alert_events a
        WHERE a.id = e.trigger_alert_event_id
          AND a.state = 'open'
     );
  GET DIAGNOSTICS v_resolved = ROW_COUNT;

  -- Step C: try to activate enabled definitions whose trigger alert is open.
  FOR v_def IN
    SELECT * FROM public.auto_action_definitions
     WHERE enabled = TRUE
       AND trigger_rule_slug IS NOT NULL
  LOOP
    -- Skip if already active for this definition.
    SELECT 1 INTO v_active
      FROM public.auto_action_events
     WHERE definition_id = v_def.id
       AND state = 'active'
     LIMIT 1;
    IF FOUND THEN
      CONTINUE;
    END IF;

    -- Cooldown gate: require last activation older than cooldown_seconds.
    SELECT MAX(started_at) INTO v_last_started
      FROM public.auto_action_events
     WHERE definition_id = v_def.id;
    IF v_last_started IS NOT NULL
       AND v_last_started > v_now - make_interval(secs => v_def.cooldown_seconds) THEN
      CONTINUE;
    END IF;

    -- An admin who ended this action answered every alert open at that time.
    SELECT MAX(ended_at) INTO v_last_override
      FROM public.auto_action_events
     WHERE definition_id = v_def.id
       AND state = 'overridden';

    -- Find a matching open alert at or above min_severity.
    SELECT * INTO v_alert
      FROM public.alert_events
     WHERE rule_slug = v_def.trigger_rule_slug
       AND state = 'open'
       AND (v_last_override IS NULL OR fired_at > v_last_override)
       AND (
         v_def.min_severity = 'warn'
         OR severity = 'critical'
       )
     ORDER BY fired_at DESC
     LIMIT 1;
    IF NOT FOUND THEN
      CONTINUE;
    END IF;

    INSERT INTO public.auto_action_events (
      definition_id, action_slug, action_type,
      trigger_rule_slug, trigger_alert_event_id, trigger_severity,
      state, started_at, expires_at, details
    ) VALUES (
      v_def.id, v_def.slug, v_def.action_type,
      v_def.trigger_rule_slug, v_alert.id, v_alert.severity,
      'active', v_now,
      v_now + make_interval(secs => v_def.max_duration_seconds),
      jsonb_build_object(
        'metric_value', v_alert.metric_value,
        'threshold_value', v_alert.threshold_value,
        'window_seconds', v_alert.window_seconds
      )
    );
    v_activated := v_activated + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'expired', v_expired,
    'resolved', v_resolved,
    'activated', v_activated,
    'ran_at', v_now
  );
END;
$function$;

CREATE INDEX IF NOT EXISTS auto_action_events_overridden_idx
  ON public.auto_action_events (definition_id, ended_at DESC)
  WHERE state = 'overridden';

RESET lock_timeout;
