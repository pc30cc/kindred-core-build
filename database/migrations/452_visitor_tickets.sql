-- 452 — Tickets a visitor opens in the chat widget (docs/visitor-widget/P5.md).
--
--   widget_settings.ticket_mode    how visitors are offered them: off, both
--                                  (beside the chat and the leave-a-message
--                                  form) or prefer (in that form's place);
--   widget_settings.ticket_form    what the form asks, and the owner's words;
--   visitor_tickets                one row beside one conversation of the
--                                  workspace's own Inbox: its subject, its
--                                  reference and the request it came from.
--
-- A ticket is an ordinary conversation: its status, contact, assignee,
-- messages and unread state are the conversation's, and none is repeated here.
-- It is never a ticket to the platform's support (242) and never one of a
-- WHMCS store.
--
-- `visitor_id` is the signed visitor who sent it, for a request sent twice and
-- for a message sent beside it. It is NOT who may read the ticket: that is
-- whoever owns the conversation. `reference` is for people to name it by, and
-- opens nothing either.
--
-- visitor_ticket_create() makes the ticket under the lock that
-- ensure_active_conversation() takes, so a ticket and a message sent together,
-- a double click, a second tab and a request sent again give one conversation
-- and one ticket. That function is 334's, verbatim, with a fourth match: the
-- live conversation of the visitor's own ticket, while it is theirs
-- (visitor_live_conversation(), the one rule both functions ask).
--
-- A guided flow may end with a ticket: 450b's outcomes get 'ticket'.
--
-- Off for everyone: a plan key stands above it (shared/visitorWidgetPlanKeys.ts),
-- no plan has it and none is named here. Before this file nothing of it is
-- offered; a save of the setting answers 409 (tickets_migration_required).
--
-- Server-only (service_role); in the operational purge list of 331, as the
-- conversations are. Needs 331, 334 and 450b.
--
-- Rollout: applied by hand on WebYar BEFORE the merge (CLAUDE.md, Migrations),
-- after a dry run inside BEGIN … ROLLBACK; by its migrator on RESPOK, on push.
-- Re-runnable, no transaction of its own, writes no data, touches no financial
-- table or archive schema. No twin under supabase/migrations (that pairing
-- ended at 249).
-- Way back: the older code reads none of it, and works with these functions.
-- Nothing has to be dropped.

SET lock_timeout = '5s';

-- 1. The workspace's setting.
ALTER TABLE public.widget_settings
  ADD COLUMN IF NOT EXISTS ticket_mode text NOT NULL DEFAULT 'off',
  ADD COLUMN IF NOT EXISTS ticket_form jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.widget_settings DROP CONSTRAINT IF EXISTS widget_settings_ticket_mode_known;
ALTER TABLE public.widget_settings ADD CONSTRAINT widget_settings_ticket_mode_known CHECK (ticket_mode IN ('off', 'both', 'prefer'));
ALTER TABLE public.widget_settings DROP CONSTRAINT IF EXISTS widget_settings_ticket_form_object;
ALTER TABLE public.widget_settings ADD CONSTRAINT widget_settings_ticket_form_object
  CHECK (jsonb_typeof(ticket_form) = 'object' AND octet_length(ticket_form::text) <= 8192);
COMMENT ON COLUMN public.widget_settings.ticket_mode IS
  'Tickets in the chat widget: off, both (beside the chat and the leave-a-message form) or prefer (in that form''s place). Migration 452.';
COMMENT ON COLUMN public.widget_settings.ticket_form IS
  'What the ticket form asks and the owner''s own words (shared/visitorTickets.ts); {} is the default form. Migration 452.';

-- 2. The tickets.
CREATE TABLE IF NOT EXISTS public.visitor_tickets (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  conversation_id  uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  visitor_id       text NOT NULL CHECK (char_length(visitor_id) BETWEEN 1 AND 255),
  reference        text NOT NULL CHECK (reference ~ '^[2-9A-Z]{4}-[2-9A-Z]{4}-[2-9A-Z]{4}$'),
  subject          text NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 200),
  department_id    uuid REFERENCES public.workspace_departments(id) ON DELETE SET NULL,
  source           text NOT NULL CHECK (source IN ('chat', 'home', 'list', 'offline', 'flow')),
  client_ticket_id uuid NOT NULL,
  request_hash     text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  follow_up_of     uuid REFERENCES public.visitor_tickets(id) ON DELETE SET NULL,
  delivered_at     timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT visitor_tickets_conversation UNIQUE (conversation_id),
  CONSTRAINT visitor_tickets_reference UNIQUE (workspace_id, reference),
  CONSTRAINT visitor_tickets_once UNIQUE (workspace_id, visitor_id, client_ticket_id)
);
CREATE INDEX IF NOT EXISTS idx_visitor_tickets_workspace ON public.visitor_tickets (workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_visitor_tickets_follow_up ON public.visitor_tickets (follow_up_of) WHERE follow_up_of IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_visitor_tickets_department ON public.visitor_tickets (department_id) WHERE department_id IS NOT NULL;
COMMENT ON TABLE public.visitor_tickets IS
  'The subject and the reference of a conversation a widget visitor opened as a ticket (shared/visitorTickets.ts). Its status, contact and messages are the conversation''s. Server only.';
COMMENT ON COLUMN public.visitor_tickets.visitor_id IS
  'Who sent it, for a request sent twice. Never who may read it: that follows from the conversation.';
COMMENT ON COLUMN public.visitor_tickets.delivered_at IS
  'When the team was told of it. NULL: a request sent again tells them.';

DO $m452$
BEGIN
  ALTER TABLE public.visitor_tickets ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON public.visitor_tickets FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON public.visitor_tickets FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON public.visitor_tickets FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT ALL ON public.visitor_tickets TO service_role;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'visitor_tickets' AND policyname = 'service_role_only') THEN
      CREATE POLICY service_role_only ON public.visitor_tickets FOR ALL TO service_role USING (true) WITH CHECK (true);
    END IF;
  END IF;
