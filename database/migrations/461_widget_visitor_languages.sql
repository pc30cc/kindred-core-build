-- 461 — The languages visitors read the widgets in (docs/visitor-widget/P2A.md).
--
--   widget_edition_settings.visitor_languages   the Super Admin's list per
--     edition, { enabled: [ids], fallback: id | null }
--     (shared/visitorLanguages.ts); {} = not set up, which is every platform
--     now: the widgets speak the languages they speak today;
--   widget_settings.widget_languages            which of them one workspace
--     offers its visitors while its widget is on "Automatic"; NULL = all of
--     them, which is every workspace now;
--   widget_default_locale of the call center (platform and workspace): held
--     to the shape of a language tag instead of the three languages it knew
--     (en, fa, tr). The API keeps deciding which ones a widget may speak.
--
-- No table, so nothing for the purge lists of 331; no function, no grant:
-- both tables keep the policies they have. Before this file the two saves
-- answer 409 (`visitor_languages_migration_required`) and the widgets are as
-- they were.
--
-- Rollout: applied by hand on WebYar BEFORE the merge (CLAUDE.md,
-- Migrations), after a dry run inside BEGIN … ROLLBACK; by its migrator on
-- RESPOK, on push. Re-runnable, no transaction of its own, writes no data
-- beyond the columns' defaults, touches no financial table or archive
-- schema. No twin under supabase/migrations (that pairing ended at 249).
-- Way back: the older code ignores both columns. It knows no call center
-- default but en, fa and tr, and reads any other as English; nothing has to
-- be dropped.

SET lock_timeout = '5s';

ALTER TABLE public.widget_edition_settings
  ADD COLUMN IF NOT EXISTS visitor_languages jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.widget_settings
  ADD COLUMN IF NOT EXISTS widget_languages text[];

DO $m461$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.widget_edition_settings'::regclass AND conname = 'widget_edition_settings_visitor_languages_check'
  ) THEN
    ALTER TABLE public.widget_edition_settings
      ADD CONSTRAINT widget_edition_settings_visitor_languages_check
      CHECK (jsonb_typeof(visitor_languages) = 'object' AND octet_length(visitor_languages::text) <= 4096);
  END IF;

  -- NULL, or 1 to 60 of them: "none" is not a choice (a widget speaks some language).
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.widget_settings'::regclass AND conname = 'widget_settings_widget_languages_check'
  ) THEN
    ALTER TABLE public.widget_settings
      ADD CONSTRAINT widget_settings_widget_languages_check
      CHECK (widget_languages IS NULL
             OR (cardinality(widget_languages) BETWEEN 1 AND 60 AND array_position(widget_languages, NULL) IS NULL));
  END IF;

  -- The two call center checks, by the names 239 gave them.
  IF EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.platform_call_center_settings'::regclass
       AND conname = 'platform_call_center_settings_widget_default_locale_check'
       AND pg_get_constraintdef(oid) LIKE '%''fa''%'
  ) THEN
    ALTER TABLE public.platform_call_center_settings
      DROP CONSTRAINT platform_call_center_settings_widget_default_locale_check;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.platform_call_center_settings'::regclass
       AND conname = 'platform_call_center_settings_widget_default_locale_check'
  ) THEN
    ALTER TABLE public.platform_call_center_settings
      ADD CONSTRAINT platform_call_center_settings_widget_default_locale_check
      CHECK (widget_default_locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$');
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.call_center_settings'::regclass
       AND conname = 'call_center_settings_widget_default_locale_check'
       AND pg_get_constraintdef(oid) LIKE '%''fa''%'
  ) THEN
    ALTER TABLE public.call_center_settings
      DROP CONSTRAINT call_center_settings_widget_default_locale_check;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.call_center_settings'::regclass
       AND conname = 'call_center_settings_widget_default_locale_check'
  ) THEN
    ALTER TABLE public.call_center_settings
      ADD CONSTRAINT call_center_settings_widget_default_locale_check
      CHECK (widget_default_locale IS NULL OR widget_default_locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$');
  END IF;
END
$m461$;

COMMENT ON COLUMN public.widget_edition_settings.visitor_languages IS
  'The languages visitors may read the widgets in, { enabled: [ids], fallback: id | null } (shared/visitorLanguages.ts); {} = not set up: today''s languages. Migration 461.';
COMMENT ON COLUMN public.widget_settings.widget_languages IS
  'The languages of the platform''s list this workspace offers its visitors while widget_language is ''auto''; NULL = all of them. Migration 461.';

RESET lock_timeout;
