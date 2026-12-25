-- 416f — The built-in heap alert compares the heap with its limit.
--
-- The alert rule `heap_usage_high` compared the used heap with the heap V8
-- has reserved so far. V8 keeps that only a little above what is used, so an
-- idle, healthy server reads 0.75 to 0.97 and the alert stood at critical,
-- which puts the platform in degraded mode. It now uses the measure the
-- server has for this (server/services/observability/collector/
-- processCollector.ts, 'heap_used_over_limit'): used heap / V8's limit for
-- the process, which rises only when memory really runs out. The thresholds,
-- the window and the switch stay as they are, an admin's changes included.
--
-- WRITES DATA: that one row of alert_rules, only while it still carries the
-- old measure, and the rule's open alert (one row), which is resolved with the
-- same columns the server writes when an alert ends; the action it started
-- ends with it on the next pass. A second run changes nothing.
--
-- Needs nothing: the running code already knows the measure. Applied by hand
-- on WebYar's database (CLAUDE.md, "Migrations": a dry run inside BEGIN …
-- ROLLBACK first); RESPOK by its migrator, on push. No twin under
-- supabase/migrations (none since 272). It opens no transaction of its own.

SET lock_timeout = '5s';

WITH rule AS (
  UPDATE public.alert_rules
     SET metric = 'heap_used_over_limit',
         description = 'avg(heap_used) / V8 heap limit. Threshold is a fraction (0..1).'
   WHERE slug = 'heap_usage_high'
     AND kind = 'process_ratio'
     AND metric = 'heap_used_over_total'
  RETURNING id
)
UPDATE public.alert_events e
   SET state = 'resolved',
       resolved_at = now(),
       details = e.details || jsonb_build_object('resolved', jsonb_build_object('at', now(), 'reason', 'measure_changed')),
       webhook_status = 'pending',
       webhook_attempts = 0,
       webhook_last_attempt_at = NULL
  FROM rule
 WHERE e.rule_id = rule.id
   AND e.state = 'open';

RESET lock_timeout;
