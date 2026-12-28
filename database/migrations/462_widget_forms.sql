-- 462 — The widget's forms (docs/visitor-widget/P3A.md).
--
--   widget_forms             the forms a workspace writes: what is asked after
--     the pre-chat form's own fields and the leave-a-message form's (one row
--     each), and the forms an operator sends into a chat. `document` is
--     shared/widgetForms.ts' FormDocument, checked by the server on every save;
--   widget_form_submissions  what visitors answered: each answer with the label
--     it was asked under, so it reads the same after the form changed; for a
--     box that was agreed to, the sentence, its language and its link. A
--     visitor's retry names the same client_submission_id and writes nothing
--     (request_hash tells it from corrected answers, which are refused).
--
-- A trigger takes the translations of a field, an option or a form that is
-- gone along (461d keeps them by item). created_by and updated_by are cleared
-- with a deleted member by 413, by NAME: keep the names.
--
-- A retention policy is seeded DISABLED, as 281's: nothing is deleted until a
-- Super Admin turns it on, and 171's fence holds the delete then.
--
-- Server-only tables (service_role). The forms are in the settings purge list
-- of 331, the answers in the operational one.
-- Before this file the server serves no form of the workspace's; a save answers
-- 409 (forms_migration_required).
--
-- Needs 169, 331, 413 and 461d.
--
-- Rollout: applied by hand on WebYar BEFORE the merge (CLAUDE.md, Migrations),
-- after a dry run inside BEGIN … ROLLBACK; by its migrator on RESPOK, on push.
-- Re-runnable, no transaction of its own, writes no customer data (one policy
-- row), touches no financial table or archive schema. No twin under
-- supabase/migrations (that pairing ended at 249).
-- Way back: the older code reads none of it; widgets are as before. Nothing
-- has to be dropped.

SET lock_timeout = '5s';

-- 1. The forms.
CREATE TABLE IF NOT EXISTS public.widget_forms (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  placement    text NOT NULL CHECK (placement IN ('prechat', 'offline', 'chat')),
  name         text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  enabled      boolean NOT NULL DEFAULT true,
  document     jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object' AND octet_length(document::text) <= 65536),
  revision     integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_by   uuid,
  updated_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
-- One pre-chat and one leave-a-message form per workspace.
CREATE UNIQUE INDEX IF NOT EXISTS widget_forms_one_per_place
  ON public.widget_forms (workspace_id, placement) WHERE placement <> 'chat';
CREATE INDEX IF NOT EXISTS idx_widget_forms_workspace ON public.widget_forms (workspace_id, placement, created_at);
COMMENT ON TABLE public.widget_forms IS
  'The forms a workspace writes for its chat widget (shared/widgetForms.ts). Server only.';

-- 2. The answers.
CREATE TABLE IF NOT EXISTS public.widget_form_submissions (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id         uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  form_id              uuid REFERENCES public.widget_forms(id) ON DELETE SET NULL,
  placement            text NOT NULL CHECK (placement IN ('prechat', 'offline', 'chat')),
  form_name            text NOT NULL CHECK (char_length(form_name) <= 120),
  form_revision        integer NOT NULL,
  client_submission_id uuid NOT NULL,
  visitor_id           text NOT NULL CHECK (char_length(visitor_id) BETWEEN 1 AND 255),
  contact_id           uuid REFERENCES public.contacts(id) ON DELETE CASCADE,
  conversation_id      uuid REFERENCES public.conversations(id) ON DELETE CASCADE,
  message_id           uuid REFERENCES public.conversation_messages(id) ON DELETE SET NULL,
  answers              jsonb NOT NULL CHECK (jsonb_typeof(answers) = 'array' AND octet_length(answers::text) <= 131072),
  request_hash         text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  language             text NOT NULL CHECK (language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$'),
  revision             integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT widget_form_submissions_once UNIQUE (workspace_id, visitor_id, client_submission_id)
);
CREATE INDEX IF NOT EXISTS idx_widget_form_submissions_conversation
  ON public.widget_form_submissions (conversation_id, created_at) WHERE conversation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_widget_form_submissions_contact
  ON public.widget_form_submissions (contact_id, created_at) WHERE contact_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_widget_form_submissions_message
  ON public.widget_form_submissions (message_id) WHERE message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_widget_form_submissions_form
  ON public.widget_form_submissions (form_id) WHERE form_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_widget_form_submissions_age
  ON public.widget_form_submissions (created_at);
COMMENT ON TABLE public.widget_form_submissions IS
  'What visitors answered in the widget''s forms, each answer with the label it was asked under. Personal data: exported and erased with the contact. Server only.';
COMMENT ON COLUMN public.widget_form_submissions.request_hash IS
  'SHA-256 of what was sent first under this client_submission_id: other answers under it are refused, never taken for a retry.';
COMMENT ON COLUMN public.widget_form_submissions.conversation_id IS
  'NULL for a pre-chat form until the visitor''s first message.';

DO $m462$
DECLARE _table text;
BEGIN
  FOREACH _table IN ARRAY ARRAY['widget_forms', 'widget_form_submissions'] LOOP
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
END $m462$;

-- 3. A form, a field or an option that is gone takes its translations along.
CREATE OR REPLACE FUNCTION public.tg_drop_widget_form_translations()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp
AS $fn_drop$
DECLARE _form text := OLD.id::text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM workspace_content_translations t
     WHERE t.workspace_id = OLD.workspace_id AND t.kind = 'widget_form'
       AND (t.item_id = _form OR starts_with(t.item_id, _form || '.'));
    RETURN OLD;
  END IF;
  DELETE FROM workspace_content_translations t
   WHERE t.workspace_id = OLD.workspace_id AND t.kind = 'widget_form' AND starts_with(t.item_id, _form || '.')
     AND NOT EXISTS (
       SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(NEW.document -> 'fields') = 'array' THEN NEW.document -> 'fields' ELSE '[]'::jsonb END) f
        WHERE t.item_id = _form || '.' || (f ->> 'id')
          AND (NOT starts_with(t.field, 'o.') OR EXISTS (
            SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(f -> 'options') = 'array' THEN f -> 'options' ELSE '[]'::jsonb END) o
             WHERE t.field = 'o.' || (o ->> 'id'))));
  RETURN NEW;
