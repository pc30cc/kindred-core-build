-- 461c — Booking links and the languages in preview (docs/visitor-widget/P2C.md).
--
--   widget_settings.booking_url           the page a workspace's "book a time"
--     topic opens; NULL = none, which is every workspace now: the topic starts
--     a conversation;
--   widget_edition_settings.booking_url   the same for the platform's own
--     workspace, per edition, set by the Super Admin; NULL = none. A
--     customer's widget never gets it (shared/widgetBooking.ts);
--   widget_edition_settings.visitor_languages.preview   the languages only the
--     Super Admin sees, inside the panel. No new column: a key of 461's
--     object, held here to being a list. What 461 stored has no such key and
--     stays as it is.
--
-- The links are https here too, whatever wrote them; the API takes at most 300
-- characters (shared/publicLink.ts).
--
-- No table, so nothing for the purge lists of 331; no function, no grant:
-- both tables keep the policies they have. Before this file a save of a
-- booking link answers 409 (`booking_migration_required`) and everything else
-- is as before.
--
-- Rollout: applied by hand on WebYar BEFORE the merge (CLAUDE.md,
-- Migrations), after a dry run inside BEGIN … ROLLBACK; by its migrator on
-- RESPOK, on push. Re-runnable, no transaction of its own, writes no data,
-- touches no financial table or archive schema. No twin under
-- supabase/migrations (that pairing ended at 249).
-- Way back: the older code ignores both columns and the preview key, but its
-- save of the visitor languages writes the object without `preview` (the
-- languages in preview are then off, never public). Nothing has to be dropped.

SET lock_timeout = '5s';

ALTER TABLE public.widget_settings
  ADD COLUMN IF NOT EXISTS booking_url text;

ALTER TABLE public.widget_edition_settings
  ADD COLUMN IF NOT EXISTS booking_url text;

DO $m461c$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.widget_settings'::regclass AND conname = 'widget_settings_booking_url_check'
  ) THEN
    ALTER TABLE public.widget_settings
      ADD CONSTRAINT widget_settings_booking_url_check
      CHECK (booking_url IS NULL OR (booking_url ~ '^https://[^[:space:]]+$' AND length(booking_url) <= 2048));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.widget_edition_settings'::regclass AND conname = 'widget_edition_settings_booking_url_check'
  ) THEN
    ALTER TABLE public.widget_edition_settings
      ADD CONSTRAINT widget_edition_settings_booking_url_check
      CHECK (booking_url IS NULL OR (booking_url ~ '^https://[^[:space:]]+$' AND length(booking_url) <= 2048));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.widget_edition_settings'::regclass AND conname = 'widget_edition_settings_visitor_languages_preview_check'
  ) THEN
    ALTER TABLE public.widget_edition_settings
      ADD CONSTRAINT widget_edition_settings_visitor_languages_preview_check
      CHECK (NOT (visitor_languages ? 'preview') OR jsonb_typeof(visitor_languages -> 'preview') = 'array');
  END IF;
END
$m461c$;

COMMENT ON COLUMN public.widget_settings.booking_url IS
  'The https page the chat widget''s "book a time" topic opens; NULL = the topic starts a conversation. Migration 461c.';
COMMENT ON COLUMN public.widget_edition_settings.booking_url IS
  'The booking page of the platform''s own workspace, per edition; never given to a customer''s widget. Migration 461c.';
COMMENT ON COLUMN public.widget_edition_settings.visitor_languages IS
  'The languages visitors may read the widgets in, { enabled: [ids], preview?: [ids], fallback: id | null } (shared/visitorLanguages.ts); {} = not set up: today''s languages; `preview` is read by the Super Admin''s page only. Migrations 461, 461c.';

RESET lock_timeout;
