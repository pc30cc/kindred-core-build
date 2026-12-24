-- 378 — a product or variant written again with the version it already has is
-- applied when it says something else.
--
-- commerce_upsert_product() and commerce_upsert_variant() (148, last replaced
-- by 251) keep the product index in the store's own order: a write is applied
-- only when its entity_version, the store's "last modified", is newer than the
-- row's. The store counts whole seconds, and moves a product's stock without
-- touching that date at all, so two different states of one product can carry
-- the same version. The second was refused, and so was every later sync, which
-- sends that version again: the index kept the first name, price or stock
-- until the product was saved again.
--
-- The rule now: an older version never wins, as before; the same version is
-- applied when any stored value differs, and leaves the row untouched (its
-- updated_at too) when none does, so a full sync still rewrites nothing that
-- did not change. A deleted product still needs a newer version than its
-- deletion to come back.
--
-- Both functions are 251's, verbatim, but for that condition: same signature,
-- same result, SECURITY DEFINER, search_path, and EXECUTE for service_role
-- only.
--
-- APPLIED BY HAND on WebYar's database before the merge (CLAUDE.md,
-- "Migrations": a dry run inside BEGIN ... ROLLBACK first); RESPOK by its
-- migrator, on push. The code before and after this release calls both the
-- same way, so the order does not matter. It writes no data, locks no table,
-- opens no transaction of its own and touches no archive schema or table.
-- Re-runnable: a second run replaces the functions with themselves. No twin
-- under supabase/migrations (none since 272).

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.commerce_upsert_product(p_workspace_id uuid, p_connection_id uuid, p_external_id text, p_product_type text, p_sku text, p_title text, p_short_description text, p_canonical_url text, p_image_url text, p_currency text, p_regular_price_minor numeric, p_sale_price_minor numeric, p_effective_price_minor numeric, p_stock_state text, p_stock_quantity integer, p_categories jsonb, p_tags jsonb, p_attributes jsonb, p_is_virtual boolean, p_is_downloadable boolean, p_entity_version text)
 RETURNS TABLE(product_id uuid, written boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_id uuid;
  v_written boolean;
  v_deleted_version text;
BEGIN
  SELECT entity_version INTO v_deleted_version
    FROM public.commerce_deleted_entities
   WHERE connection_id = p_connection_id AND kind = 'product' AND external_id = p_external_id;

  IF v_deleted_version IS NOT NULL AND p_entity_version <= v_deleted_version THEN
    -- A write that left the store before the delete did. Letting it through
    -- would put a product the store no longer sells back in front of
    -- customers.
    RETURN QUERY SELECT NULL::uuid, false;
    RETURN;
  END IF;

  -- Strictly newer than the delete means the store has it again (an
  -- un-trashed product keeps its id), so the gravestone has served its turn.
  IF v_deleted_version IS NOT NULL THEN
    DELETE FROM public.commerce_deleted_entities
     WHERE connection_id = p_connection_id AND kind = 'product' AND external_id = p_external_id;
  END IF;

  INSERT INTO public.commerce_products (
    workspace_id, connection_id, external_id, product_type, sku, title,
    short_description, canonical_url, image_url, currency,
    regular_price_minor, sale_price_minor, effective_price_minor,
    stock_state, stock_quantity, categories, tags, attributes,
    is_virtual, is_downloadable, entity_version, updated_at
  ) VALUES (
    p_workspace_id, p_connection_id, p_external_id, p_product_type, p_sku, p_title,
    p_short_description, p_canonical_url, p_image_url, p_currency,
    p_regular_price_minor, p_sale_price_minor, p_effective_price_minor,
    p_stock_state, p_stock_quantity, p_categories, p_tags, p_attributes,
    p_is_virtual, p_is_downloadable, p_entity_version, now()
  )
  ON CONFLICT (connection_id, external_id) DO UPDATE SET
    product_type = EXCLUDED.product_type,
    sku = EXCLUDED.sku,
    title = EXCLUDED.title,
    short_description = EXCLUDED.short_description,
    canonical_url = EXCLUDED.canonical_url,
    image_url = EXCLUDED.image_url,
    currency = EXCLUDED.currency,
    regular_price_minor = EXCLUDED.regular_price_minor,
    sale_price_minor = EXCLUDED.sale_price_minor,
    effective_price_minor = EXCLUDED.effective_price_minor,
    stock_state = EXCLUDED.stock_state,
    stock_quantity = EXCLUDED.stock_quantity,
    categories = EXCLUDED.categories,
    tags = EXCLUDED.tags,
    attributes = EXCLUDED.attributes,
    is_virtual = EXCLUDED.is_virtual,
    is_downloadable = EXCLUDED.is_downloadable,
    entity_version = EXCLUDED.entity_version,
    updated_at = now()
  WHERE EXCLUDED.entity_version > public.commerce_products.entity_version
     -- (378) the same version is applied when it says something else.
     OR (EXCLUDED.entity_version = public.commerce_products.entity_version
         AND (
           public.commerce_products.product_type, public.commerce_products.sku,
           public.commerce_products.title, public.commerce_products.short_description,
           public.commerce_products.canonical_url, public.commerce_products.image_url,
           public.commerce_products.currency, public.commerce_products.regular_price_minor,
           public.commerce_products.sale_price_minor,
           public.commerce_products.effective_price_minor, public.commerce_products.stock_state,
           public.commerce_products.stock_quantity, public.commerce_products.categories,
           public.commerce_products.tags, public.commerce_products.attributes,
           public.commerce_products.is_virtual, public.commerce_products.is_downloadable
         ) IS DISTINCT FROM (
           EXCLUDED.product_type, EXCLUDED.sku, EXCLUDED.title, EXCLUDED.short_description,
           EXCLUDED.canonical_url, EXCLUDED.image_url, EXCLUDED.currency,
           EXCLUDED.regular_price_minor, EXCLUDED.sale_price_minor, EXCLUDED.effective_price_minor,
           EXCLUDED.stock_state, EXCLUDED.stock_quantity, EXCLUDED.categories, EXCLUDED.tags,
           EXCLUDED.attributes, EXCLUDED.is_virtual, EXCLUDED.is_downloadable
         ))
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    SELECT id INTO v_id FROM public.commerce_products WHERE connection_id = p_connection_id AND external_id = p_external_id;
    v_written := false;
  ELSE
    v_written := true;
  END IF;

  RETURN QUERY SELECT v_id, v_written;
END;
$function$;

CREATE OR REPLACE FUNCTION public.commerce_upsert_variant(p_workspace_id uuid, p_connection_id uuid, p_product_id uuid, p_external_id text, p_sku text, p_attributes jsonb, p_currency text, p_regular_price_minor numeric, p_sale_price_minor numeric, p_effective_price_minor numeric, p_stock_state text, p_stock_quantity integer, p_image_url text, p_entity_version text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_id uuid;
  v_deleted_version text;
BEGIN
  SELECT entity_version INTO v_deleted_version
    FROM public.commerce_deleted_entities
   WHERE connection_id = p_connection_id AND kind = 'variant' AND external_id = p_external_id;

  IF v_deleted_version IS NOT NULL AND p_entity_version <= v_deleted_version THEN
    RETURN false;
  END IF;

  IF v_deleted_version IS NOT NULL THEN
    DELETE FROM public.commerce_deleted_entities
     WHERE connection_id = p_connection_id AND kind = 'variant' AND external_id = p_external_id;
  END IF;

  INSERT INTO public.commerce_product_variants (
    workspace_id, connection_id, product_id, external_id, sku, attributes,
    currency, regular_price_minor, sale_price_minor, effective_price_minor,
    stock_state, stock_quantity, image_url, entity_version, updated_at
  ) VALUES (
    p_workspace_id, p_connection_id, p_product_id, p_external_id, p_sku, p_attributes,
    p_currency, p_regular_price_minor, p_sale_price_minor, p_effective_price_minor,
    p_stock_state, p_stock_quantity, p_image_url, p_entity_version, now()
  )
  ON CONFLICT (connection_id, external_id) DO UPDATE SET
    product_id = EXCLUDED.product_id,
    sku = EXCLUDED.sku,
    attributes = EXCLUDED.attributes,
    currency = EXCLUDED.currency,
    regular_price_minor = EXCLUDED.regular_price_minor,
    sale_price_minor = EXCLUDED.sale_price_minor,
    effective_price_minor = EXCLUDED.effective_price_minor,
    stock_state = EXCLUDED.stock_state,
    stock_quantity = EXCLUDED.stock_quantity,
    image_url = EXCLUDED.image_url,
    entity_version = EXCLUDED.entity_version,
    updated_at = now()
  WHERE EXCLUDED.entity_version > public.commerce_product_variants.entity_version
     -- (378) the same version is applied when it says something else.
     OR (EXCLUDED.entity_version = public.commerce_product_variants.entity_version
         AND (
           public.commerce_product_variants.product_id, public.commerce_product_variants.sku,
           public.commerce_product_variants.attributes, public.commerce_product_variants.currency,
           public.commerce_product_variants.regular_price_minor,
           public.commerce_product_variants.sale_price_minor,
           public.commerce_product_variants.effective_price_minor,
           public.commerce_product_variants.stock_state,
           public.commerce_product_variants.stock_quantity,
           public.commerce_product_variants.image_url
         ) IS DISTINCT FROM (
           EXCLUDED.product_id, EXCLUDED.sku, EXCLUDED.attributes, EXCLUDED.currency,
           EXCLUDED.regular_price_minor, EXCLUDED.sale_price_minor, EXCLUDED.effective_price_minor,
           EXCLUDED.stock_state, EXCLUDED.stock_quantity, EXCLUDED.image_url
         ))
  RETURNING id INTO v_id;

  RETURN v_id IS NOT NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.commerce_upsert_product(uuid, uuid, text, text, text, text, text, text, text, text, numeric, numeric, numeric, text, integer, jsonb, jsonb, jsonb, boolean, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commerce_upsert_product(uuid, uuid, text, text, text, text, text, text, text, text, numeric, numeric, numeric, text, integer, jsonb, jsonb, jsonb, boolean, boolean, text) TO service_role;
REVOKE ALL ON FUNCTION public.commerce_upsert_variant(uuid, uuid, uuid, text, text, jsonb, text, numeric, numeric, numeric, text, integer, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commerce_upsert_variant(uuid, uuid, uuid, text, text, jsonb, text, numeric, numeric, numeric, text, integer, text, text) TO service_role;

RESET lock_timeout;
