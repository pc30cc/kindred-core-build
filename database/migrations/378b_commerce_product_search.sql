-- 378b — a shopper's question finds the product it names, however many
-- products share a word with it and whatever keyboard either side typed on.
--
-- The assistant's product search (server/services/commerce/productIndex.ts)
-- matched any of the shopper's words and read the most recently changed rows
-- of the matches, 4 to 60 of them, before ranking: in a shop with more phones
-- than that, «گوشی سامسونگ گلکسی S24» came back as some other phone. And the
-- index held the words exactly as the store typed them, so «گوشي» (Arabic
-- yeh) did not find «گوشی», «۱۵» not «15», «تیشرت» not «تی‌شرت».
--
-- 1. commerce_product_search_vector(title, short_description, sku): the words
--    of a product as typed (what search_text held until now, and what the code
--    before this release searches) plus the same words folded by
--    kb_search_fold (280a) where the fold changes anything.
-- 2. commerce_products_search_text_trigger() (148) builds search_text with it.
-- 3. commerce_search_products(connection, words, compounds, price from/to,
--    in stock only, category slug, limit): the connection's products holding
--    any of the words, those holding the most of them first, the newest first
--    among equals, at most 60. `compounds` are neighbouring words written as
--    one («پاور بانک» → «پاوربانک»): one stands for both, so it counts as two.
--    Everything handed in is folded too, and a word given twice counts once.
--    It returns whole rows (SETOF commerce_products); the caller names its
--    columns.
--
-- DATA: search_text of the rows whose words the fold changes is rebuilt, once
-- (one UPDATE of that column only; updated_at and the version stay). The size
-- is a synced catalogue's: thousands of rows at most. Nothing else is written.
--
-- Needs 280a (kb_search_fold). SECURITY INVOKER, search_path pinned, EXECUTE
-- for service_role only for the two new functions; the trigger function keeps
-- its grants.
--
-- APPLIED BY HAND on WebYar's database BEFORE the merge of the code that calls
-- it (CLAUDE.md, "Migrations": a dry run inside BEGIN ... ROLLBACK first);
-- RESPOK by its migrator, on push. The code before it finds what it found; the
-- code after it searches the old way while the function is missing. It opens no
-- transaction of its own, takes row locks only and touches no archive schema
-- or table. Re-runnable: a second run rebuilds no row. No index (the GIN index
-- on search_text serves it). No twin under supabase/migrations (none since
-- 272).

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.commerce_product_search_vector(p_title text, p_short_description text, p_sku text)
RETURNS tsvector
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT CASE
           WHEN w.folded = w.typed THEN to_tsvector('simple', w.typed)
           ELSE to_tsvector('simple', w.typed) || to_tsvector('simple', w.folded)
         END
    FROM (SELECT t.typed, public.kb_search_fold(t.typed) AS folded
            FROM (SELECT coalesce(p_title, '') || ' ' || coalesce(p_short_description, '') || ' ' || coalesce(p_sku, '') AS typed) t) w
$$;

COMMENT ON FUNCTION public.commerce_product_search_vector(text, text, text) IS
  'The searchable words of an indexed product (commerce_products.search_text): title, short description and SKU as typed, plus the same words folded by kb_search_fold where that changes anything. Migration 378b.';

CREATE OR REPLACE FUNCTION public.commerce_products_search_text_trigger()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.search_text := public.commerce_product_search_vector(NEW.title, NEW.short_description, NEW.sku);
  RETURN NEW;
END;
$$;

UPDATE public.commerce_products p
   SET search_text = public.commerce_product_search_vector(p.title, p.short_description, p.sku)
 WHERE p.search_text IS DISTINCT FROM public.commerce_product_search_vector(p.title, p.short_description, p.sku);

CREATE OR REPLACE FUNCTION public.commerce_search_products(
  p_connection_id uuid,
  p_words text[],
  p_compounds text[] DEFAULT NULL,
  p_min_price_minor numeric DEFAULT NULL,
  p_max_price_minor numeric DEFAULT NULL,
  p_in_stock_only boolean DEFAULT false,
  p_category_slug text DEFAULT NULL,
  p_limit integer DEFAULT 60
)
RETURNS SETOF public.commerce_products
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_words     tsquery[] := '{}';
  v_compounds tsquery[] := '{}';
  v_any       tsquery;
  v_term      record;
  v_query     tsquery;
BEGIN
  FOR v_term IN
    SELECT f.word, bool_and(f.compound) AS compound
      FROM (SELECT lower(public.kb_search_fold(w)) AS word, false AS compound FROM unnest(coalesce(p_words, '{}')) w
            UNION ALL
            SELECT lower(public.kb_search_fold(c)), true FROM unnest(coalesce(p_compounds, '{}')) c) f
     WHERE btrim(f.word) <> ''
     GROUP BY f.word
     LIMIT 40
  LOOP
    v_query := plainto_tsquery('simple', v_term.word);
    CONTINUE WHEN numnode(v_query) = 0;
    IF v_term.compound THEN
      v_compounds := array_append(v_compounds, v_query);
    ELSE
      v_words := array_append(v_words, v_query);
    END IF;
    v_any := CASE WHEN v_any IS NULL THEN v_query ELSE v_any || v_query END;
  END LOOP;
  IF v_any IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
    SELECT p.*
      FROM public.commerce_products p
     WHERE p.connection_id = p_connection_id
       AND p.search_text @@ v_any
       AND (p_min_price_minor IS NULL OR p.effective_price_minor >= p_min_price_minor)
       AND (p_max_price_minor IS NULL OR p.effective_price_minor <= p_max_price_minor)
       AND (NOT coalesce(p_in_stock_only, false) OR p.stock_state = 'in_stock')
       AND (p_category_slug IS NULL OR p.categories @> jsonb_build_array(jsonb_build_object('slug', p_category_slug)))
     ORDER BY (SELECT count(*) FROM unnest(v_words) AS q(word) WHERE p.search_text @@ q.word)
              + 2 * (SELECT count(*) FROM unnest(v_compounds) AS q(word) WHERE p.search_text @@ q.word) DESC,
              p.updated_at DESC, p.id
     LIMIT least(greatest(coalesce(p_limit, 60), 1), 60);
END;
$$;

COMMENT ON FUNCTION public.commerce_search_products(uuid, text[], text[], numeric, numeric, boolean, text, integer) IS
  'The indexed products of one store connection holding any of the words (folded, kb_search_fold), the most words first and the newest first among equals; a compound counts as the two words it joins. Price, stock and category filters; at most 60 rows. server/services/commerce/productIndex.ts. Server-only. Migration 378b.';

REVOKE ALL ON FUNCTION public.commerce_product_search_vector(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commerce_product_search_vector(text, text, text) TO service_role;
REVOKE ALL ON FUNCTION public.commerce_search_products(uuid, text[], text[], numeric, numeric, boolean, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commerce_search_products(uuid, text[], text[], numeric, numeric, boolean, text, integer) TO service_role;

RESET lock_timeout;
