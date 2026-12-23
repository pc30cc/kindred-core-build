-- 386 — the AI's knowledge search looks at all of a workspace's knowledge.
--
-- server/services/ai-agent/knowledgeSearch.ts read the first 500 chunks (200
-- Q&A pairs, 150 articles) the database happened to return and compared the
-- question with those in Node. A workspace with more had knowledge no
-- question could ever find, and every question moved up to 500 vectors of
-- 1,536 numbers into the backend. The comparison is made here now, over the
-- whole workspace, and only the best rows leave the database:
--
--   ai_knowledge_chunks_matching(workspace, terms, limit)
--     the active chunks with any of the words, best first;
--   ai_qna_matching(workspace, terms, limit)
--     the enabled Q&A pairs with any of the words, best first;
--   ai_kb_articles_matching(workspace, terms)
--     the published articles the AI may use with any of the words, each with
--     its match_rank. No limit and no order of its own: the caller leaves out
--     the articles the plan has locked first (the same `or` filter as on the
--     table), then orders and limits;
--   ai_knowledge_chunks_nearest(workspace, embedding, limit)
--     the active chunks nearest in meaning (cosine), nearest first. Only
--     where pgvector is installed (as 239 and 250 add the column); apply
--     this file again after installing it.
--
-- A word matches as a substring, lowercased; match_rank counts the distinct
-- words, weighted by where they are as the retriever weighs them (title over
-- text). The retriever scores whole words on what it gets.
--
-- No index. The words are looked up in one workspace's rows, which the
-- workspace indexes narrow first (as 280a's help search): about 0.15 s per
-- 1,000 chunks of 3,400 letters. The nearest chunks are exact on purpose,
-- about 0.01 s per 1,000: ai_knowledge_chunks_embedding_hnsw holds every
-- workspace's vectors together and filters by workspace after it has chosen
-- its few, so a small workspace could get none of its own.
--
-- SECURITY INVOKER, search_path pinned; EXECUTE for service_role only. Locks:
-- none on any table. Re-runnable; it writes no data and drops nothing.
-- Needs nothing newer than 250. Applied by hand on WebYar's database before
-- the merge of the code that calls it (CLAUDE.md, "Migrations": a dry run
-- inside BEGIN … ROLLBACK first); RESPOK by its migrator, on push. The code
-- running before it does not know these functions, and the code after it
-- reads as before while they are missing. No twin under supabase/migrations.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.ai_knowledge_chunks_matching(
  p_workspace_id uuid,
  p_terms text[],
  p_limit integer DEFAULT 200
)
RETURNS TABLE (
  id uuid, source_type text, source_id text, chunk_index integer, title text, content text,
  locale text, source_url text, metadata jsonb, match_rank real
)
LANGUAGE sql
STABLE
SET search_path = public, pg_catalog
AS $$
  SELECT c.id, c.source_type, c.source_id, c.chunk_index, c.title, c.content,
         c.locale, c.source_url, c.metadata, m.match_rank
    FROM public.ai_knowledge_chunks c
    CROSS JOIN LATERAL (
      -- Lowercased once per row, whatever the number of words.
      SELECT lower(coalesce(c.title, '')) AS title, lower(c.content) AS content OFFSET 0
    ) f
    CROSS JOIN LATERAL (
      SELECT greatest(
               count(*) FILTER (WHERE strpos(f.title, t.term) > 0) * 1.2,
               count(*) FILTER (WHERE strpos(f.content, t.term) > 0) * 0.7
             )::real AS match_rank
        FROM (SELECT DISTINCT term FROM unnest(p_terms) AS term WHERE term <> '') t
    ) m
   WHERE c.workspace_id = p_workspace_id
     AND c.status = 'active'
     AND m.match_rank > 0
   ORDER BY m.match_rank DESC, c.updated_at DESC, c.id
   LIMIT greatest(1, least(coalesce(p_limit, 200), 1000))
$$;

COMMENT ON FUNCTION public.ai_knowledge_chunks_matching(uuid, text[], integer) IS
  'The active knowledge chunks of a workspace that have any of the (lowercased) words, as substrings, in title or text; most distinct words first, a title''s weighing more. server/services/ai-agent/knowledgeSearch.ts. Server-only. Migration 386.';

CREATE OR REPLACE FUNCTION public.ai_qna_matching(
  p_workspace_id uuid,
  p_terms text[],
  p_limit integer DEFAULT 100
)
RETURNS TABLE (id uuid, question text, answer text, locale text, match_rank real)
LANGUAGE sql
STABLE
SET search_path = public, pg_catalog
AS $$
  SELECT q.id, q.question, q.answer, q.locale, m.match_rank
    FROM public.ai_agent_qna q
    CROSS JOIN LATERAL (
      SELECT lower(q.question) AS question, lower(q.answer) AS answer OFFSET 0
    ) f
    CROSS JOIN LATERAL (
      SELECT greatest(
               count(*) FILTER (WHERE strpos(f.question, t.term) > 0) * 1.4,
               count(*) FILTER (WHERE strpos(f.answer, t.term) > 0) * 0.6
             )::real AS match_rank
        FROM (SELECT DISTINCT term FROM unnest(p_terms) AS term WHERE term <> '') t
    ) m
   WHERE q.workspace_id = p_workspace_id
     AND q.enabled
     AND m.match_rank > 0
   ORDER BY m.match_rank DESC, q.updated_at DESC, q.id
   LIMIT greatest(1, least(coalesce(p_limit, 100), 1000))
$$;

COMMENT ON FUNCTION public.ai_qna_matching(uuid, text[], integer) IS
  'The enabled Q&A pairs of a workspace that have any of the (lowercased) words, as substrings; most distinct words first, the question''s weighing more. server/services/ai-agent/knowledgeSearch.ts. Server-only. Migration 386.';

CREATE OR REPLACE FUNCTION public.ai_kb_articles_matching(
  p_workspace_id uuid,
  p_terms text[]
)
RETURNS TABLE (
  id uuid, slug text, locale text, title text, excerpt text, content text,
  created_at timestamptz, updated_at timestamptz, match_rank real
)
LANGUAGE sql
STABLE
SET search_path = public, pg_catalog
AS $$
  SELECT a.id, a.slug, a.locale, a.title, a.excerpt, a.content, a.created_at, a.updated_at, m.match_rank
    FROM public.knowledge_base_articles a
    CROSS JOIN LATERAL (
      SELECT lower(a.title) AS title, lower(coalesce(a.excerpt, '')) AS excerpt, lower(a.content) AS content OFFSET 0
    ) f
    CROSS JOIN LATERAL (
      SELECT greatest(
               count(*) FILTER (WHERE strpos(f.title, t.term) > 0) * 1.2,
               count(*) FILTER (WHERE strpos(f.excerpt, t.term) > 0) * 0.8,
               count(*) FILTER (WHERE strpos(f.content, t.term) > 0) * 0.6
             )::real AS match_rank
        FROM (SELECT DISTINCT term FROM unnest(p_terms) AS term WHERE term <> '') t
    ) m
   WHERE a.workspace_id = p_workspace_id
     AND a.status = 'published'
     AND a.used_by_ai
     AND m.match_rank > 0
$$;

COMMENT ON FUNCTION public.ai_kb_articles_matching(uuid, text[]) IS
  'The published articles of a workspace the AI may use that have any of the (lowercased) words, as substrings, with match_rank (distinct words; title over summary over text). The caller adds the plan''s lock filter, the order and the limit. server/services/ai-agent/knowledgeSearch.ts. Server-only. Migration 386.';

DO $pgvector$
DECLARE s text;
BEGIN
  SELECT n.nspname INTO s
    FROM pg_attribute a
    JOIN pg_type t ON t.oid = a.atttypid
    JOIN pg_namespace n ON n.oid = t.typnamespace
   WHERE a.attrelid = 'public.ai_knowledge_chunks'::regclass
     AND a.attname = 'embedding' AND NOT a.attisdropped AND t.typname = 'vector';
  IF s IS NULL THEN
    RAISE NOTICE '386: ai_knowledge_chunks has no embedding column (pgvector is not installed): ai_knowledge_chunks_nearest is left out';
    RETURN;
  END IF;
  EXECUTE format($ddl$
CREATE OR REPLACE FUNCTION public.ai_knowledge_chunks_nearest(
  p_workspace_id uuid,
  p_embedding text,
  p_limit integer DEFAULT 40
)
RETURNS TABLE (
  id uuid, source_type text, source_id text, chunk_index integer, title text, content text,
  locale text, source_url text, metadata jsonb, similarity double precision
)
LANGUAGE sql
STABLE
SET search_path = public, %1$I, pg_catalog
AS $fn$
  WITH q AS MATERIALIZED (
    SELECT p_embedding::%1$I.vector AS v
  ), measured AS MATERIALIZED (
    -- Every chunk of the workspace: exact, never through the shared index.
    SELECT c.id, c.embedding <=> q.v AS distance
      FROM public.ai_knowledge_chunks c CROSS JOIN q
     WHERE c.workspace_id = p_workspace_id
       AND c.status = 'active'
       AND c.embedding IS NOT NULL
  ), nearest AS (
    SELECT m.id, m.distance
      FROM measured m
     WHERE m.distance < 1
     ORDER BY m.distance, m.id
     LIMIT greatest(1, least(coalesce(p_limit, 40), 200))
  )
  SELECT c.id, c.source_type, c.source_id, c.chunk_index, c.title, c.content,
         c.locale, c.source_url, c.metadata, 1 - n.distance
    FROM nearest n
    JOIN public.ai_knowledge_chunks c ON c.id = n.id
   ORDER BY n.distance, n.id
$fn$
$ddl$, s);
  COMMENT ON FUNCTION public.ai_knowledge_chunks_nearest(uuid, text, integer) IS
    'The active knowledge chunks of a workspace nearest to a vector (cosine similarity above 0), nearest first, exact over the workspace. server/services/ai-agent/knowledgeSearch.ts. Server-only. Migration 386.';
END $pgvector$;

DO $acl$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.ai_knowledge_chunks_matching(uuid, text[], integer)',
    'public.ai_qna_matching(uuid, text[], integer)',
    'public.ai_kb_articles_matching(uuid, text[])',
    'public.ai_knowledge_chunks_nearest(uuid, text, integer)'
  ] LOOP
    CONTINUE WHEN to_regprocedure(f) IS NULL;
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
