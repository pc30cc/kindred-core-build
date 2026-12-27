-- 454 — Calls from the chat, and a screen shown in a call
-- (docs/visitor-widget/P7.md).
--
--   widget_settings.call_actions_enabled        the chat offers the call
--     center's voice call, video call and callback;
--   widget_settings.call_screen_share_enabled   a screen may be shown in a
--     live call, of the chat and of the call center;
--   call_sessions.screen_share                  who shows a screen in this call
--     right now, or NULL (shared/callScreenShare.ts StoredScreenShare: which
--     side, its opaque identity in the room, its connection, since when; never
--     a user's id or name). One value, so one holder at a time.
--
-- Both switches are off. A plan key stands above each of them
-- (shared/visitorWidgetPlanKeys.ts); no plan has one, and none is named here.
-- Sharing also needs the platform's own switch, which is there since 239 and
-- off (platform_call_center_settings.screen_share_enabled).
--
-- A call that is recorded shares no screen, and one that shares is not
-- recorded. The server holds that with two conditional updates of the same
-- row (server/services/calls/screenShare.ts, recordingStart.ts), so no trigger
-- does. The trigger here only ends a share with its call: a call ends in many
-- places, and none of them has to know.
--
-- Before this file neither is offered; a save answers 409
-- (calls_migration_required).
--
-- Needs 016a, 239 and 298. Adds no table, so no purge list changes.
--
-- Rollout: applied by hand on WebYar BEFORE the merge (CLAUDE.md, Migrations),
-- after a dry run inside BEGIN … ROLLBACK; by its migrator on RESPOK, on push.
-- Re-runnable, no transaction of its own, writes no data, touches no financial
-- table or archive schema. No twin under supabase/migrations (that pairing
-- ended at 249).
-- Way back: the older code reads none of it. Nothing has to be dropped.

SET lock_timeout = '5s';

-- 1. The switches.
ALTER TABLE public.widget_settings
  ADD COLUMN IF NOT EXISTS call_actions_enabled      boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS call_screen_share_enabled boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.widget_settings.call_actions_enabled IS
  'The chat offers the call center''s voice call, video call and callback, where the call widget itself is on the page and allows them. Migration 454.';
COMMENT ON COLUMN public.widget_settings.call_screen_share_enabled IS
  'A screen may be shown in this workspace''s live calls; the platform''s own switch is needed too. Migration 454.';

-- 2. Who shows a screen in a call.
ALTER TABLE public.call_sessions
  ADD COLUMN IF NOT EXISTS screen_share jsonb;
COMMENT ON COLUMN public.call_sessions.screen_share IS
  'Who shows a screen in this call now (shared/callScreenShare.ts StoredScreenShare), NULL for nobody. Server only: no route answers it. Migration 454.';

-- 3. A call that is over shows nothing.
CREATE OR REPLACE FUNCTION public.tg_call_sessions_share_ends()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp
AS $fn_share$
BEGIN
  NEW.screen_share := NULL;
  RETURN NEW;
END;
$fn_share$;
DO $m454$
BEGIN
  REVOKE ALL ON FUNCTION public.tg_call_sessions_share_ends() FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON FUNCTION public.tg_call_sessions_share_ends() FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON FUNCTION public.tg_call_sessions_share_ends() FROM authenticated; END IF;
END $m454$;
DROP TRIGGER IF EXISTS trg_call_sessions_share_ends ON public.call_sessions;
CREATE TRIGGER trg_call_sessions_share_ends
  BEFORE UPDATE OF state, screen_share ON public.call_sessions
  FOR EACH ROW
  WHEN (NEW.screen_share IS NOT NULL AND NEW.state IN ('ended', 'failed', 'cancelled', 'missed'))
  EXECUTE FUNCTION public.tg_call_sessions_share_ends();

RESET lock_timeout;