END $m452$;

-- 3. Whose a conversation is, inside the lock.
--
-- The visitor's live widget conversation that was touched last (p_ticket: of
-- those that are a ticket), or null. Theirs is what GET /conversations lists
-- (server/services/widget/visitorConversations.ts): of their sessions, of a
-- contact of theirs, or named after them. Never who sent the ticket.
CREATE OR REPLACE FUNCTION public.visitor_live_conversation(p_workspace_id uuid, p_visitor_id text, p_ticket boolean)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $fn_live$
DECLARE
  v_conv     uuid;
  v_sessions uuid[];
  v_contacts uuid[];
BEGIN
  SELECT array_agg(s.id), array_agg(DISTINCT s.contact_id) FILTER (WHERE s.contact_id IS NOT NULL)
    INTO v_sessions, v_contacts
    FROM (SELECT id, contact_id FROM visitor_sessions WHERE workspace_id = p_workspace_id AND visitor_id = p_visitor_id LIMIT 50) s;
  v_contacts := COALESCE(v_contacts, '{}') || ARRAY(
    SELECT id FROM contacts WHERE workspace_id = p_workspace_id AND metadata @> jsonb_build_object('visitor_id', p_visitor_id) LIMIT 5);

  SELECT c.id INTO v_conv FROM conversations c
   WHERE c.workspace_id = p_workspace_id
     AND c.status IN ('open', 'pending', 'resolved')
     AND lower(btrim(COALESCE(c.metadata->>'channel', ''))) IN ('', 'widget')
     AND (c.visitor_session_id = ANY (COALESCE(v_sessions, '{}')) OR c.contact_id = ANY (v_contacts)
          OR c.metadata @> jsonb_build_object('visitor_id', p_visitor_id))
     AND (NOT p_ticket OR EXISTS (SELECT 1 FROM visitor_tickets t WHERE t.conversation_id = c.id))
   ORDER BY c.updated_at DESC NULLS LAST
   LIMIT 1
   FOR UPDATE;
  RETURN v_conv;
