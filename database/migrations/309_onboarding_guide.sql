-- 309 — The getting-started guide (owner, 2026-12-20): a short welcome, a
-- spotlight tour of the panel and a setup checklist, shown once to people
-- who sign in for the first time, on both brands. Design and rules:
-- docs/operations/ONBOARDING_GUIDE.md.
--
-- public.user_onboarding: one row per person at most, written only by
-- PUT /api/onboarding (server/routes/onboarding.ts) and read only by that
-- route. A person with no row has never finished or skipped the tour, so
-- the panel offers it on their next sign-in; the row records how the tour
-- ended ('completed' or 'skipped'), the goals picked on the welcome card
-- (shown back on the checklist), the one-time tips already shown (the tour
-- of the AI section after an upgrade, `ai_unlocked`) and the workspaces
-- where the person closed the checklist. Everything else (which checklist
-- steps are done) is read live from the workspace's own data, never stored
-- here.
--
-- Only people who sign up after this file see the tour on their own (owner
-- decision, 2026-12-20): every profile that exists when it runs gets a row
-- marked 'preexisting', which the panel never opens by itself; those people
-- find the guide in their account menu ("Getting started guide"). That
-- backfill is the only data this file writes, and a second run adds
-- nothing (ON CONFLICT DO NOTHING; a person who already has a row keeps it).
--
-- The guide has one switch per brand: the platform feature flag
-- `onboarding_guide` (Super Admin → Feature flags), on when this file adds
-- it. Off: nothing opens by itself and the menu entry is hidden. A missing
-- flag reads as off, so a database without this file shows no guide.
--
-- Server-only, like 295 and 308: RLS on, nothing for PUBLIC, anon or
-- authenticated, everything for service_role (the backend's role). No
-- SECURITY DEFINER function. The row goes with its person
-- (admin_delete_user deletes the profile; the foreign key cascades).
--
-- admin_reset_identity_tables() is re-created (110's list, verbatim, plus
-- 'user_onboarding'): Super Admin's purges keep people and their accounts,
-- so they keep whether each person has seen the guide. It keeps 239's
-- search_path (CREATE OR REPLACE resets a function's SET options) and its
-- grants (CREATE OR REPLACE keeps them: EXECUTE for service_role only).
--
-- Before this file the route answers `available: false` and the panel shows
-- no guide and no menu entry; PUT answers 409 migration_required. So the
-- order of this file and the code is safe either way.
--
-- Rollout: applied by hand on WebYar BEFORE the merge of the code that uses
-- it (CLAUDE.md, Migrations), after a dry run inside BEGIN … ROLLBACK; by its
-- migrator on RESPOK, on push. Re-runnable: a second run finds the table, its
-- constraints, its policy, its rows and the flag and changes nothing. It
-- opens no transaction of its own and touches no financial table or archive
-- schema. Like 284 to 308, it sets lock_timeout 5s itself (the foreign key
-- takes a SHARE ROW EXCLUSIVE lock on profiles for a moment; the table is
-- new, so no row is checked).

SET lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.user_onboarding (
  user_id          uuid        NOT NULL,
  tour_outcome     text,
  tour_version     smallint    NOT NULL DEFAULT 1,
  tour_finished_at timestamptz,
  goals            text[]      NOT NULL DEFAULT '{}'::text[],
  tips_seen        text[]      NOT NULL DEFAULT '{}'::text[],
  checklist_hidden uuid[]      NOT NULL DEFAULT '{}'::uuid[],
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_onboarding_pkey PRIMARY KEY (user_id),
  CONSTRAINT user_onboarding_user_fkey FOREIGN KEY (user_id)
    REFERENCES public.profiles (id) ON DELETE CASCADE,
  CONSTRAINT user_onboarding_outcome_check
    CHECK (tour_outcome IS NULL OR tour_outcome IN ('completed', 'skipped', 'preexisting')),
  CONSTRAINT user_onboarding_version_check CHECK (tour_version BETWEEN 1 AND 100),
  CONSTRAINT user_onboarding_goals_check CHECK (cardinality(goals) <= 8),
  CONSTRAINT user_onboarding_tips_check CHECK (cardinality(tips_seen) <= 32),
  CONSTRAINT user_onboarding_hidden_check CHECK (cardinality(checklist_hidden) <= 64)
);

COMMENT ON TABLE public.user_onboarding IS
  'The getting-started guide, per person: how the tour ended (NULL: never; preexisting: the account existed before the guide), the goals picked, one-time tips shown and the workspaces where the checklist was closed. Written by PUT /api/onboarding only. Server-only. Migration 309.';

DO $m309$
BEGIN
  ALTER TABLE public.user_onboarding ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON public.user_onboarding FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON public.user_onboarding FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON public.user_onboarding FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT ALL ON public.user_onboarding TO service_role;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'user_onboarding'
         AND policyname = 'service_role_only'
    ) THEN
      CREATE POLICY service_role_only ON public.user_onboarding
        FOR ALL TO service_role USING (true) WITH CHECK (true);
    END IF;
  END IF;
END
$m309$;

-- ─── Everyone who exists now: the guide never opens by itself ────────────
INSERT INTO public.user_onboarding (user_id, tour_outcome)
SELECT p.id, 'preexisting' FROM public.profiles p
ON CONFLICT (user_id) DO NOTHING;

-- ─── The brand's switch, on (Super Admin → Feature flags) ───────────────
-- feature_flags' UNIQUE (workspace_id, key) does not stop a second NULL
-- workspace row, hence the NOT EXISTS.
INSERT INTO public.feature_flags (key, enabled, description)
SELECT 'onboarding_guide', true,
       'Getting-started guide: welcome, panel tour and setup checklist on a person''s first sign-in (migration 309)'
WHERE NOT EXISTS (
  SELECT 1 FROM public.feature_flags WHERE workspace_id IS NULL AND key = 'onboarding_guide'
);

-- ─── Super Admin's purges keep who has seen the guide ────────────────────
-- 110's list, verbatim, plus 'user_onboarding'.
CREATE OR REPLACE FUNCTION public.admin_reset_identity_tables()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT array[
    'profiles','user_credentials','user_roles','accounts','account_members',
    'auth_sessions','user_notification_prefs','user_availability_prefs',
    'user_phone_verifications',
    -- the getting-started guide, per person (309)
    'user_onboarding'
  ]::text[]
$$;