END;
$fn_drop$;
DROP TRIGGER IF EXISTS trg_drop_widget_form_translations ON public.widget_forms;
CREATE TRIGGER trg_drop_widget_form_translations AFTER DELETE OR UPDATE OF document ON public.widget_forms
  FOR EACH ROW EXECUTE FUNCTION public.tg_drop_widget_form_translations();

DO $m462$
DECLARE _function text := 'public.tg_drop_widget_form_translations()';
BEGIN
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', _function);
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', _function); END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON FUNCTION %s FROM authenticated', _function); END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', _function); END IF;
END $m462$;

-- 4. How long they are kept: said, and off.
INSERT INTO public.data_retention_policies
  (policy_key, table_name, timestamp_column, category, retention_mode, hot_retention_days, keep_last_n,
   workspace_overridable, enabled, batch_size, description)
VALUES
  ('widget_form_submissions', 'widget_form_submissions', 'created_at', 'analytics', 'rolling', 730, NULL, false, false, 2000,
   'Answers to the widget''s forms — 24 months after they were given')
ON CONFLICT (policy_key) DO NOTHING;

-- 5. Purge lists (331): the forms are settings, the answers are data.
DO $purge$
DECLARE _tables text[]; _p record;
BEGIN
  FOR _p IN SELECT * FROM (VALUES
      ('admin_reset_settings_tables', 'widget_forms'),
      ('admin_reset_operational_tables', 'widget_form_submissions')) v(fn, tbl) LOOP
    CONTINUE WHEN to_regprocedure('public.' || _p.fn || '()') IS NULL;
    EXECUTE format('SELECT public.%I()', _p.fn) INTO _tables;
    IF NOT (_p.tbl = ANY (_tables)) THEN
      EXECUTE format('CREATE OR REPLACE FUNCTION public.%I() RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = public AS $list$ SELECT %L::text[] $list$',
        _p.fn, array_append(_tables, _p.tbl));
    END IF;
  END LOOP;
END $purge$;

RESET lock_timeout;