END;
$fn_live$;

-- 4. One request, one ticket, one live conversation.
--
-- result:
--   created       made now; `conversation_created` false: the visitor's live
--                 conversation became the ticket, and counts as before
--   replayed      this request was answered before: the same ticket
--   key_reused    the same client_ticket_id with other content
--   ticket_open   a ticket of theirs is not closed yet, whatever else is live
--   needs_quota   it takes a new conversation, and p_may_create is false
CREATE OR REPLACE FUNCTION public.visitor_ticket_create(
  p_workspace_id uuid, p_visitor_id text, p_client_ticket_id uuid, p_request_hash text, p_reference text,
  p_subject text, p_department_id uuid, p_source text, p_follow_up_of uuid,
  p_contact_id uuid, p_visitor_session_id uuid, p_body text, p_message_metadata jsonb,
  p_conversation_metadata jsonb, p_tags text[], p_may_create boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $fn_ticket$
DECLARE
  v_ticket  visitor_tickets%ROWTYPE;
  v_conv    uuid;
  v_new     boolean := false;
  v_message uuid;
BEGIN
  IF p_workspace_id IS NULL OR COALESCE(p_visitor_id, '') = '' OR p_client_ticket_id IS NULL THEN
    RAISE EXCEPTION 'workspace, visitor and client ticket id required';
  END IF;

  -- The lock of the visitor's messages (ensure_active_conversation).
  PERFORM pg_advisory_xact_lock(hashtextextended(p_workspace_id::text || '|' || 'visitor:' || p_visitor_id, 0));

  SELECT * INTO v_ticket FROM visitor_tickets t
   WHERE t.workspace_id = p_workspace_id AND t.visitor_id = p_visitor_id AND t.client_ticket_id = p_client_ticket_id;
  IF FOUND THEN
    IF v_ticket.request_hash <> p_request_hash THEN RETURN jsonb_build_object('result', 'key_reused'); END IF;
    SELECT m.id INTO v_message FROM conversation_messages m
     WHERE m.conversation_id = v_ticket.conversation_id AND m.metadata->>'client_message_id' = 'ticket:' || v_ticket.id::text;
    RETURN jsonb_build_object('result', 'replayed', 'ticket', to_jsonb(v_ticket), 'conversation_created', false, 'message_id', v_message);
  END IF;

  v_conv := visitor_live_conversation(p_workspace_id, p_visitor_id, true);
  IF v_conv IS NOT NULL THEN
    SELECT * INTO v_ticket FROM visitor_tickets t WHERE t.conversation_id = v_conv;
    RETURN jsonb_build_object('result', 'ticket_open', 'ticket', to_jsonb(v_ticket));
  END IF;

  -- Their live conversation becomes the ticket, else a new one is.
  v_conv := visitor_live_conversation(p_workspace_id, p_visitor_id, false);
  IF v_conv IS NULL THEN
    IF NOT COALESCE(p_may_create, false) THEN RETURN jsonb_build_object('result', 'needs_quota'); END IF;
    INSERT INTO conversations (workspace_id, contact_id, visitor_session_id, status, priority, subject, tags, metadata, updated_at)
    VALUES (p_workspace_id, p_contact_id, p_visitor_session_id, 'open', 'normal', p_subject, COALESCE(p_tags, '{}'),
            COALESCE(p_conversation_metadata, '{}'::jsonb) || jsonb_build_object('visitor_id', p_visitor_id), now())
    RETURNING id INTO v_conv;
    v_new := true;
  END IF;

  INSERT INTO visitor_tickets (workspace_id, conversation_id, visitor_id, reference, subject, department_id, source, client_ticket_id, request_hash, follow_up_of)
  VALUES (p_workspace_id, v_conv, p_visitor_id, p_reference, p_subject, p_department_id, p_source, p_client_ticket_id, p_request_hash,
          (SELECT f.id FROM visitor_tickets f WHERE f.id = p_follow_up_of AND f.workspace_id = p_workspace_id))
  RETURNING * INTO v_ticket;

  INSERT INTO conversation_messages (conversation_id, sender_type, body, metadata)
  VALUES (v_conv, 'contact', p_body,
          COALESCE(p_message_metadata, '{}'::jsonb) || jsonb_build_object('visitor_id', p_visitor_id, 'client_message_id', 'ticket:' || v_ticket.id::text))
  RETURNING id INTO v_message;

  RETURN jsonb_build_object('result', 'created', 'ticket', to_jsonb(v_ticket), 'conversation_created', v_new, 'message_id', v_message);
END;
$fn_ticket$;

DO $m452$
DECLARE _function text;
BEGIN
  FOREACH _function IN ARRAY ARRAY[
    'public.visitor_live_conversation(uuid, text, boolean)',
    'public.visitor_ticket_create(uuid, text, uuid, text, text, text, uuid, text, uuid, uuid, uuid, text, jsonb, jsonb, text[], boolean)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', _function);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', _function); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON FUNCTION %s FROM authenticated', _function); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', _function); END IF;
  END LOOP;
