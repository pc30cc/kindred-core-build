-- 379b — the help search costs a bounded amount of work, however much text
-- a workspace has published.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), BEFORE the merge of
-- the code that goes with it, per CLAUDE.md "Migrations": a dry run inside
-- BEGIN … ROLLBACK first. RESPOK's migrator applies it on push. It writes no
-- data: it replaces two functions, and a second run replaces them with
-- themselves. The code deployed before this file keeps working with it.
--
-- A help search reads the published articles of one workspace and folds
-- their text (280a). The time it took grew with the text without an end.
-- Now:
--
-- 1. kb_search_fold(text) gives the same text as before, faster: the 24
--    letters and digits are replaced one kind after the other (replace())
--    instead of being looked up for every character of the text
--    (translate()).
-- 2. kb_search_folded(...) compares lower-cased text with lower-cased terms.
--    ILIKE does the same comparison, but lower-cased the article again for
--    every term; now that is done once per article. The term is looked for
--    as the plain text it is (strpos), so nothing in it needs escaping.
-- 3. With p_with_content, the text of the newest articles is searched up to
--    16 MiB in all (about 1,600 articles of 10 KB), in the order the search
--    answers in. An older article past that is still found by its title and
--    its summary. The size is read without reading the text.
--
-- The rows, their order, the columns, the signatures, SECURITY INVOKER,
-- search_path and EXECUTE for service_role only are as they were. The server
-- also lets only a few of these searches run at one time
-- (server/services/knowledge-base/searchSlots.ts).
--
-- Needs 280a (the functions it replaces). No index: see 280a. No hosted twin
-- under supabase/migrations, like every file since 272. It opens no
-- transaction of its own, locks no table, drops nothing and touches no
-- archive schema or table.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.kb_search_fold(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT
    -- ۰ … ۹
    replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(
    -- ٠ … ٩
    replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(
    -- ي ى → ی, ك → ک, ۀ → ه
    replace(replace(replace(replace(
      regexp_replace(coalesce(p_text, ''), U&'[\200C\200D\0640\064B-\065F\0670]', '', 'g'),
      U&'\064A', U&'\06CC'), U&'\0649', U&'\06CC'), U&'\0643', U&'\06A9'), U&'\06C0', U&'\0647'),
      U&'\0660', '0'), U&'\0661', '1'), U&'\0662', '2'), U&'\0663', '3'), U&'\0664', '4'),
      U&'\0665', '5'), U&'\0666', '6'), U&'\0667', '7'), U&'\0668', '8'), U&'\0669', '9'),
      U&'\06F0', '0'), U&'\06F1', '1'), U&'\06F2', '2'), U&'\06F3', '3'), U&'\06F4', '4'),
      U&'\06F5', '5'), U&'\06F6', '6'), U&'\06F7', '7'), U&'\06F8', '8'), U&'\06F9', '9')
$$;

COMMENT ON FUNCTION public.kb_search_fold(text) IS
  'The help search''s fold: Arabic yeh/kaf made Persian, heh with yeh above made heh, Persian and Arabic-Indic digits made ASCII, joiners, tatweel and Arabic marks removed; case kept (kb_search_folded lower-cases both sides). Mirrors kbFold in server/services/knowledge-base/widgetSuggest.ts. Migrations 280a, 379b.';

CREATE OR REPLACE FUNCTION public.kb_search_folded(
  p_workspace_id uuid,
  p_terms text[],
  p_with_content boolean DEFAULT true,
  p_widget_only boolean DEFAULT false
)
RETURNS SETOF public.knowledge_base_articles
LANGUAGE sql
STABLE
SET search_path = public, pg_catalog
AS $$
  WITH t AS (
    SELECT DISTINCT lower(public.kb_search_fold(term)) AS needle
    FROM unnest(coalesce(p_terms, ARRAY[]::text[])) AS term
    WHERE btrim(public.kb_search_fold(term)) <> ''
  ),
  w AS (
    -- `upto`: the bytes of text of this article and of every newer one
    -- (octet_length reads the stored size, not the text).
    SELECT b.id,
           sum(octet_length(b.content)) OVER (ORDER BY b.updated_at DESC NULLS LAST, b.id ROWS UNBOUNDED PRECEDING) AS upto
    FROM public.knowledge_base_articles b
    WHERE b.workspace_id = p_workspace_id
      AND b.status = 'published'
      AND (NOT p_widget_only OR b.visible_in_widget)
  )
  SELECT a.*
  FROM w
  JOIN public.knowledge_base_articles a ON a.id = w.id
  CROSS JOIN LATERAL (
    -- Each column folded and lower-cased once per row, whatever the number of terms.
    SELECT lower(public.kb_search_fold(a.title)) AS ft,
           lower(public.kb_search_fold(a.excerpt)) AS fe,
           CASE WHEN p_with_content AND w.upto <= 16777216 THEN lower(public.kb_search_fold(a.content)) END AS fc
    OFFSET 0
  ) f
  WHERE EXISTS (
      SELECT 1 FROM t
      WHERE strpos(f.ft, t.needle) > 0 OR strpos(f.fe, t.needle) > 0 OR strpos(f.fc, t.needle) > 0
    )
  ORDER BY a.updated_at DESC NULLS LAST, a.id
$$;

COMMENT ON FUNCTION public.kb_search_folded(uuid, text[], boolean, boolean) IS
  'The published articles of a workspace any term matches, folded and lower-cased on both sides (kb_search_fold) in title, excerpt and, with p_with_content, content (the newest articles'' up to 16 MiB in all; an older one by title and excerpt); p_widget_only keeps visible_in_widget articles. Newest first. Migrations 280a, 379b.';

DO $acl$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.kb_search_fold(text)',
    'public.kb_search_folded(uuid, text[], boolean, boolean)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', f);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM authenticated', f);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
    END IF;
  END LOOP;
END $acl$;

RESET lock_timeout;
