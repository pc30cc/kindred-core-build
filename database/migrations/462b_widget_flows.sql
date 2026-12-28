-- 462b — The widget's guided flows (docs/visitor-widget/P3B.md).
--
--   widget_flows            the flows a workspace writes: the draft its editor
--     saves (draft_version counts the saves, so that two editors never
--     overwrite each other), whether visitors may start it, and which revision
--     they get;
--   widget_flow_revisions   what was published, one row each, never changed: a
--     visitor finishes on the revision they started, and an older one can be
--     brought back into the draft;
--   widget_flow_runs        one visitor's way through one revision: what they
--     answered (ids, and a department's name), where they stand, and the
--     conversation once there is one. Starting one makes no conversation.
--
-- `document` and `draft` are shared/widgetFlows.ts' FlowDocument, `path` its
-- FlowPath, checked by the server on every write. The server decides where a
-- step leads; the functions here decide only that it happens once:
--   widget_flow_publish   the draft as the next revision, unless another save
--     came between;
--   widget_flow_start     one active run per visitor, one per start_id;
--   widget_flow_advance   one move per step: under the run's row lock an action
--     already taken answers `duplicate`, one made on another step `stale`.
-- settled_step says up to which move the message, the conversation and the
-- hand-over were written: a retry finishes what a crash left.
--
-- A trigger takes the translations of a step that is in neither the draft nor
-- the live revision along (461d keeps them by item). created_by and updated_by
-- are cleared with a deleted member by 413, by NAME: keep the names.
--
-- A retention policy is seeded DISABLED, as 462's: nothing is deleted until a
-- Super Admin turns it on, and 171's fence holds the delete then.
--
-- Server-only (service_role). The flows and their revisions are in the settings
-- purge list of 331, the runs in the operational one.
-- Before this file the server offers no flow; a save answers 409
-- (flows_migration_required).
--
-- Needs 169, 331, 413 and 461d; not 462 (a flow without a form step).
--
-- Rollout: applied by hand on WebYar BEFORE the merge (CLAUDE.md, Migrations),
-- after a dry run inside BEGIN … ROLLBACK; by its migrator on RESPOK, on push.
-- Re-runnable, no transaction of its own, writes no customer data (one policy
-- row), touches no financial table or archive schema. No twin under
-- supabase/migrations (that pairing ended at 249).
-- Way back: the older code reads none of it; widgets are as before. Nothing
-- has to be dropped.

SET lock_timeout = '5s';

-- 1. The flows.
CREATE TABLE IF NOT EXISTS public.widget_flows (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'live', 'paused')),
  draft         jsonb NOT NULL CHECK (jsonb_typeof(draft) = 'object' AND octet_length(draft::text) <= 131072),
  draft_version integer NOT NULL DEFAULT 1 CHECK (draft_version > 0),
  live_revision integer CHECK (live_revision > 0),
  created_by    uuid,
  updated_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT widget_flows_live_has_revision CHECK ((status = 'draft') = (live_revision IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_widget_flows_workspace ON public.widget_flows (workspace_id, created_at);
COMMENT ON TABLE public.widget_flows IS
  'The guided flows a workspace writes for its chat widget (shared/widgetFlows.ts): the draft and which revision is live. Server only.';

-- 2. What was published.
CREATE TABLE IF NOT EXISTS public.widget_flow_revisions (
  flow_id      uuid NOT NULL REFERENCES public.widget_flows(id) ON DELETE CASCADE,
  revision     integer NOT NULL CHECK (revision > 0),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  document     jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object' AND octet_length(document::text) <= 131072),
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (flow_id, revision)
);
CREATE INDEX IF NOT EXISTS idx_widget_flow_revisions_workspace ON public.widget_flow_revisions (workspace_id);
COMMENT ON TABLE public.widget_flow_revisions IS
  'Published revisions of guided flows. A row is never changed (only its author is cleared with them) and goes only with its flow. Server only.';

-- 3. A visitor's way.
CREATE TABLE IF NOT EXISTS public.widget_flow_runs (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id       uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  flow_id            uuid NOT NULL REFERENCES public.widget_flows(id) ON DELETE CASCADE,
  revision           integer NOT NULL,
  visitor_id         text NOT NULL CHECK (char_length(visitor_id) BETWEEN 1 AND 255),
  start_id           uuid NOT NULL,
  language           text NOT NULL CHECK (language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$'),
  status             text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended')),
  outcome            text CHECK (outcome IN ('finished', 'human', 'offline', 'ai', 'message', 'replaced')),
  step               integer NOT NULL DEFAULT 0 CHECK (step >= 0),
  node               text NOT NULL CHECK (char_length(node) <= 20),
  path               jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(path) = 'array' AND octet_length(path::text) <= 65536),
  earlier            jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(earlier) = 'array' AND octet_length(earlier::text) <= 65536),
  department_id      uuid,
  actions            uuid[] NOT NULL DEFAULT '{}',
  settled_step       integer NOT NULL DEFAULT 0,
  conversation_id    uuid REFERENCES public.conversations(id) ON DELETE CASCADE,
  summary_message_id uuid REFERENCES public.conversation_messages(id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (flow_id, revision) REFERENCES public.widget_flow_revisions (flow_id, revision) ON DELETE CASCADE,
  CONSTRAINT widget_flow_runs_once UNIQUE (workspace_id, visitor_id, start_id),
  CONSTRAINT widget_flow_runs_ended_with CHECK (status = 'active' OR outcome IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS widget_flow_runs_one_active
  ON public.widget_flow_runs (workspace_id, visitor_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_widget_flow_runs_conversation
  ON public.widget_flow_runs (conversation_id) WHERE conversation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_widget_flow_runs_summary
  ON public.widget_flow_runs (summary_message_id) WHERE summary_message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_widget_flow_runs_flow ON public.widget_flow_runs (flow_id, revision);
CREATE INDEX IF NOT EXISTS idx_widget_flow_runs_age ON public.widget_flow_runs (updated_at);
COMMENT ON TABLE public.widget_flow_runs IS
  'One visitor''s way through one revision of a guided flow. Personal data: exported and erased with the visitor. Server only.';
COMMENT ON COLUMN public.widget_flow_runs.earlier IS
  'The answers of the rounds before the flow was begun again, up to each form that was sent: the team still reads them.';
COMMENT ON COLUMN public.widget_flow_runs.settled_step IS
  'The move whose conversation, messages and hand-over are written. Behind `step`, a retry or the next read finishes them.';

DO $m462b$
DECLARE _table text;
BEGIN
  FOREACH _table IN ARRAY ARRAY['widget_flows', 'widget_flow_revisions', 'widget_flow_runs'] LOOP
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
END $m462b$;

-- 4. A revision stays what it was. Its author is cleared with their account
--    (413); its row goes only with its flow.
CREATE OR REPLACE FUNCTION public.tg_widget_flow_revision_is_final()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp
AS $fn_final$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Either may be the one going (which cascade comes first is not said).
    IF EXISTS (SELECT 1 FROM widget_flows f WHERE f.id = OLD.flow_id) AND EXISTS (SELECT 1 FROM workspaces w WHERE w.id = OLD.workspace_id) THEN
      -- As a foreign key would say it: the purge of a workspace (408) puts such a
      -- table back and comes to it again once the flow is gone.
      RAISE EXCEPTION 'widget_flow_revision_is_final' USING ERRCODE = 'foreign_key_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF (NEW.flow_id, NEW.revision, NEW.workspace_id, NEW.document, NEW.created_at)
     IS DISTINCT FROM (OLD.flow_id, OLD.revision, OLD.workspace_id, OLD.document, OLD.created_at)
     OR NEW.created_by IS NOT NULL AND NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'widget_flow_revision_is_final' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$fn_final$;
DROP TRIGGER IF EXISTS trg_widget_flow_revision_is_final ON public.widget_flow_revisions;
CREATE TRIGGER trg_widget_flow_revision_is_final BEFORE UPDATE OR DELETE ON public.widget_flow_revisions
  FOR EACH ROW EXECUTE FUNCTION public.tg_widget_flow_revision_is_final();

-- 5. A step that is gone from the draft and from what is live takes its
--    translations along; so does a deleted flow.
CREATE OR REPLACE FUNCTION public.tg_drop_widget_flow_translations()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp
AS $fn_drop$
DECLARE
  _flow text := OLD.id::text;
  _live jsonb;
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM workspace_content_translations t
     WHERE t.workspace_id = OLD.workspace_id AND t.kind = 'widget_flow' AND starts_with(t.item_id, _flow || '.');
    RETURN OLD;
  END IF;
  SELECT r.document INTO _live FROM widget_flow_revisions r WHERE r.flow_id = NEW.id AND r.revision = NEW.live_revision;
  DELETE FROM workspace_content_translations t
   WHERE t.workspace_id = OLD.workspace_id AND t.kind = 'widget_flow' AND starts_with(t.item_id, _flow || '.')
     AND NOT EXISTS (
       SELECT 1 FROM (VALUES (NEW.draft), (_live)) d(doc),
                     jsonb_array_elements(CASE WHEN jsonb_typeof(d.doc -> 'steps') = 'array' THEN d.doc -> 'steps' ELSE '[]'::jsonb END) s
        WHERE t.item_id = _flow || '.' || (s ->> 'id'));
  RETURN NEW;
END;
$fn_drop$;
DROP TRIGGER IF EXISTS trg_drop_widget_flow_translations ON public.widget_flows;
CREATE TRIGGER trg_drop_widget_flow_translations AFTER DELETE OR UPDATE OF draft, live_revision ON public.widget_flows
  FOR EACH ROW EXECUTE FUNCTION public.tg_drop_widget_flow_translations();

-- 6. The draft goes live. The server has checked the draft of
--    p_expected_version: another one is `conflict`, and nothing is written. A
--    draft that is the live revision already makes no new one.
CREATE OR REPLACE FUNCTION public.widget_flow_publish(p_workspace_id uuid, p_flow_id uuid, p_expected_version integer, p_actor uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $fn_publish$
DECLARE
  _flow widget_flows%ROWTYPE;
  _revision integer;
BEGIN
  SELECT * INTO _flow FROM widget_flows WHERE id = p_flow_id AND workspace_id = p_workspace_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('result', 'not_found'); END IF;
  IF _flow.draft_version <> p_expected_version THEN RETURN jsonb_build_object('result', 'conflict'); END IF;
  SELECT r.revision INTO _revision FROM widget_flow_revisions r
   WHERE r.flow_id = _flow.id AND r.revision = _flow.live_revision AND r.document = _flow.draft;
  IF _revision IS NULL THEN
    SELECT COALESCE(max(r.revision), 0) + 1 INTO _revision FROM widget_flow_revisions r WHERE r.flow_id = _flow.id;
    INSERT INTO widget_flow_revisions (flow_id, revision, workspace_id, document, created_by)
    VALUES (_flow.id, _revision, _flow.workspace_id, _flow.draft, p_actor);
  END IF;
  UPDATE widget_flows SET status = 'live', live_revision = _revision, updated_by = p_actor, updated_at = now() WHERE id = _flow.id;
  RETURN jsonb_build_object('result', 'published', 'revision', _revision);
END;
$fn_publish$;

-- 7. A run begins. The same start_id answers the run it made (`duplicate`); the
--    same flow, touched within p_idle_hours, is taken up again (`resumed`), unless
--    its conversation was closed: that way is over. Else the new one takes its
--    place. `gone`: not live, or a newer revision is.
CREATE OR REPLACE FUNCTION public.widget_flow_start(
  p_workspace_id uuid, p_visitor_id text, p_flow_id uuid, p_revision integer, p_start_id uuid, p_language text,
  p_node text, p_path jsonb, p_status text, p_outcome text, p_department_id uuid, p_idle_hours integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $fn_start$
DECLARE _run widget_flow_runs%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('widget_flow_run:' || p_workspace_id::text || ':' || p_visitor_id, 0));
  SELECT * INTO _run FROM widget_flow_runs WHERE workspace_id = p_workspace_id AND visitor_id = p_visitor_id AND start_id = p_start_id;
  IF FOUND THEN RETURN jsonb_build_object('result', 'duplicate', 'run', to_jsonb(_run)); END IF;
  PERFORM 1 FROM widget_flows WHERE id = p_flow_id AND workspace_id = p_workspace_id AND status = 'live' AND live_revision = p_revision FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('result', 'gone'); END IF;
  SELECT * INTO _run FROM widget_flow_runs WHERE workspace_id = p_workspace_id AND visitor_id = p_visitor_id AND status = 'active' FOR UPDATE;
  IF FOUND THEN
    IF _run.flow_id = p_flow_id AND _run.updated_at > now() - make_interval(hours => p_idle_hours)
       AND (_run.conversation_id IS NULL OR EXISTS (
         SELECT 1 FROM conversations c WHERE c.id = _run.conversation_id AND c.status::text IN ('open', 'pending', 'resolved'))) THEN
      RETURN jsonb_build_object('result', 'resumed', 'run', to_jsonb(_run));
    END IF;
    UPDATE widget_flow_runs SET status = 'ended', outcome = 'replaced', updated_at = now() WHERE id = _run.id;
  END IF;
  INSERT INTO widget_flow_runs (workspace_id, flow_id, revision, visitor_id, start_id, language, node, path, status, outcome, department_id)
  VALUES (p_workspace_id, p_flow_id, p_revision, p_visitor_id, p_start_id, p_language, p_node, p_path, p_status, p_outcome, p_department_id)
  RETURNING * INTO _run;
  -- A flow whose first step is the team's: its hand-over is still to be written.
  IF p_outcome = 'human' THEN
    UPDATE widget_flow_runs SET step = 1 WHERE id = _run.id RETURNING * INTO _run;
  END IF;
  RETURN jsonb_build_object('result', 'started', 'run', to_jsonb(_run));
END;
$fn_start$;

-- 8. One move. p_expected_step NULL: whatever step it stands on (a typed
--    message, a flow that was paused, the leave-a-message form that was sent).
--    A flow that finished may still be followed by a person (`human`, or
--    `offline`, which goes on until the message is left). p_earlier NULL: as it is.
CREATE OR REPLACE FUNCTION public.widget_flow_advance(
  p_workspace_id uuid, p_visitor_id text, p_run_id uuid, p_action_id uuid, p_expected_step integer, p_expected_node text,
  p_node text, p_path jsonb, p_status text, p_outcome text, p_department_id uuid, p_earlier jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $fn_advance$
DECLARE _run widget_flow_runs%ROWTYPE;
BEGIN
  SELECT * INTO _run FROM widget_flow_runs
   WHERE id = p_run_id AND workspace_id = p_workspace_id AND visitor_id = p_visitor_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('result', 'not_found'); END IF;
  IF p_action_id = ANY (_run.actions) THEN RETURN jsonb_build_object('result', 'duplicate', 'run', to_jsonb(_run)); END IF;
  IF _run.status <> 'active' AND NOT (_run.outcome = 'finished' AND COALESCE(p_outcome, '') IN ('human', 'offline')) THEN
    RETURN jsonb_build_object('result', 'ended', 'run', to_jsonb(_run));
  END IF;
  IF p_expected_step IS NOT NULL AND (_run.step <> p_expected_step OR _run.node IS DISTINCT FROM p_expected_node) THEN
    RETURN jsonb_build_object('result', 'stale', 'run', to_jsonb(_run));
  END IF;
  -- Going on after its end: one begun meanwhile (another tab) makes room.
  IF _run.status <> 'active' AND p_status = 'active' THEN
    UPDATE widget_flow_runs SET status = 'ended', outcome = 'replaced', updated_at = now()
     WHERE workspace_id = p_workspace_id AND visitor_id = p_visitor_id AND status = 'active';
  END IF;
  UPDATE widget_flow_runs SET
    step = _run.step + 1, node = COALESCE(p_node, _run.node), path = COALESCE(p_path, _run.path), status = p_status, outcome = p_outcome,
    earlier = COALESCE(p_earlier, _run.earlier), department_id = p_department_id, actions = (array_prepend(p_action_id, _run.actions))[1:50], updated_at = now()
  WHERE id = _run.id RETURNING * INTO _run;
  RETURN jsonb_build_object('result', 'advanced', 'run', to_jsonb(_run));
END;
$fn_advance$;

DO $m462b$
DECLARE _function text;
BEGIN
  FOREACH _function IN ARRAY ARRAY[
    'public.tg_widget_flow_revision_is_final()',
    'public.tg_drop_widget_flow_translations()',
    'public.widget_flow_publish(uuid, uuid, integer, uuid)',
    'public.widget_flow_start(uuid, text, uuid, integer, uuid, text, text, jsonb, text, text, uuid, integer)',
    'public.widget_flow_advance(uuid, text, uuid, uuid, integer, text, text, jsonb, text, text, uuid, jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', _function);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', _function); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON FUNCTION %s FROM authenticated', _function); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', _function); END IF;
  END LOOP;
END $m462b$;

-- 9. How long they are kept: said, and off.
INSERT INTO public.data_retention_policies
  (policy_key, table_name, timestamp_column, category, retention_mode, hot_retention_days, keep_last_n,
   workspace_overridable, enabled, batch_size, description)
VALUES
  ('widget_flow_runs', 'widget_flow_runs', 'updated_at', 'analytics', 'rolling', 180, NULL, false, false, 2000,
   'Visitors'' ways through the widget''s guided flows — 6 months after the last step')
ON CONFLICT (policy_key) DO NOTHING;

-- 10. Purge lists (331): the flows and what was published are settings, the runs are data.
DO $purge$
DECLARE _tables text[]; _p record;
BEGIN
  FOR _p IN SELECT * FROM (VALUES
      ('admin_reset_settings_tables', 'widget_flows'),
      ('admin_reset_settings_tables', 'widget_flow_revisions'),
      ('admin_reset_operational_tables', 'widget_flow_runs')) v(fn, tbl) LOOP
    CONTINUE WHEN to_regprocedure('public.' || _p.fn || '()') IS NULL;
    EXECUTE format('SELECT public.%I()', _p.fn) INTO _tables;
    IF NOT (_p.tbl = ANY (_tables)) THEN
      EXECUTE format('CREATE OR REPLACE FUNCTION public.%I() RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = public AS $list$ SELECT %L::text[] $list$',
        _p.fn, array_append(_tables, _p.tbl));
    END IF;
  END LOOP;
END $purge$;

RESET lock_timeout;