END $m452$;

-- 5. 334's function with a fourth match.
CREATE OR REPLACE FUNCTION public.ensure_active_conversation(p_workspace_id uuid, p_lock_key text, p_match_thread_key text DEFAULT NULL::text, p_match_session_id text DEFAULT NULL::text, p_match_contact_id uuid DEFAULT NULL::uuid, p_contact_id uuid DEFAULT NULL::uuid, p_visitor_session_id text DEFAULT NULL::text, p_subject text DEFAULT NULL::text, p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS TABLE(id uuid, created boolean, matched_by text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_id uuid;
  v_now timestamptz := now();
  v_session_uuid uuid;
  v_match_session_uuid uuid;
BEGIN
  IF p_workspace_id IS NULL THEN
    RAISE EXCEPTION 'workspace_id required';
  END IF;

  -- Tolerant text -> uuid coercion: a malformed value means "no session"
  -- rather than a hard failure of the whole inbound pipeline.
  BEGIN
    v_session_uuid := NULLIF(btrim(COALESCE(p_visitor_session_id, '')), '')::uuid;
  EXCEPTION WHEN others THEN
    v_session_uuid := NULL;
  END;

  BEGIN
    v_match_session_uuid := NULLIF(btrim(COALESCE(p_match_session_id, '')), '')::uuid;
  EXCEPTION WHEN others THEN
    v_match_session_uuid := NULL;
  END;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(p_workspace_id::text || '|' || COALESCE(p_lock_key, gen_random_uuid()::text), 0)
  );

  -- 1) Channel thread key (Telegram / Bale / WhatsApp / Instagram)
  IF p_match_thread_key IS NOT NULL THEN
    SELECT c.id INTO v_id
    FROM public.conversations c
    WHERE c.workspace_id = p_workspace_id
      AND c.metadata @> jsonb_build_object('channel_thread_key', p_match_thread_key)
      AND c.status IN ('open', 'pending', 'resolved')
    ORDER BY c.updated_at DESC NULLS LAST
    LIMIT 1;
    IF v_id IS NOT NULL THEN
      RETURN QUERY SELECT v_id, false, 'thread_key'::text;
      RETURN;
    END IF;
  END IF;

  -- 2) Widget visitor session
  IF v_match_session_uuid IS NOT NULL THEN
    SELECT c.id INTO v_id
    FROM public.conversations c
    WHERE c.workspace_id = p_workspace_id
      AND c.visitor_session_id = v_match_session_uuid
      AND c.status IN ('open', 'pending', 'resolved')
    ORDER BY c.updated_at DESC NULLS LAST
    LIMIT 1;
    IF v_id IS NOT NULL THEN
      RETURN QUERY SELECT v_id, false, 'session'::text;
      RETURN;
    END IF;
  END IF;

  -- 3) Widget contact identity: the contact's widget conversations only (334)
  IF p_match_contact_id IS NOT NULL THEN
    SELECT c.id INTO v_id
    FROM public.conversations c
    WHERE c.workspace_id = p_workspace_id
      AND c.contact_id = p_match_contact_id
      AND lower(btrim(coalesce(c.metadata->>'channel', ''))) IN ('', 'widget')
      AND c.status IN ('open', 'pending', 'resolved')
    ORDER BY c.updated_at DESC NULLS LAST
    LIMIT 1;
    IF v_id IS NOT NULL THEN
      RETURN QUERY SELECT v_id, false, 'contact'::text;
      RETURN;
    END IF;
  END IF;

  -- 4) A widget visitor's ticket (452): opened while this message was on its
  -- way, under the same lock. Without it the two would be two live
  -- conversations of one visitor. Only while it is still theirs, and nobody
  -- who sent no ticket is matched here. An operator who reaches out past a
  -- chat the plan locked (routes/conversations.ts, `outreach_after:`) asks
  -- for a new one, a ticket or not.
  IF p_lock_key LIKE 'visitor:%' AND COALESCE(p_match_thread_key, '') NOT LIKE 'outreach\_after:%'
     AND EXISTS (SELECT 1 FROM public.visitor_tickets t WHERE t.workspace_id = p_workspace_id AND t.visitor_id = substr(p_lock_key, 9)) THEN
    v_id := public.visitor_live_conversation(p_workspace_id, substr(p_lock_key, 9), true);
    IF v_id IS NOT NULL THEN
      RETURN QUERY SELECT v_id, false, 'ticket'::text;
      RETURN;
    END IF;
  END IF;

  INSERT INTO public.conversations (
    workspace_id, contact_id, status, priority, subject,
    visitor_session_id, metadata, updated_at
  )
  VALUES (
    p_workspace_id, p_contact_id, 'open', 'normal', p_subject,
    v_session_uuid, COALESCE(p_metadata, '{}'::jsonb), v_now
  )
  RETURNING conversations.id INTO v_id;

  RETURN QUERY SELECT v_id, true, 'created'::text;
