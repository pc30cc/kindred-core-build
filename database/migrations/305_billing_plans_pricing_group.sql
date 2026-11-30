-- 305 — a plan's pricing-page tab and its «پیشنهادی» (Most popular) badge
-- (owner, 2026-11-30).
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), BEFORE the merge of
-- the code that reads them, per CLAUDE.md "Migrations": a dry run inside
-- BEGIN … ROLLBACK first. RESPOK's migrator applies it on push. It writes no
-- data beyond the two columns' defaults; a second run changes nothing.
--
-- The pricing pages of WebYar (webyarlanding) and RESPOK (spok) show the
-- plans in two tabs, «پشتیبانی انسانی» (Human support) and «انسان + هوش
-- مصنوعی» (Human + AI); each site chooses its default tab in its own admin.
-- The Super Admin puts each plan in one tab and marks the plans that wear the
-- badge (Super Admin → Plans: the chip and the star on each plan card, and
-- the plan editor), instead of the sites guessing the middle plan.
--
-- 1. pricing_group: 'human' | 'human_ai'. Every existing plan lands in
--    'human' until the Super Admin moves it; a site shows the tabs only while
--    both tabs have a plan, so nothing changes on the sites until then.
-- 2. is_popular: the badge; any number of plans may wear it. false for every
--    existing plan.
--
-- GET /api/plans returns both; until this file is applied it reads the
-- columns it had before and answers 'human' and false
-- (server/routes/plans.ts, server/lib/missingColumn.ts). Both columns are
-- constant defaults, so adding them rewrites no row (PostgreSQL 11+).

ALTER TABLE public.billing_plans
  ADD COLUMN IF NOT EXISTS pricing_group text NOT NULL DEFAULT 'human';

ALTER TABLE public.billing_plans
  ADD COLUMN IF NOT EXISTS is_popular boolean NOT NULL DEFAULT false;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'billing_plans_pricing_group_check'
       AND conrelid = 'public.billing_plans'::regclass
  ) THEN
    ALTER TABLE public.billing_plans
      ADD CONSTRAINT billing_plans_pricing_group_check
        CHECK (pricing_group IN ('human', 'human_ai'));
  END IF;
END $$;

COMMENT ON COLUMN public.billing_plans.pricing_group IS
  'The pricing page tab the plan is shown in: human (Human support) or human_ai (Human + AI). Set by the Super Admin; migration 305.';

COMMENT ON COLUMN public.billing_plans.is_popular IS
  'The plan wears the Most popular («پیشنهادی») badge on the pricing pages and the plan picker. Set by the Super Admin; any number of plans may; migration 305.';
