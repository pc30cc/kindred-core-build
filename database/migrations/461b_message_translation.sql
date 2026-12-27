-- 461b — Two-way translation of a website conversation
-- (docs/visitor-widget/P2B.md; rules and limits: shared/messageTranslation.ts).
--
--   conversation_translation_settings   per conversation: on or off (off
--     unless a row says otherwise, so off everywhere now), and the visitor's
--     language: the operator's choice, or what their messages were found to
--     be in;
--   message_translations                every translation: of a visitor's
--     message (`inbound`, one per message, text revision and language) and of
--     an operator's reply before it is sent (`outbound`, with the operator's
--     own text; tied to the message once sent). The message's body stays what
--     the visitor wrote or reads. Server-only: a visitor's answers never
--     carry a row of it;
--   profiles.chat_reading_language      the language a member reads chats in;
--     NULL (everyone now) = the language of their panel;
--   message_translation_claim()         who may ask the model for one
--     translation: one worker at a time for a limited time. A worker that
--     went away is judged by the billing run of its try: if that use was
--     counted, the try failed (`answer_lost`) and only a person starts
--     another; if not, the caller gets a new try;
--   message_translation_finish()        stores its outcome, while the claim
--     is still the worker's;
--   two triggers: a changed translation touches its message's updated_at, so
--     that `?since=` reads carry it (as 276 does for reactions), and a changed
--     message body (an edit, an erasure) deletes the message's translations.
--
-- Both tables go with "Delete the data" (331's operational list). A member's
-- deletion empties created_by and updated_by (413 reads the columns by name).
--
-- Rollout: applied by hand on WebYar BEFORE the merge (CLAUDE.md,
-- Migrations), after a dry run inside BEGIN … ROLLBACK; by its migrator on
-- RESPOK, on push. Needs 073, 276 and 331. Re-runnable, no transaction of its
-- own, writes no data, touches no financial table (it reads ai_runs and
-- ai_usage_events) or archive schema. No twin under supabase/migrations (that
-- pairing ended at 249). Before this file the panel shows no translation and
-- its writes answer 409 (`translation_migration_required`).
-- Way back: the older code reads none of it; nothing has to be dropped.

SET lock_timeout = '5s';

-- ─── 1. A member's reading language ───────────────────────────────────────
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS chat_reading_language text;

DO $m461b$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.profiles'::regclass AND conname = 'profiles_chat_reading_language_check'
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_chat_reading_language_check
      CHECK (chat_reading_language IS NULL OR chat_reading_language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$');
  END IF;
END $m461b$;

COMMENT ON COLUMN public.profiles.chat_reading_language IS
  'The language this person reads translated chats in (a language tag, shared/visitorLanguages.ts); NULL = the language of their panel. Migration 461b.';

-- ─── 2. A conversation's setting ──────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.conversation_translation_settings (
  conversation_id           uuid PRIMARY KEY REFERENCES public.conversations(id) ON DELETE CASCADE,
  workspace_id              uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  enabled                   boolean NOT NULL DEFAULT false,
  visitor_language          text,
  detected_visitor_language text,
  created_by                uuid,
  updated_by                uuid,
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT conversation_translation_settings_language_check CHECK (
    (visitor_language IS NULL OR visitor_language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$')
    AND (detected_visitor_language IS NULL OR detected_visitor_language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$'))
);

CREATE INDEX IF NOT EXISTS idx_conversation_translation_settings_workspace
  ON public.conversation_translation_settings (workspace_id);

COMMENT ON TABLE public.conversation_translation_settings IS
  'Whether an operator turned translation on for a conversation (no row = off), and the visitor''s language: visitor_language is the operator''s choice, detected_visitor_language what the visitor''s own messages were found to be in. Server-only. Migration 461b.';

-- ─── 3. The translations ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.message_translations (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  conversation_id  uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  direction        text NOT NULL,
  message_id       uuid REFERENCES public.conversation_messages(id) ON DELETE CASCADE,
  draft_id         uuid,
  operation_key    text NOT NULL,
  source_hash      text NOT NULL,
  source_text      text,
  requested_source_language text,
  source_language  text,
  target_language  text NOT NULL,
  status           text NOT NULL DEFAULT 'pending',
  attempt          integer NOT NULL DEFAULT 1,
  lease_token      uuid,
  lease_expires_at timestamptz,
  translated_text  text,
  corrected_text   text,
  skip_reason      text,
  error_code       text,
  send_key         text,
  send_key_at      timestamptz,
  created_by       uuid,
  updated_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT message_translations_operation_key UNIQUE (operation_key),
  CONSTRAINT message_translations_keys_check CHECK (
    operation_key ~ '^[0-9a-f]{64}$' AND source_hash ~ '^[0-9a-f]{64}$' AND attempt BETWEEN 1 AND 1000),
  -- A visitor's message is its own original; a reply keeps what the operator wrote.
  CONSTRAINT message_translations_direction_check CHECK (
    (direction = 'inbound' AND message_id IS NOT NULL AND draft_id IS NULL AND source_text IS NULL
       AND corrected_text IS NULL AND send_key IS NULL)
    OR (direction = 'outbound' AND draft_id IS NOT NULL AND source_text IS NOT NULL)),
  CONSTRAINT message_translations_status_check CHECK (
    (status = 'pending' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL
       AND translated_text IS NULL AND corrected_text IS NULL)
    OR (status = 'ready' AND translated_text IS NOT NULL)
    OR (status = 'failed' AND error_code IS NOT NULL AND translated_text IS NULL AND corrected_text IS NULL)
    OR (status = 'skipped' AND skip_reason IS NOT NULL AND translated_text IS NULL AND corrected_text IS NULL)),
  CONSTRAINT message_translations_language_check CHECK (
    target_language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$'
    AND (source_language IS NULL OR source_language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$')
    AND (requested_source_language IS NULL OR requested_source_language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$')),
  CONSTRAINT message_translations_size_check CHECK (
    char_length(coalesce(source_text, '')) <= 4000
    AND char_length(coalesce(translated_text, '')) <= 16000
    AND char_length(coalesce(corrected_text, '')) <= 16000
    AND char_length(coalesce(error_code, '')) <= 64
    AND char_length(coalesce(skip_reason, '')) <= 64
    AND char_length(coalesce(send_key, '')) <= 64),
  -- Only a ready translation is ever sent.
  CONSTRAINT message_translations_sent_check CHECK (
    direction = 'inbound' OR (message_id IS NULL AND send_key IS NULL) OR status = 'ready')
);

CREATE INDEX IF NOT EXISTS idx_message_translations_message
  ON public.message_translations (message_id) WHERE message_id IS NOT NULL;
-- One reply, one original.
CREATE UNIQUE INDEX IF NOT EXISTS message_translations_one_per_reply
  ON public.message_translations (message_id) WHERE direction = 'outbound' AND message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_message_translations_conversation
  ON public.message_translations (conversation_id);
CREATE INDEX IF NOT EXISTS idx_message_translations_workspace
  ON public.message_translations (workspace_id);
-- The replies that were never sent, by age (message_translation_claim()).
CREATE INDEX IF NOT EXISTS idx_message_translations_unsent
  ON public.message_translations (created_at) WHERE direction = 'outbound' AND message_id IS NULL;

COMMENT ON TABLE public.message_translations IS
  'Translations of a website conversation''s messages, for its operators only: of a visitor''s message (inbound), and of a reply before it is sent (outbound, source_text being the operator''s own words; the body the visitor reads is corrected_text, else translated_text). operation_key is the SHA-256 of what makes two requests the same work (shared/messageTranslation.ts). Rows are claimed through message_translation_claim(). Server-only. Migration 461b.';

DO $m461b$
DECLARE
  _table text;
BEGIN
  FOREACH _table IN ARRAY ARRAY['conversation_translation_settings', 'message_translations'] LOOP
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
      IF NOT EXISTS (
        SELECT 1 FROM pg_policies
         WHERE schemaname = 'public' AND tablename = _table AND policyname = 'service_role_only'
      ) THEN
        EXECUTE format('CREATE POLICY service_role_only ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true)', _table);
      END IF;
    END IF;
  END LOOP;
END $m461b$;

-- ─── 4. The claim ─────────────────────────────────────────────────────────
-- _op: workspace_id, conversation_id, direction, message_id, draft_id,
-- operation_key, source_hash, source_text, requested_source_language,
-- target_language, actor_id. _retry: a person asked again after a failure (or
-- for a translation that was skipped). Answers { outcome, translation }:
--   claimed   the caller translates now and stores it with the row's
--             lease_token; the run's key is
--             'message_translation:' || id || ':' || attempt
--   existing  `translation` as it is: ready, skipped, failed, or pending with
--             another worker
--   attempts_used   every try is used
CREATE OR REPLACE FUNCTION public.message_translation_claim(
  _op jsonb,
  _retry boolean DEFAULT false,
  _lease_seconds integer DEFAULT 120,
  _max_attempts integer DEFAULT 20
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $fn_translation_claim$
DECLARE
  _row public.message_translations;
  _until timestamptz := clock_timestamp() + make_interval(secs => LEAST(GREATEST(_lease_seconds, 1), 3600));
  _actor uuid := NULLIF(_op ->> 'actor_id', '')::uuid;
BEGIN
  -- The conversation is the workspace's: a wrong pair writes nothing.
  IF NOT EXISTS (
    SELECT 1 FROM conversations c
     WHERE c.id = (_op ->> 'conversation_id')::uuid AND c.workspace_id = (_op ->> 'workspace_id')::uuid
  ) THEN
    RAISE EXCEPTION 'conversation_not_found' USING ERRCODE = 'P0002';
  END IF;

  -- A visitor's message is translated as it is now: one edited or erased since
  -- it was read leaves nothing here. Locked first, as an edit locks it.
  IF _op ->> 'direction' = 'inbound' THEN
    PERFORM 1 FROM conversation_messages m
      WHERE m.id = (_op ->> 'message_id')::uuid
        AND m.conversation_id = (_op ->> 'conversation_id')::uuid
        AND m.sender_type = 'contact'
        AND encode(sha256(convert_to(m.body, 'UTF8')), 'hex') = _op ->> 'source_hash'
      FOR NO KEY UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'translation_gone' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  -- Replies that were written and never sent do not stay.
  DELETE FROM message_translations t
   WHERE t.id IN (
     SELECT old.id FROM message_translations old
      WHERE old.direction = 'outbound' AND old.message_id IS NULL
        AND old.created_at < now() - interval '7 days'
        AND (old.lease_expires_at IS NULL OR old.lease_expires_at < now())
      ORDER BY old.created_at LIMIT 50
      FOR UPDATE SKIP LOCKED);

  INSERT INTO message_translations (
    workspace_id, conversation_id, direction, message_id, draft_id, operation_key, source_hash, source_text,
    requested_source_language, target_language, lease_token, lease_expires_at, created_by, updated_by
  ) VALUES (
    (_op ->> 'workspace_id')::uuid, (_op ->> 'conversation_id')::uuid, _op ->> 'direction',
    NULLIF(_op ->> 'message_id', '')::uuid, NULLIF(_op ->> 'draft_id', '')::uuid,
    _op ->> 'operation_key', _op ->> 'source_hash', _op ->> 'source_text',
    NULLIF(_op ->> 'requested_source_language', ''), _op ->> 'target_language',
    gen_random_uuid(), _until, _actor, _actor
  )
  ON CONFLICT (operation_key) DO NOTHING
  RETURNING * INTO _row;
  IF FOUND THEN
    RETURN jsonb_build_object('outcome', 'claimed', 'translation', to_jsonb(_row));
  END IF;

  SELECT * INTO _row FROM message_translations WHERE operation_key = _op ->> 'operation_key' FOR UPDATE;
  IF NOT FOUND THEN
    -- It went between the two statements (its message was edited or erased).
    RAISE EXCEPTION 'translation_gone' USING ERRCODE = 'P0002';
  END IF;

  IF _row.status = 'pending' THEN
    IF _row.lease_expires_at > clock_timestamp() THEN
      RETURN jsonb_build_object('outcome', 'existing', 'translation', to_jsonb(_row));
    END IF;
    -- Its worker went away. Was that try's use counted?
    IF EXISTS (
      SELECT 1 FROM ai_runs r JOIN ai_usage_events e ON e.run_id = r.id
       WHERE r.operation_idempotency_key = 'message_translation:' || _row.id || ':' || _row.attempt
    ) THEN
      UPDATE message_translations
         SET status = 'failed', error_code = 'answer_lost', lease_token = NULL, lease_expires_at = NULL,
             updated_at = clock_timestamp()
       WHERE id = _row.id
      RETURNING * INTO _row;
    END IF;
  END IF;

  IF _row.status = 'ready'
     OR (_row.status IN ('failed', 'skipped') AND NOT _retry) THEN
    RETURN jsonb_build_object('outcome', 'existing', 'translation', to_jsonb(_row));
  END IF;
  IF _row.attempt >= _max_attempts THEN
    IF _row.status = 'pending' THEN
      UPDATE message_translations
         SET status = 'failed', error_code = 'ai_unavailable', lease_token = NULL, lease_expires_at = NULL,
             updated_at = clock_timestamp()
       WHERE id = _row.id
      RETURNING * INTO _row;
    END IF;
    RETURN jsonb_build_object('outcome', 'attempts_used', 'translation', to_jsonb(_row));
  END IF;

  UPDATE message_translations
     SET status = 'pending', attempt = attempt + 1, lease_token = gen_random_uuid(), lease_expires_at = _until,
         error_code = NULL, skip_reason = NULL, updated_by = _actor, updated_at = clock_timestamp()
   WHERE id = _row.id
  RETURNING * INTO _row;
  RETURN jsonb_build_object('outcome', 'claimed', 'translation', to_jsonb(_row));
END;
$fn_translation_claim$;

COMMENT ON FUNCTION public.message_translation_claim(jsonb, boolean, integer, integer) IS
  'Claims one translation (message_translations.operation_key) for the caller, for a limited time: at most one worker asks the model for it. An expired claim whose billing run recorded usage becomes failed (answer_lost), never a second charge by itself. Migration 461b.';

-- Stores what a claim's worker got: _result is { status: ready | failed |
-- skipped, translated_text, source_language, error_code, skip_reason }. NULL,
-- and nothing written, when the claim is no longer the caller's: another
-- worker took it over, or the message was edited or erased meanwhile.
CREATE OR REPLACE FUNCTION public.message_translation_finish(
  _id uuid,
  _lease_token uuid,
  _result jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $fn_translation_finish$
DECLARE
  _row public.message_translations;
BEGIN
  -- The message before its translation, the order an edit takes them in.
  PERFORM 1 FROM conversation_messages m
    WHERE m.id = (SELECT t.message_id FROM message_translations t WHERE t.id = _id)
    FOR NO KEY UPDATE;
  UPDATE message_translations
     SET status = _result ->> 'status',
         translated_text = _result ->> 'translated_text',
         source_language = NULLIF(_result ->> 'source_language', ''),
         error_code = _result ->> 'error_code',
         skip_reason = _result ->> 'skip_reason',
         lease_token = NULL, lease_expires_at = NULL, updated_at = clock_timestamp()
   WHERE id = _id AND status = 'pending' AND lease_token = _lease_token
  RETURNING * INTO _row;
  RETURN CASE WHEN FOUND THEN to_jsonb(_row) END;
END;
$fn_translation_finish$;

COMMENT ON FUNCTION public.message_translation_finish(uuid, uuid, jsonb) IS
  'Stores the outcome of a claimed translation while the claim is still the caller''s (lease_token); NULL otherwise. Migration 461b.';

DO $m461b$
DECLARE
  _function text;
BEGIN
  FOREACH _function IN ARRAY ARRAY[
    'public.message_translation_claim(jsonb, boolean, integer, integer)',
    'public.message_translation_finish(uuid, uuid, jsonb)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', _function);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', _function);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM authenticated', _function);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', _function);
    END IF;
  END LOOP;
END $m461b$;

-- ─── 5. The triggers ──────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.tg_message_translations_touch_message()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $fn_translation_touch$
BEGIN
  -- A cascade, or the trigger below: nothing left to touch.
  IF pg_trigger_depth() > 1 THEN
    RETURN NULL;
  END IF;
  UPDATE public.conversation_messages SET updated_at = clock_timestamp() WHERE id = NEW.message_id;
  RETURN NULL;
END;
$fn_translation_touch$;

CREATE OR REPLACE FUNCTION public.tg_conversation_messages_drop_translations()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $fn_translation_drop$
BEGIN
  DELETE FROM public.message_translations WHERE message_id = NEW.id;
  RETURN NULL;
END;
$fn_translation_drop$;

DO $m461b$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
     WHERE tgname = 'trg_message_translations_touch_message' AND tgrelid = 'public.message_translations'::regclass
  ) THEN
    CREATE TRIGGER trg_message_translations_touch_message
      AFTER INSERT OR UPDATE ON public.message_translations
      FOR EACH ROW WHEN (NEW.message_id IS NOT NULL AND NEW.status <> 'pending')
      EXECUTE FUNCTION public.tg_message_translations_touch_message();
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
     WHERE tgname = 'trg_conversation_messages_drop_translations' AND tgrelid = 'public.conversation_messages'::regclass
  ) THEN
    CREATE TRIGGER trg_conversation_messages_drop_translations
      AFTER UPDATE OF body ON public.conversation_messages
      FOR EACH ROW WHEN (OLD.body IS DISTINCT FROM NEW.body)
      EXECUTE FUNCTION public.tg_conversation_messages_drop_translations();
  END IF;
END $m461b$;

-- ─── 6. "Delete the data" (331) ───────────────────────────────────────────
DO $purge$
DECLARE
  _tables text[];
  _table text;
BEGIN
  IF to_regprocedure('public.admin_reset_operational_tables()') IS NULL THEN
    RETURN;
  END IF;
  FOREACH _table IN ARRAY ARRAY['conversation_translation_settings', 'message_translations'] LOOP
    EXECUTE 'SELECT public.admin_reset_operational_tables()' INTO _tables;
    IF NOT (_table = ANY (_tables)) THEN
      EXECUTE format(
        'CREATE OR REPLACE FUNCTION public.admin_reset_operational_tables() RETURNS text[]
         LANGUAGE sql IMMUTABLE SET search_path = public AS $list$ SELECT %L::text[] $list$',
        array_append(_tables, _table));
    END IF;
  END LOOP;
END $purge$;

RESET lock_timeout;
