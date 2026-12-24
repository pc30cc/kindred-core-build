-- 416b — The built-in uptime rule names the platform's uptime SLO.
--
-- The enforcement rule `platform_uptime_breach_degraded` watched an SLO called
-- 'platform_uptime'; the SLO's name is 'platform_uptime_24h'
-- (slo_definitions), so the rule was shown as on and could never act. It now
-- names the SLO that exists.
--
-- With the name repaired the rule would act for the first time: one hour with
-- more than half a minute of degraded mode would put the whole platform in
-- degraded mode again for most of the hour after it. That is the Super
-- Admin's choice, so the file leaves the rule switched off (Super Admin →
-- Enforcement, where it can be switched on), which is how the platform has
-- behaved until now. 416 keeps the time such a rule adds out of the uptime
-- figure, so it cannot keep itself going.
--
-- WRITES DATA: that one row of enforcement_rules, and only while it still
-- carries the old name: a second run changes nothing, and what the Super Admin
-- sets later stays. The trigger that pins a built-in rule's shape is set aside
-- for the one statement.
--
-- Needs nothing; after 416 by its number. The running code does not depend on
-- it. Applied by hand on WebYar's database (CLAUDE.md, "Migrations": a dry run
-- inside BEGIN … ROLLBACK first); RESPOK by its migrator, on push. No twin
-- under supabase/migrations (none since 272). It opens no transaction of its
-- own.

SET lock_timeout = '5s';

DO $rule$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.enforcement_rules
     WHERE slug = 'platform_uptime_breach_degraded'
       AND condition_json->>'slo_slug' = 'platform_uptime'
  ) THEN
    RETURN;
  END IF;

  ALTER TABLE public.enforcement_rules DISABLE TRIGGER enforcement_rules_protect_builtin_t;
  UPDATE public.enforcement_rules
     SET condition_json = jsonb_set(condition_json, '{slo_slug}', '"platform_uptime_24h"'),
         enabled = false
   WHERE slug = 'platform_uptime_breach_degraded'
     AND condition_json->>'slo_slug' = 'platform_uptime';
  ALTER TABLE public.enforcement_rules ENABLE TRIGGER enforcement_rules_protect_builtin_t;
END $rule$;

RESET lock_timeout;