END;
$function$;

REVOKE ALL ON FUNCTION public.ensure_active_conversation(uuid, text, text, text, uuid, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_active_conversation(uuid, text, text, text, uuid, uuid, text, text, jsonb) TO service_role;

-- 6. A guided flow that ended with a ticket (450b). The CHECK is 450b's own,
-- found by its column: it was given no name there.
DO $m452$
DECLARE _check record;
BEGIN
  IF to_regclass('public.widget_flow_runs') IS NULL THEN RETURN; END IF;
  FOR _check IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'public.widget_flow_runs'::regclass AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%''replaced''%' AND pg_get_constraintdef(oid) NOT LIKE '%''ticket''%' LOOP
    EXECUTE format('ALTER TABLE public.widget_flow_runs DROP CONSTRAINT %I', _check.conname);
    ALTER TABLE public.widget_flow_runs ADD CONSTRAINT widget_flow_runs_outcome_check
      CHECK (outcome IN ('finished', 'human', 'offline', 'ai', 'message', 'replaced', 'ticket'));
  END LOOP;
END $m452$;

-- 7. Super Admin → Database (331): data, as the conversations are.
DO $purge$
DECLARE _tables text[];
BEGIN
  IF to_regprocedure('public.admin_reset_operational_tables()') IS NULL THEN RETURN; END IF;
  SELECT public.admin_reset_operational_tables() INTO _tables;
  IF NOT ('visitor_tickets' = ANY (_tables)) THEN
    EXECUTE format('CREATE OR REPLACE FUNCTION public.admin_reset_operational_tables() RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = public AS $list$ SELECT %L::text[] $list$',
      array_append(_tables, 'visitor_tickets'));
  END IF;
END $purge$;

RESET lock_timeout;
