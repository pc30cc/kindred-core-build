-- 323 — an operator's first availability row says what their page showed.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), BEFORE the merge of
-- the code that follows it, per CLAUDE.md "Migrations": a dry run inside
-- BEGIN … ROLLBACK first. RESPOK's migrator applies it on push.
--
-- What was wrong: an operator without a row in user_availability_prefs is
-- shown a time zone from their language (or browser) and all seven days
-- 09:00-18:00 (server/routes/availability.ts). Their first save writes only
-- the field they changed, so the columns' defaults filled the rest: zone UTC,
-- Saturday on without hours, Sunday off. The personal schedule then ran on
-- hours nobody chose.
--
-- What it does:
--   1. timezone may be NULL and has no default: NULL means "never picked".
--      The backend answers the zone of the operator's language (or browser)
--      for it, and stores one with the change that starts the schedule. The
--      code running today reads NULL the same way (its page falls back to the
--      language's zone, the resolver to UTC).
--   2. weekly_schedule's default is the week the page shows: every day
--      09:00-18:00.
--   3. The rows that hold exactly the old defaults (zone UTC and that week)
--      while the schedule is OFF get the new ones: nobody set them, and with
--      the schedule off neither is read, so no one's availability changes.
--      Rows with the schedule ON are in force and are left as they are; to
--      list them:
--        SELECT user_id FROM public.user_availability_prefs
--         WHERE schedule_enabled AND timezone = 'UTC'
--           AND weekly_schedule->'sat' = '{"enabled": true, "intervals": []}'
--           AND weekly_schedule->'sun' = '{"enabled": false, "intervals": []}';
--
-- Writes data: only step 3 (at most one small row per operator). A second run
-- finds nothing left to write.
--
-- Locks: DROP NOT NULL and the defaults are catalogue changes only (no
-- rewrite, no scan), ACCESS EXCLUSIVE for an instant. The file sets
-- lock_timeout 5s itself (RESPOK's migrator runs without PGOPTIONS). Row
-- security, policies and grants are unchanged; it touches no archive schema
-- or table. Needs nothing newer than 282.

SET lock_timeout = '5s';

ALTER TABLE public.user_availability_prefs
  ALTER COLUMN timezone DROP NOT NULL,
  ALTER COLUMN timezone DROP DEFAULT,
  ALTER COLUMN weekly_schedule SET DEFAULT '{
    "mon": {"enabled": true, "intervals": [{"from": "09:00", "to": "18:00"}]},
    "tue": {"enabled": true, "intervals": [{"from": "09:00", "to": "18:00"}]},
    "wed": {"enabled": true, "intervals": [{"from": "09:00", "to": "18:00"}]},
    "thu": {"enabled": true, "intervals": [{"from": "09:00", "to": "18:00"}]},
    "fri": {"enabled": true, "intervals": [{"from": "09:00", "to": "18:00"}]},
    "sat": {"enabled": true, "intervals": [{"from": "09:00", "to": "18:00"}]},
    "sun": {"enabled": true, "intervals": [{"from": "09:00", "to": "18:00"}]}
  }'::jsonb;

COMMENT ON COLUMN public.user_availability_prefs.timezone IS
  'IANA zone the weekly schedule is read in. NULL: the operator never picked one, and is shown the default of their language or browser. Migration 323.';

UPDATE public.user_availability_prefs
   SET timezone = NULL,
       weekly_schedule = DEFAULT
 WHERE NOT schedule_enabled
   AND timezone = 'UTC'
   AND weekly_schedule = '{
    "mon": {"enabled": true, "intervals": [{"from": "09:00", "to": "18:00"}]},
    "tue": {"enabled": true, "intervals": [{"from": "09:00", "to": "18:00"}]},
    "wed": {"enabled": true, "intervals": [{"from": "09:00", "to": "18:00"}]},
    "thu": {"enabled": true, "intervals": [{"from": "09:00", "to": "18:00"}]},
    "fri": {"enabled": true, "intervals": [{"from": "09:00", "to": "18:00"}]},
    "sat": {"enabled": true, "intervals": []},
    "sun": {"enabled": false, "intervals": []}
  }'::jsonb;
