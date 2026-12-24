-- 379 — publishing a draft of the AI knowledge builder keeps the article the
-- team has already worked on.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), BEFORE the merge of
-- the code that goes with it, per CLAUDE.md "Migrations": a dry run inside
-- BEGIN … ROLLBACK first. RESPOK's migrator applies it on push. It writes no
-- data: it only replaces one function, and a second run replaces it with
-- itself.
--
-- "View and publish" saves a draft as a knowledge base article and opens the
-- article in the editor. From there on the article belongs to the team; the
-- draft keeps the text the AI wrote and stays 'accepted', also when the
-- article is edited and published in the editor. "Publish all to widget" then
-- took that draft too, and _ai_kb_apply_generated() wrote the AI's title,
-- text, excerpt and language over the article.
--
-- The rule now: a draft that already has an article changes only the
-- article's status. Publishing sets it to 'published' and stamps updated_at
-- when it was not published yet (an article that is published already is not
-- touched, so it is not indexed again either); accepting such a draft a
-- second time changes nothing, so a published article never goes back to a
-- draft. A draft without an article creates one exactly as before.
--
-- This is 265's function, verbatim but for that branch: the row lock, the
-- states, the plan's lock (billing_is_locked), the slug allocation, the
-- signature, SECURITY DEFINER, search_path, and EXECUTE for service_role only
-- are unchanged. _content is still passed by every caller and is used only
-- when an article is created. The code deployed before this file keeps
-- working with it.
--
-- Needs 265 (the function it replaces). No hosted twin under
-- supabase/migrations, like every file since 272. It opens no transaction of
-- its own, sets lock_timeout 5s itself, and touches no archive schema or
-- table.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public._ai_kb_apply_generated(_generated_id uuid, _workspace_id uuid, _reviewer uuid, _content text, _article_status text, _generated_status text, _slug_seed text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  g            record;
  v_article_id uuid;
  v_slug_out   text;
  v_locale_out text;
  v_status_out text;
  v_base       text;
  v_slug       text;
  v_clash      uuid;
  i            integer;
  attempt      integer;
BEGIN
  -- The row lock is taken FIRST and held for the whole transaction: state
  -- validation and the KB write can never straddle a concurrent mutation.
  SELECT * INTO g
  FROM public.ai_kb_generated_articles
  WHERE id = _generated_id AND workspace_id = _workspace_id
  FOR UPDATE;

  IF g.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  IF _generated_status = 'accepted' THEN
    IF g.status NOT IN ('pending', 'accepted') THEN
      RETURN jsonb_build_object(
        'ok', false, 'error', 'invalid_state', 'current_status', g.status);
    END IF;
  ELSIF _generated_status = 'published' THEN
    IF g.status NOT IN ('pending', 'accepted', 'published') THEN
      RETURN jsonb_build_object(
        'ok', false, 'error', 'invalid_state', 'current_status', g.status);
    END IF;
  ELSE
    RETURN jsonb_build_object(
      'ok', false, 'error', 'invalid_state', 'current_status', g.status);
  END IF;

  -- A locked article (over the plan's max_kb_articles, 265) is read-only.
  IF g.kb_article_id IS NOT NULL AND public.billing_is_locked(_workspace_id, 'kb_article', g.kb_article_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'kb_article_locked';
  END IF;

  IF g.kb_article_id IS NOT NULL THEN
    -- The draft has an article already, and since then the article is the
    -- team's: its title, text, excerpt and language are never written again.
    -- Publishing puts it on the Help Center as it stands; accepting it once
    -- more changes nothing.
    SELECT id, slug, locale, status
      INTO v_article_id, v_slug_out, v_locale_out, v_status_out
    FROM public.knowledge_base_articles
    WHERE id = g.kb_article_id AND workspace_id = _workspace_id
    FOR UPDATE;

    IF v_article_id IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'error', 'kb_article_workspace_mismatch');
    END IF;

    IF _article_status = 'published' AND v_status_out IS DISTINCT FROM 'published' THEN
      UPDATE public.knowledge_base_articles
      SET status = 'published', updated_at = now()
      WHERE id = v_article_id
      RETURNING status INTO v_status_out;
    END IF;
  ELSE
    -- Slug contract: stored slug → server title slug → deterministic id slug.
    v_base := COALESCE(
      NULLIF(g.slug, ''),
      NULLIF(_slug_seed, ''),
      'article-' || LEFT(g.id::text, 8));

    -- Lock the (workspace, locale) SLUG NAMESPACE — the exact scope the slug
    -- must be unique within — so concurrent allocations for the same
    -- namespace are serialized regardless of their base (R7.3 fix from 011).
    PERFORM pg_advisory_xact_lock(
      hashtextextended('ai-kb-slug-ns:' || _workspace_id::text || ':' || g.locale, 0));

    attempt := 0;
    <<allocate>>
    LOOP
      attempt := attempt + 1;
      v_slug := v_base;
      v_clash := NULL;

      FOR i IN 0..49 LOOP
        SELECT id INTO v_clash
        FROM public.knowledge_base_articles
        WHERE workspace_id = _workspace_id AND locale = g.locale AND slug = v_slug
        LIMIT 1;
        EXIT WHEN v_clash IS NULL;
        v_slug := v_base || '-' || (i + 2)::text;
        v_clash := NULL;
      END LOOP;

      IF v_clash IS NOT NULL THEN
        RETURN jsonb_build_object('ok', false, 'error', 'slug_allocation_failed');
      END IF;

      -- Defence in depth: an out-of-band writer outside this advisory lock
      -- can still take the slug between the probe and the INSERT. Retry
      -- rather than aborting the caller's publish transaction.
      BEGIN
        INSERT INTO public.knowledge_base_articles
          (workspace_id, slug, locale, title, content, excerpt, status)
        VALUES
          (_workspace_id, v_slug, g.locale, g.title, _content, g.excerpt, _article_status::public.article_status)
        RETURNING id, slug, locale, status
          INTO v_article_id, v_slug_out, v_locale_out, v_status_out;
        EXIT allocate;
      EXCEPTION WHEN unique_violation THEN
        IF attempt >= 5 THEN
          RETURN jsonb_build_object('ok', false, 'error', 'slug_allocation_failed');
        END IF;
        -- fall through and re-probe
      END;
    END LOOP;
  END IF;

  UPDATE public.ai_kb_generated_articles
  SET status = _generated_status::public.ai_kb_generated_status,
      kb_article_id = v_article_id,
      reviewed_by = _reviewer,
      reviewed_at = now()
  WHERE id = _generated_id AND workspace_id = _workspace_id;

  RETURN jsonb_build_object(
    'ok', true,
    'kb_article_id', v_article_id,
    'status', v_status_out,
    'slug', v_slug_out,
    'locale', v_locale_out
  );
END;
$$;

REVOKE ALL ON FUNCTION public._ai_kb_apply_generated(uuid, uuid, uuid, text, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._ai_kb_apply_generated(uuid, uuid, uuid, text, text, text, text)
  TO service_role;
