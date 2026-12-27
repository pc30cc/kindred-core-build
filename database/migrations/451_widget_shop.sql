-- 451 — Shopping inside the chat (docs/visitor-widget/P4.md).
--
--   widget_settings.shop_cards_enabled     product cards of the connected store;
--   widget_settings.shop_cart_enabled      "Add to cart" on those cards;
--   widget_settings.shop_coupons_enabled   the workspace's coupons as a card;
--   workspace_coupons                      the coupons a workspace writes: the
--     code of its own shop, a title, the terms, when it is offered. A message
--     names a coupon by its id only; the code is read when a visitor looks at
--     it, and never after the coupon ended or was turned off.
--
-- All three switches are off. A plan key stands above each of them
-- (shared/visitorWidgetPlanKeys.ts); no plan has one, and none is named here.
--
-- store_origin (a shop's https origin) keeps a coupon to that shop's pages; it
-- is an origin and not a connection's id, so that connecting the shop again
-- loses nothing. `version` counts the saves, so that two editors never
-- overwrite each other. created_by and updated_by are cleared with a deleted
-- member by 413, by NAME: keep the names.
--
-- Nothing about the cart is stored here: the store's own plugin keeps its
-- ledger in the store's database.
--
-- Server-only (service_role); in the settings purge list of 331. A coupon's
-- translations (449d) are deleted with it by the trigger below.
-- Before this file nothing of it is offered; a save answers 409
-- (shop_migration_required).
--
-- Needs 169, 331, 413 and 449d.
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
  ADD COLUMN IF NOT EXISTS shop_cards_enabled   boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS shop_cart_enabled    boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS shop_coupons_enabled boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.widget_settings.shop_cards_enabled IS
  'The chat shows products of the connected store as cards. Migration 451.';
COMMENT ON COLUMN public.widget_settings.shop_cart_enabled IS
  'A product card offers "Add to cart" where the store''s own plugin allows it; nothing without shop_cards_enabled. Migration 451.';
COMMENT ON COLUMN public.widget_settings.shop_coupons_enabled IS
  'The workspace''s coupons may be shown in the chat. Migration 451.';

-- 2. The coupons.
CREATE TABLE IF NOT EXISTS public.workspace_coupons (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  code         text NOT NULL CHECK (char_length(code) BETWEEN 1 AND 50 AND code !~ '[[:space:][:cntrl:]]'),
  title        text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 80),
  terms        text NOT NULL DEFAULT '' CHECK (char_length(terms) <= 500),
  success      text NOT NULL DEFAULT '' CHECK (char_length(success) <= 160),
  store_origin text CHECK (store_origin IS NULL OR (store_origin ~ '^https?://[^/[:space:]]+$' AND char_length(store_origin) <= 300)),
  starts_at    timestamptz,
  ends_at      timestamptz,
  enabled      boolean NOT NULL DEFAULT false,
  version      integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by   uuid,
  updated_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT workspace_coupons_dates CHECK (starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS idx_workspace_coupons_workspace ON public.workspace_coupons (workspace_id, created_at DESC);
COMMENT ON TABLE public.workspace_coupons IS
  'Coupons a workspace offers in its chat widget (shared/widgetShop.ts). The code is the shop''s own; nothing here makes or changes one there. Server only.';

DO $m451$
BEGIN
  ALTER TABLE public.workspace_coupons ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON public.workspace_coupons FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON public.workspace_coupons FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON public.workspace_coupons FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT ALL ON public.workspace_coupons TO service_role;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'workspace_coupons' AND policyname = 'service_role_only') THEN
      CREATE POLICY service_role_only ON public.workspace_coupons FOR ALL TO service_role USING (true) WITH CHECK (true);
    END IF;
  END IF;
END $m451$;

-- 3. A deleted coupon takes its translations along.
CREATE OR REPLACE FUNCTION public.tg_drop_coupon_translations()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp
AS $fn_drop$
BEGIN
  DELETE FROM workspace_content_translations t
   WHERE t.workspace_id = OLD.workspace_id AND t.kind = 'shop_coupon' AND t.item_id = OLD.id::text;
  RETURN OLD;
END;
$fn_drop$;
DO $m451$
BEGIN
  REVOKE ALL ON FUNCTION public.tg_drop_coupon_translations() FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON FUNCTION public.tg_drop_coupon_translations() FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON FUNCTION public.tg_drop_coupon_translations() FROM authenticated; END IF;
END $m451$;
DROP TRIGGER IF EXISTS trg_drop_coupon_translations ON public.workspace_coupons;
CREATE TRIGGER trg_drop_coupon_translations AFTER DELETE ON public.workspace_coupons
  FOR EACH ROW EXECUTE FUNCTION public.tg_drop_coupon_translations();

-- 4. Super Admin → Database (331): written by hand, kept by the data-only purge.
DO $purge$
DECLARE _tables text[];
BEGIN
  IF to_regprocedure('public.admin_reset_settings_tables()') IS NULL THEN RETURN; END IF;
  SELECT public.admin_reset_settings_tables() INTO _tables;
  IF NOT ('workspace_coupons' = ANY (_tables)) THEN
    EXECUTE format('CREATE OR REPLACE FUNCTION public.admin_reset_settings_tables() RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = public AS $list$ SELECT %L::text[] $list$',
      array_append(_tables, 'workspace_coupons'));
  END IF;
END $purge$;

RESET lock_timeout;
