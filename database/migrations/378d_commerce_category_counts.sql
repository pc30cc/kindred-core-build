-- 378d — a shop's categories are counted over all of its products.
--
-- «چه دسته‌بندی‌هایی دارید؟»: the assistant answers with the categories of the
-- indexed products (commerce_products.categories, a jsonb array on each row)
-- and how many products each holds. The code read 500 rows, in no order, and
-- counted those: in a larger shop the numbers were a part of the truth, and a
-- category whose products were outside the 500 did not exist.
--
-- commerce_category_counts(connection, limit) counts in the database: one row
-- per category (by slug, by name where the store sent no slug), its name as
-- the product changed last has it, and its number of products, the largest
-- first; at most 100 rows, 12 by default.
--
-- SECURITY INVOKER, search_path pinned, EXECUTE for service_role only (as
-- commerce_search_products, 378b).
--
-- APPLIED BY HAND on WebYar's database BEFORE the merge of the code that calls
-- it (CLAUDE.md, "Migrations": a dry run inside BEGIN ... ROLLBACK first);
-- RESPOK by its migrator, on push. The code before it does not call it; the
-- code after it reads the 500 rows while the function is missing, and gives no
-- numbers when there are more. It writes no data, adds no index (the shop's
-- rows are read through the connection's own indexes), locks no table, opens no
-- transaction of its own and touches no archive schema or table. Re-runnable: a
-- second run replaces the function with itself. No twin under
-- supabase/migrations (none since 272).

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.commerce_category_counts(p_connection_id uuid, p_limit integer DEFAULT 12)
RETURNS TABLE(name text, slug text, product_count integer)
LANGUAGE sql
STABLE
SET search_path = public, pg_catalog
AS $$
  -- Most products share their list of categories with others: the lists are
  -- counted first, then taken apart.
  SELECT (array_agg(c.name ORDER BY l.latest DESC, c.name))[1],
         max(c.slug),
         sum(l.products)::integer
    FROM (SELECT p.categories, count(*) AS products, max(p.updated_at) AS latest
            FROM public.commerce_products p
           WHERE p.connection_id = p_connection_id
             AND jsonb_typeof(p.categories) = 'array'
           GROUP BY p.categories) l
   CROSS JOIN LATERAL (
         SELECT DISTINCT ON (k.key) k.key, k.name, k.slug
           FROM (SELECT coalesce(nullif(e.category->>'slug', ''), btrim(e.category->>'name')) AS key,
                        btrim(e.category->>'name') AS name,
                        nullif(e.category->>'slug', '') AS slug
                   FROM jsonb_array_elements(l.categories) AS e(category)
                  WHERE jsonb_typeof(e.category) = 'object') k
          WHERE k.name <> ''
          ORDER BY k.key, k.name) c
   GROUP BY c.key
   ORDER BY 3 DESC, 1
   LIMIT least(greatest(coalesce(p_limit, 12), 1), 100)
$$;

COMMENT ON FUNCTION public.commerce_category_counts(uuid, integer) IS
  'The categories of one store connection''s indexed products with the number of products in each, the largest first. server/services/commerce/productIndex.ts. Server-only. Migration 378d.';

REVOKE ALL ON FUNCTION public.commerce_category_counts(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commerce_category_counts(uuid, integer) TO service_role;

RESET lock_timeout;
