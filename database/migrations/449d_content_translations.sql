-- 449d — A workspace's own texts in several languages (docs/visitor-widget/P2D.md).
--
--   workspace_content_translations   one row per text and language: a draft
--     half (what somebody or the AI wrote, reviewed or not) and a published
--     half (what visitors read). The original stays in its own column and is
--     never changed from here. `outdated` is not stored: the row keeps the
--     SHA-256 of the original it was made from, and the server compares it
--     with the original now;
--   content_translation_units        what the AI was asked, one row per source
--     text and language: the same text is paid for once. An answer is kept for
--     as long as the workspace: only a failed try goes, after 30 days;
--   functions   content_translation_save / _review / _publish / _unpublish
--     (nothing is overwritten that somebody changed meanwhile; only a reviewed
--     draft is published), _move (a topic or an example has no id, its label
--     names it: an edited label takes its translations along, as drafts to
--     check), _claim /
--     _finish (one worker per unit; a worker that went away is judged by its
--     billing run), _kb_search (the help search over published translations,
--     with 379b's folding and its 16 MiB bound), _article_hashes;
--   triggers   a deleted article, category, department or smart rule, and a
--     field or an option that leaves the call form, takes its translations
--     along: the next field may get the same id.
--
-- Server-only tables and functions (service_role). actor_id is who published:
-- 413 clears a deleted member's columns by NAME, so the name stays. The texts
-- are in the settings purge list of 331, the units in the operational one.
-- Before this file the server answers visitors with the originals, and a save
-- in the panel is refused (`content_translation_migration_required`).
--
-- Needs 280a/379b (kb_search_fold), 331, 413 and the AI billing runs
-- (ai_runs, ai_usage_events).
--
-- Rollout: applied by hand on WebYar BEFORE the merge (CLAUDE.md,
-- Migrations), after a dry run inside BEGIN … ROLLBACK; by its migrator on
-- RESPOK, on push. Re-runnable, no transaction of its own, writes no data,
-- touches no financial table (it reads two) or archive schema. No twin under
-- supabase/migrations (that pairing ended at 249).
-- Way back: the older code reads neither table; visitors get the originals.
-- Nothing has to be dropped.

SET lock_timeout = '5s';

-- 1. The texts people write, review and publish: one row per text and language.
CREATE TABLE IF NOT EXISTS public.workspace_content_translations (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id          uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  kind                  text NOT NULL,
  item_id               text NOT NULL DEFAULT '',
  field                 text NOT NULL,
  language              text NOT NULL,
  draft_text            text,
  draft_state           text,
  draft_origin          text,
  draft_source_hash     text,
  reviewed_by           uuid,
  reviewed_at           timestamptz,
  published_text        text,
  published_origin      text,
  published_source_hash text,
  actor_id              uuid,
  published_at          timestamptz,
  revision              integer NOT NULL DEFAULT 1,
  created_by            uuid,
  updated_by            uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT workspace_content_translations_text UNIQUE (workspace_id, kind, item_id, field, language),
  CONSTRAINT workspace_content_translations_keys_check CHECK (
    kind ~ '^[a-z][a-z0-9_]{0,39}$'
    AND item_id ~ '^[A-Za-z0-9_.:-]{0,120}$'
    AND field ~ '^[A-Za-z0-9_.:-]{1,160}$'
    AND language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$'),
  CONSTRAINT workspace_content_translations_draft_check CHECK (
    (draft_text IS NULL AND draft_state IS NULL AND draft_origin IS NULL AND draft_source_hash IS NULL)
    OR (btrim(draft_text) <> '' AND draft_state IS NOT NULL AND draft_state IN ('generated', 'reviewed')
        AND draft_origin IS NOT NULL AND draft_origin IN ('manual', 'ai')
        AND draft_source_hash IS NOT NULL AND draft_source_hash ~ '^[0-9a-f]{64}$')),
  CONSTRAINT workspace_content_translations_published_check CHECK (
    (published_text IS NULL AND published_origin IS NULL AND published_source_hash IS NULL AND published_at IS NULL)
    OR (btrim(published_text) <> '' AND published_origin IS NOT NULL AND published_origin IN ('manual', 'ai')
        AND published_source_hash IS NOT NULL AND published_source_hash ~ '^[0-9a-f]{64}$' AND published_at IS NOT NULL)),
  CONSTRAINT workspace_content_translations_something_check CHECK (draft_text IS NOT NULL OR published_text IS NOT NULL),
  CONSTRAINT workspace_content_translations_size_check CHECK (
    char_length(coalesce(draft_text, '')) <= 600000 AND char_length(coalesce(published_text, '')) <= 600000)
);
CREATE INDEX IF NOT EXISTS idx_workspace_content_translations_served
  ON public.workspace_content_translations (workspace_id, language, kind) WHERE published_text IS NOT NULL;
COMMENT ON TABLE public.workspace_content_translations IS
  'A workspace''s own texts in other languages: a draft and a published half per text and language. The original stays where it is. Server only.';
COMMENT ON COLUMN public.workspace_content_translations.item_id IS
  'Which item of the kind; empty = the workspace itself.';
COMMENT ON COLUMN public.workspace_content_translations.actor_id IS
  'Who published. Named so that 413 clears it with a deleted member.';

-- 2. What the AI was asked: one row per source text, format and language, so
-- the same text is paid for once and a long article resumes where it stopped.
CREATE TABLE IF NOT EXISTS public.content_translation_units (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  unit_hash        text NOT NULL CHECK (unit_hash ~ '^[0-9a-f]{64}$'),
  target_language  text NOT NULL CHECK (target_language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$'),
  request_id       uuid NOT NULL,
  status           text NOT NULL DEFAULT 'pending',
  attempt          integer NOT NULL DEFAULT 1 CHECK (attempt BETWEEN 1 AND 1000),
  lease_token      uuid,
  lease_expires_at timestamptz,
  translated_text  text CHECK (char_length(translated_text) <= 16000),
  error_code       text CHECK (char_length(error_code) <= 64),
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT content_translation_units_unit UNIQUE (workspace_id, unit_hash, target_language),
  CONSTRAINT content_translation_units_status_check CHECK (
    (status = 'pending' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL AND translated_text IS NULL)
    OR (status = 'ready' AND translated_text IS NOT NULL)
    OR (status = 'failed' AND error_code IS NOT NULL AND translated_text IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_content_translation_units_failed
  ON public.content_translation_units (updated_at) WHERE status = 'failed';
COMMENT ON TABLE public.content_translation_units IS
  'What the AI was asked to translate, once per source text and language, so that nothing is paid for twice. Server only.';

DO $m449d$
DECLARE _table text;
BEGIN
  FOREACH _table IN ARRAY ARRAY['workspace_content_translations', 'content_translation_units'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', _table);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC', _table);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
      EXECUTE format('REVOKE ALL ON public.%I FROM anon', _table);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
      EXECUTE format('REVOKE ALL ON public.%I FROM authenticated', _table);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
      EXECUTE format('GRANT ALL ON public.%I TO service_role', _table);
      IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = _table AND policyname = 'service_role_only') THEN
        EXECUTE format('CREATE POLICY service_role_only ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true)', _table);
      END IF;
    END IF;
  END LOOP;
END $m449d$;

-- 3. A draft: _expected_revision 0 = "I saw no row"; else _row carries the
-- `id` that was seen too, because a dropped draft and the one written after it
-- both start at revision 1. NULL answer = somebody else changed it meanwhile;
-- nothing is written.
CREATE OR REPLACE FUNCTION public.content_translation_save(_row jsonb, _expected_revision integer, _actor uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $fn_save$
DECLARE
  _out public.workspace_content_translations;
  _state text := _row ->> 'state';
BEGIN
  IF _expected_revision = 0 THEN
    INSERT INTO workspace_content_translations
      (workspace_id, kind, item_id, field, language, draft_text, draft_state, draft_origin, draft_source_hash,
       reviewed_by, reviewed_at, created_by, updated_by)
    VALUES ((_row ->> 'workspace_id')::uuid, _row ->> 'kind', coalesce(_row ->> 'item_id', ''), _row ->> 'field',
       _row ->> 'language', _row ->> 'text', _state, _row ->> 'origin', _row ->> 'source_hash',
       CASE WHEN _state = 'reviewed' THEN _actor END, CASE WHEN _state = 'reviewed' THEN clock_timestamp() END,
       _actor, _actor)
    ON CONFLICT ON CONSTRAINT workspace_content_translations_text DO NOTHING
    RETURNING * INTO _out;
  ELSE
    UPDATE workspace_content_translations t
       SET draft_text = _row ->> 'text', draft_state = _state, draft_origin = _row ->> 'origin',
           draft_source_hash = _row ->> 'source_hash',
           reviewed_by = CASE WHEN _state = 'reviewed' THEN _actor END,
           reviewed_at = CASE WHEN _state = 'reviewed' THEN clock_timestamp() END,
           revision = t.revision + 1, updated_by = _actor, updated_at = clock_timestamp()
     WHERE t.workspace_id = (_row ->> 'workspace_id')::uuid AND t.kind = _row ->> 'kind'
       AND t.item_id = coalesce(_row ->> 'item_id', '') AND t.field = _row ->> 'field'
       AND t.language = _row ->> 'language' AND t.revision = _expected_revision
       AND t.id = (_row ->> 'id')::uuid
    RETURNING * INTO _out;
  END IF;
  RETURN CASE WHEN _out.id IS NOT NULL THEN to_jsonb(_out) END;
END;
$fn_save$;

-- 4. "I have read this": AI drafts as they are, all of them or none. _items: [{ id, revision }].
CREATE OR REPLACE FUNCTION public.content_translation_review(_workspace_id uuid, _items jsonb, _actor uuid)
RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $fn_review$
DECLARE _n integer;
BEGIN
  -- One order, so that two calls never wait for each other.
  PERFORM 1 FROM workspace_content_translations
    WHERE workspace_id = _workspace_id AND id IN (SELECT (i ->> 'id')::uuid FROM jsonb_array_elements(_items) i)
    ORDER BY id FOR UPDATE;
  UPDATE workspace_content_translations t
     SET draft_state = 'reviewed', reviewed_by = _actor, reviewed_at = clock_timestamp(),
         revision = t.revision + 1, updated_by = _actor, updated_at = clock_timestamp()
    FROM jsonb_array_elements(_items) i
   WHERE t.id = (i ->> 'id')::uuid AND t.workspace_id = _workspace_id
     AND t.revision = (i ->> 'revision')::integer AND t.draft_state IS NOT NULL;
  GET DIAGNOSTICS _n = ROW_COUNT;
  IF _n <> jsonb_array_length(_items) THEN
    RAISE EXCEPTION 'content_translation_changed' USING ERRCODE = 'P0001';
  END IF;
  RETURN _n;
END;
$fn_review$;

-- 5. Publish reviewed drafts, all of them or none. _items: [{ id, revision }].
CREATE OR REPLACE FUNCTION public.content_translation_publish(_workspace_id uuid, _items jsonb, _actor uuid)
RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $fn_publish$
DECLARE _n integer;
BEGIN
  PERFORM 1 FROM workspace_content_translations
    WHERE workspace_id = _workspace_id AND id IN (SELECT (i ->> 'id')::uuid FROM jsonb_array_elements(_items) i)
    ORDER BY id FOR UPDATE;
  UPDATE workspace_content_translations t
     SET published_text = t.draft_text, published_origin = t.draft_origin, published_source_hash = t.draft_source_hash,
         actor_id = _actor, published_at = clock_timestamp(),
         draft_text = NULL, draft_state = NULL, draft_origin = NULL, draft_source_hash = NULL,
         revision = t.revision + 1, updated_by = _actor, updated_at = clock_timestamp()
    FROM jsonb_array_elements(_items) i
   WHERE t.id = (i ->> 'id')::uuid AND t.workspace_id = _workspace_id
     AND t.revision = (i ->> 'revision')::integer AND t.draft_state = 'reviewed';
  GET DIAGNOSTICS _n = ROW_COUNT;
  IF _n <> jsonb_array_length(_items) THEN
    RAISE EXCEPTION 'content_translation_changed' USING ERRCODE = 'P0001';
  END IF;
  RETURN _n;
END;
$fn_publish$;

-- 6. Taken back: the published text becomes the draft, unless a newer draft waits.
CREATE OR REPLACE FUNCTION public.content_translation_unpublish(_workspace_id uuid, _items jsonb, _actor uuid)
RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $fn_unpublish$
DECLARE _n integer;
BEGIN
  PERFORM 1 FROM workspace_content_translations
    WHERE workspace_id = _workspace_id AND id IN (SELECT (i ->> 'id')::uuid FROM jsonb_array_elements(_items) i)
    ORDER BY id FOR UPDATE;
  UPDATE workspace_content_translations t
     SET draft_text = coalesce(t.draft_text, t.published_text),
         draft_state = coalesce(t.draft_state, 'reviewed'),
         draft_origin = coalesce(t.draft_origin, t.published_origin),
         draft_source_hash = coalesce(t.draft_source_hash, t.published_source_hash),
         published_text = NULL, published_origin = NULL, published_source_hash = NULL, actor_id = NULL, published_at = NULL,
         revision = t.revision + 1, updated_by = _actor, updated_at = clock_timestamp()
    FROM jsonb_array_elements(_items) i
   WHERE t.id = (i ->> 'id')::uuid AND t.workspace_id = _workspace_id
     AND t.revision = (i ->> 'revision')::integer AND t.published_text IS NOT NULL;
  GET DIAGNOSTICS _n = ROW_COUNT;
  IF _n <> jsonb_array_length(_items) THEN
    RAISE EXCEPTION 'content_translation_changed' USING ERRCODE = 'P0001';
  END IF;
  RETURN _n;
END;
$fn_unpublish$;

-- 7. A topic or an example question is named by its label (its id is the
-- label's hash): an edited label takes its translations along, which are then
-- outdated and not lost. Nobody knows whether the new label says the same or
-- is another topic, so what was published becomes a draft: visitors read the
-- new label itself until somebody looked. What it already has stays. _moves:
-- [{ from, to }].
CREATE OR REPLACE FUNCTION public.content_translation_move(_workspace_id uuid, _kind text, _moves jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $fn_move$
DECLARE _n integer;
BEGIN
  UPDATE workspace_content_translations t
     SET item_id = m ->> 'to',
         draft_text = coalesce(t.draft_text, t.published_text),
         draft_state = coalesce(t.draft_state, 'reviewed'),
         draft_origin = coalesce(t.draft_origin, t.published_origin),
         draft_source_hash = coalesce(t.draft_source_hash, t.published_source_hash),
         published_text = NULL, published_origin = NULL, published_source_hash = NULL, actor_id = NULL, published_at = NULL,
         revision = t.revision + 1, updated_at = clock_timestamp()
    FROM jsonb_array_elements(_moves) m
   WHERE t.workspace_id = _workspace_id AND t.kind = _kind AND t.item_id = m ->> 'from'
     AND NOT EXISTS (
       SELECT 1 FROM workspace_content_translations o
        WHERE o.workspace_id = _workspace_id AND o.kind = _kind AND o.item_id = m ->> 'to'
          AND o.field = t.field AND o.language = t.language);
  GET DIAGNOSTICS _n = ROW_COUNT;
  RETURN _n;
END;
$fn_move$;

-- 8. Who asks the model for one unit. _request_id is one press of the button:
-- the same press never pays twice; another press tries a failed unit again,
-- and a ready one only with _again ("Translate again").
CREATE OR REPLACE FUNCTION public.content_translation_claim(
  _workspace_id uuid, _unit_hash text, _target text, _request_id uuid, _actor uuid,
  _again boolean DEFAULT false, _lease_seconds integer DEFAULT 120, _max_attempts integer DEFAULT 20)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $fn_claim$
DECLARE
  _row public.content_translation_units;
  _until timestamptz := clock_timestamp() + make_interval(secs => LEAST(GREATEST(_lease_seconds, 1), 3600));
BEGIN
  -- An answer that was paid for never goes: it is asked for again as long as its text stands somewhere.
  DELETE FROM content_translation_units u WHERE u.id IN (
    SELECT old.id FROM content_translation_units old
     WHERE old.updated_at < now() - interval '30 days' AND old.status = 'failed'
       AND NOT (old.workspace_id = _workspace_id AND old.unit_hash = _unit_hash AND old.target_language = _target)
     ORDER BY old.updated_at LIMIT 50 FOR UPDATE SKIP LOCKED);

  INSERT INTO content_translation_units (workspace_id, unit_hash, target_language, request_id, lease_token, lease_expires_at, created_by)
  VALUES (_workspace_id, _unit_hash, _target, _request_id, gen_random_uuid(), _until, _actor)
  ON CONFLICT ON CONSTRAINT content_translation_units_unit DO NOTHING
  RETURNING * INTO _row;
  IF FOUND THEN RETURN jsonb_build_object('outcome', 'claimed', 'unit', to_jsonb(_row)); END IF;

  SELECT * INTO _row FROM content_translation_units
   WHERE workspace_id = _workspace_id AND unit_hash = _unit_hash AND target_language = _target FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'content_translation_gone' USING ERRCODE = 'P0002'; END IF;

  IF _row.status = 'pending' THEN
    IF _row.lease_expires_at > clock_timestamp() THEN
      RETURN jsonb_build_object('outcome', 'existing', 'unit', to_jsonb(_row));
    END IF;
    IF EXISTS (SELECT 1 FROM ai_runs r JOIN ai_usage_events e ON e.run_id = r.id
                WHERE r.operation_idempotency_key = 'content_translation:' || _row.id || ':' || _row.attempt) THEN
      UPDATE content_translation_units SET status = 'failed', error_code = 'answer_lost', lease_token = NULL,
             lease_expires_at = NULL, updated_at = clock_timestamp()
       WHERE id = _row.id RETURNING * INTO _row;
    END IF;
  END IF;

  IF (_row.status = 'ready' AND (NOT _again OR _row.request_id = _request_id))
     OR (_row.status = 'failed' AND _row.request_id = _request_id) THEN
    RETURN jsonb_build_object('outcome', 'existing', 'unit', to_jsonb(_row));
  END IF;
  IF _row.attempt >= _max_attempts THEN
    IF _row.status = 'pending' THEN
      UPDATE content_translation_units SET status = 'failed', error_code = 'ai_unavailable', lease_token = NULL,
             lease_expires_at = NULL, updated_at = clock_timestamp()
       WHERE id = _row.id RETURNING * INTO _row;
    END IF;
    RETURN jsonb_build_object('outcome', 'attempts_used', 'unit', to_jsonb(_row));
  END IF;
  UPDATE content_translation_units
     SET status = 'pending', attempt = attempt + 1, request_id = _request_id, translated_text = NULL, error_code = NULL,
         lease_token = gen_random_uuid(), lease_expires_at = _until, updated_at = clock_timestamp()
   WHERE id = _row.id RETURNING * INTO _row;
  RETURN jsonb_build_object('outcome', 'claimed', 'unit', to_jsonb(_row));
END;
$fn_claim$;

CREATE OR REPLACE FUNCTION public.content_translation_finish(_id uuid, _lease_token uuid, _text text, _error_code text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $fn_finish$
DECLARE _row public.content_translation_units;
BEGIN
  UPDATE content_translation_units
     SET status = CASE WHEN _error_code IS NULL THEN 'ready' ELSE 'failed' END,
         translated_text = CASE WHEN _error_code IS NULL THEN _text END, error_code = _error_code,
         lease_token = NULL, lease_expires_at = NULL, updated_at = clock_timestamp()
   WHERE id = _id AND status = 'pending' AND lease_token = _lease_token
  RETURNING * INTO _row;
  RETURN CASE WHEN FOUND THEN to_jsonb(_row) END;
END;
$fn_finish$;

-- 9. The help search over the published translations of one language: the
-- articles whose title, summary or text has one of the terms, newest first,
-- as kb_search_folded answers for the originals (the same folding, plain-text
-- terms, and with _with_content the text of the newest 16 MiB).
CREATE OR REPLACE FUNCTION public.content_translation_kb_search(
  _workspace_id uuid, _language text, _terms text[],
  _with_content boolean DEFAULT true, _widget_only boolean DEFAULT false)
RETURNS TABLE (article_id uuid) LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public, pg_temp
AS $fn_search$
  WITH needles AS (
    SELECT DISTINCT lower(kb_search_fold(term)) AS needle
      FROM unnest(coalesce(_terms, ARRAY[]::text[])) AS term
     WHERE btrim(kb_search_fold(term)) <> ''
  ),
  texts AS (
    SELECT a.id AS aid, a.updated_at AS changed, t.id AS tid, t.field AS part,
           sum(CASE WHEN t.field = 'content' THEN octet_length(t.published_text) ELSE 0 END)
             OVER (ORDER BY a.updated_at DESC NULLS LAST, a.id ROWS UNBOUNDED PRECEDING) AS upto
      FROM workspace_content_translations t
      JOIN knowledge_base_articles a ON a.id::text = t.item_id AND a.workspace_id = _workspace_id
     WHERE t.workspace_id = _workspace_id AND t.kind = 'kb_article' AND t.language = _language
       AND t.published_text IS NOT NULL AND t.field IN ('title', 'excerpt', 'content')
       AND a.status = 'published' AND (NOT _widget_only OR a.visible_in_widget)
  )
  SELECT x.aid
    FROM texts x
    JOIN workspace_content_translations t ON t.id = x.tid
    CROSS JOIN LATERAL (
      SELECT CASE WHEN x.part <> 'content' OR (_with_content AND x.upto <= 16777216)
                  THEN lower(kb_search_fold(t.published_text)) END AS folded OFFSET 0
    ) f
   WHERE EXISTS (SELECT 1 FROM needles n WHERE strpos(f.folded, n.needle) > 0)
   GROUP BY x.aid, x.changed
   ORDER BY x.changed DESC NULLS LAST, x.aid
$fn_search$;

-- 10. The articles' text as a list compares it (SHA-256 of the stored text),
-- without reading the texts out of the database.
CREATE OR REPLACE FUNCTION public.content_translation_article_hashes(_workspace_id uuid, _article_ids uuid[])
RETURNS TABLE (article_id uuid, content_hash text) LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public, pg_temp
AS $fn_hashes$
  SELECT a.id, encode(sha256(convert_to(a.content, 'UTF8')), 'hex')
    FROM knowledge_base_articles a
   WHERE a.workspace_id = _workspace_id AND a.id = ANY (_article_ids) AND a.content <> ''
$fn_hashes$;

-- 11. A deleted article, category, department or rule takes its translations along.
CREATE OR REPLACE FUNCTION public.tg_drop_content_translations()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $fn_drop$
BEGIN
  DELETE FROM public.workspace_content_translations
   WHERE workspace_id = OLD.workspace_id AND kind = TG_ARGV[0] AND item_id = OLD.id::text;
  RETURN NULL;
END;
$fn_drop$;

-- A field or an option that left the call form. An option is named by the hash
-- of its value (contentOptionField in shared/contentTranslation.ts).
CREATE OR REPLACE FUNCTION public.tg_drop_call_form_translations()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $fn_form$
BEGIN
  DELETE FROM public.workspace_content_translations t
   WHERE t.workspace_id = NEW.workspace_id AND t.kind = 'call_form' AND NOT EXISTS (
     SELECT 1 FROM jsonb_array_elements(NEW.pre_call_form_schema) f
      WHERE f ->> 'id' = t.item_id
        AND (t.field NOT LIKE 'o.%' OR EXISTS (
          SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(f -> 'options') = 'array' THEN f -> 'options' ELSE '[]'::jsonb END) o
           WHERE t.field = 'o.' || left(encode(sha256(convert_to(o ->> 'value', 'UTF8')), 'hex'), 16))));
  RETURN NULL;
END;
$fn_form$;

DO $m449d$
DECLARE _function text;
BEGIN
  FOREACH _function IN ARRAY ARRAY[
    'public.content_translation_save(jsonb, integer, uuid)',
    'public.content_translation_review(uuid, jsonb, uuid)',
    'public.content_translation_publish(uuid, jsonb, uuid)',
    'public.content_translation_unpublish(uuid, jsonb, uuid)',
    'public.content_translation_move(uuid, text, jsonb)',
    'public.content_translation_kb_search(uuid, text, text[], boolean, boolean)',
    'public.content_translation_article_hashes(uuid, uuid[])',
    'public.content_translation_claim(uuid, text, text, uuid, uuid, boolean, integer, integer)',
    'public.content_translation_finish(uuid, uuid, text, text)',
    'public.tg_drop_content_translations()',
    'public.tg_drop_call_form_translations()'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', _function);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', _function); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON FUNCTION %s FROM authenticated', _function); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', _function); END IF;
  END LOOP;
END $m449d$;

DO $m449d$
DECLARE _t record;
BEGIN
  FOR _t IN SELECT * FROM (VALUES
      ('knowledge_base_articles', 'kb_article'), ('knowledge_base_categories', 'kb_category'),
      ('workspace_departments', 'department'), ('widget_smart_rules', 'smart_rule')) v(tbl, kind) LOOP
    IF to_regclass('public.' || _t.tbl) IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM pg_trigger WHERE tgname = 'trg_drop_content_translations' AND tgrelid = ('public.' || _t.tbl)::regclass) THEN
      EXECUTE format('CREATE TRIGGER trg_drop_content_translations AFTER DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.tg_drop_content_translations(%L)', _t.tbl, _t.kind);
    END IF;
  END LOOP;
  IF to_regclass('public.call_center_settings') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'trg_drop_call_form_translations' AND tgrelid = 'public.call_center_settings'::regclass) THEN
    CREATE TRIGGER trg_drop_call_form_translations AFTER UPDATE OF pre_call_form_schema ON public.call_center_settings FOR EACH ROW
      WHEN (OLD.pre_call_form_schema IS DISTINCT FROM NEW.pre_call_form_schema AND jsonb_typeof(NEW.pre_call_form_schema) = 'array')
      EXECUTE FUNCTION public.tg_drop_call_form_translations();
  END IF;
END $m449d$;

-- 12. Purge lists (331): the texts are settings, the AI's working copies are data.
DO $purge$
DECLARE _tables text[]; _p record;
BEGIN
  FOR _p IN SELECT * FROM (VALUES
      ('admin_reset_settings_tables', 'workspace_content_translations'),
      ('admin_reset_operational_tables', 'content_translation_units')) v(fn, tbl) LOOP
    CONTINUE WHEN to_regprocedure('public.' || _p.fn || '()') IS NULL;
    EXECUTE format('SELECT public.%I()', _p.fn) INTO _tables;
    IF NOT (_p.tbl = ANY (_tables)) THEN
      EXECUTE format('CREATE OR REPLACE FUNCTION public.%I() RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = public AS $list$ SELECT %L::text[] $list$',
        _p.fn, array_append(_tables, _p.tbl));
    END IF;
  END LOOP;
END $purge$;

RESET lock_timeout;
