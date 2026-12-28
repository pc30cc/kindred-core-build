-- 465 — What a visitor can do with their chat (docs/visitor-widget/P6.md).
--
--   widget_settings.chat_menu_enabled          the menu of the chat's bar where
--     a template had none, and the language in every template's menu;
--   widget_settings.chat_window_enabled        the chat in a window of its own;
--   widget_settings.end_chat_enabled           "End chat";
--   widget_settings.chat_export_enabled        print or save the chat;
--   widget_settings.transcript_email_enabled   the transcript by e-mail;
--   widget_settings.rating_reminder_enabled    one e-mail for a chat the AI
--     solved that nobody rated;
--   widget_settings.rating_style               stars, faces or numbers for the
--     rating; 'auto' is the template's own look;
--   conversation_close_by_visitor()            the visitor ends their own
--     widget conversation: status, markers, the timeline event and the closed
--     line in one transaction, once;
--   visitor_transcript_claim()                 one transcript mail may go out
--     now: the limits, counted and taken under a lock, across processes;
--   visitor_rating_reminders                   per closed line: when it is
--     looked at, and what came of it. No address and no text;
--   visitor_rating_reminder_schedule(), _take()  note one, take the due ones;
--   email_templates                            `visitor_rating_reminder` in fa,
--     en and tr for both editions, each only where there is no such row yet
--     (its words: shared/ratingMailWords.ts).
--
-- All six switches are off and the look is the template's. A plan key stands
-- above each of them (shared/visitorWidgetPlanKeys.ts); no plan has one, and
-- none is named here. The two mails also need the platform's own switch
-- (shared/visitorEmail.ts), which is off: nothing is scheduled, claimed or
-- sent while it is.
--
-- A visitor's end is a third reason beside 284's: closed_reason and closed_by
-- 'visitor', never 'inactivity' or 'operator'. The inactivity close is as it
-- was: its check answers 'not_live' for a conversation that was ended, and its
-- grace (conversation_reopen_after_idle_close) reads its own reason alone, so
-- it never brings one back.
--
-- Server-only (service_role); the new table is in the operational purge list
-- of 331. Before this file nothing of it is offered; a save answers 409
-- (chat_controls_migration_required).
--
-- Needs 276, 284 to 287, 310 and 331.
--
-- Rollout: applied by hand on WebYar BEFORE the merge (CLAUDE.md, Migrations),
-- after a dry run inside BEGIN … ROLLBACK; by its migrator on RESPOK, on push.
-- Re-runnable, no transaction of its own, changes no row and touches no
-- financial table or archive schema. No twin under supabase/migrations (that
-- pairing ended at 249).
-- Way back: the older code reads none of it, and a conversation a visitor
-- ended reads there as one an operator closed. Nothing has to be dropped.

SET lock_timeout = '5s';

DO $guard$
BEGIN
  IF to_regprocedure('public.conversation_message_turn(text, text, jsonb)') IS NULL
     OR to_regclass('public.conversation_transcript_emails') IS NULL THEN
    RAISE EXCEPTION '465 needs 276 and 284 (conversation_transcript_emails or conversation_message_turn is missing)';
  END IF;
END $guard$;

-- 1. The switches, and the look of a rating.
ALTER TABLE public.widget_settings
  ADD COLUMN IF NOT EXISTS chat_menu_enabled        boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS chat_window_enabled      boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS end_chat_enabled         boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS chat_export_enabled      boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS transcript_email_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS rating_reminder_enabled  boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS rating_style             text    NOT NULL DEFAULT 'auto';
COMMENT ON COLUMN public.widget_settings.chat_menu_enabled IS
  'The chat''s bar has a menu (sound, past chats) where the template had none, and the language in every template''s. Migration 465.';
COMMENT ON COLUMN public.widget_settings.chat_window_enabled IS
  'The visitor may open the chat in a window of its own; their tabs keep in step. Migration 465.';
COMMENT ON COLUMN public.widget_settings.end_chat_enabled IS
  'The visitor may end their own conversation. Migration 465.';
COMMENT ON COLUMN public.widget_settings.chat_export_enabled IS
  'The visitor may print their own conversation, or save it with the browser. Migration 465.';
COMMENT ON COLUMN public.widget_settings.transcript_email_enabled IS
  'The visitor may have the transcript mailed to their own confirmed address; nothing while the platform sends visitors no mail (shared/visitorEmail.ts). Migration 465.';
COMMENT ON COLUMN public.widget_settings.rating_reminder_enabled IS
  'One e-mail, a day later, for a chat the AI solved that was not rated; nothing while the platform sends visitors no mail (shared/visitorEmail.ts). Migration 465.';
COMMENT ON COLUMN public.widget_settings.rating_style IS
  'How the widget asks for a rating: auto (the template''s own look), stars, faces or numbers. What is stored stays 1 to 5. Migration 465.';
DO $m465$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'widget_settings_rating_style_check' AND conrelid = 'public.widget_settings'::regclass) THEN
    ALTER TABLE public.widget_settings
      ADD CONSTRAINT widget_settings_rating_style_check CHECK (rating_style IN ('auto', 'stars', 'faces', 'numbers'));
  END IF;
END $m465$;

-- 2. The visitor ends the chat. outcome:
--   'closed'       it was open, pending or resolved and is ended now;
--   'already'      it had ended before, by whoever: nothing is written, and
--                  line_id is the line of that end (NULL while it is on its
--                  way: an operator's is written right after their close);
--   'call_active'  a call is ringing or live in it: nothing is written. A call
--                  that never connected blocks for ten minutes at most (its
--                  own sweep takes longer), a live one as long as 287's check
--                  believes it;
--   'not_found', 'not_widget' (another channel, platform support).
-- The row lock makes the second of two tabs wait and read 'already'. A message
-- whose insert waited for that lock lands in the ended conversation, as after
-- an operator's close; the next one starts a new conversation.
-- p_thread_end: what the end of a thread clears (conversationLifecycle.ts
-- threadEndPatch). A conversation only the AI held keeps that hold, as after
-- the inactivity close (it stays out of the working lists): the two thread-end
-- stamps are written for every one. A call invitation still open is withdrawn
-- by the caller, as after an operator's close. updated_at moves: a person did
-- this.
CREATE OR REPLACE FUNCTION public.conversation_close_by_visitor(
  p_workspace_id uuid,
  p_conversation_id uuid,
  p_thread_end jsonb DEFAULT NULL,
  p_line_body text DEFAULT NULL,
  p_line_metadata jsonb DEFAULT NULL
)
RETURNS TABLE (
  outcome text,
  from_status text,
  closed_at timestamptz,
  line_id uuid,
  line_created_at timestamptz,
  event_id uuid,
  event_type text,
  event_created_at timestamptz,
  closed_outcome text
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $fn_end$
DECLARE
  v_status text;
  v_meta jsonb;
  v_now timestamptz;
  v_iso text;
  v_since timestamptz := '-infinity';
  v_outcome text;
  v_line uuid;
  v_line_at timestamptz;
  v_event uuid;
  v_event_type text;
  v_event_at timestamptz;
BEGIN
  SELECT cv.status::text, coalesce(cv.metadata, '{}'::jsonb)
    INTO v_status, v_meta
    FROM public.conversations cv
   WHERE cv.id = p_conversation_id AND cv.workspace_id = p_workspace_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::timestamptz, NULL::uuid, NULL::timestamptz,
      NULL::uuid, NULL::text, NULL::timestamptz, NULL::text;
    RETURN;
  END IF;
  -- The moment of the end is taken with the lock in hand, not at the start of
  -- the transaction: a message that was sent while this one waited for the row
  -- stands before the closed line.
  v_now := clock_timestamp();
  v_iso := to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  IF lower(btrim(coalesce(v_meta->>'channel', ''))) NOT IN ('', 'widget')
     OR EXISTS (SELECT 1 FROM public.platform_support_threads p WHERE p.conversation_id = p_conversation_id) THEN
    RETURN QUERY SELECT 'not_widget'::text, v_status, NULL::timestamptz, NULL::uuid, NULL::timestamptz,
      NULL::uuid, NULL::text, NULL::timestamptz, NULL::text;
    RETURN;
  END IF;

  IF v_status = 'closed' THEN
    -- Its own line: the one the markers name, else the first written since
    -- that end (an operator's; five seconds for two clocks), never the line of
    -- an end the conversation was brought back from.
    IF v_meta->>'closed_at' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}' THEN
      v_since := (v_meta->>'closed_at')::timestamptz - interval '5 seconds';
    END IF;
    SELECT m.id, m.created_at INTO v_line, v_line_at
      FROM public.conversation_messages m
     WHERE m.conversation_id = p_conversation_id AND m.sender_type = 'system'
       AND m.metadata->>'kind' = 'conversation_closed'
       AND (m.id::text = v_meta->>'closed_line_id'
            OR (v_meta->>'closed_line_id' IS NULL AND m.created_at >= v_since))
     ORDER BY m.created_at DESC, m.id DESC
     LIMIT 1;
    RETURN QUERY SELECT 'already'::text, v_status, NULL::timestamptz, v_line, v_line_at,
      NULL::uuid, NULL::text, NULL::timestamptz, v_meta->>'closed_outcome';
    RETURN;
  END IF;

  IF EXISTS (
       SELECT 1 FROM public.call_sessions cs
        WHERE cs.context_type = 'conversation' AND cs.context_id = p_conversation_id
          AND ((cs.state = 'active' AND cs.created_at > v_now - interval '12 hours')
               OR (cs.state IN ('pending', 'ringing', 'connecting') AND cs.created_at > v_now - interval '10 minutes'))
     )
     OR EXISTS (
       SELECT 1 FROM public.call_queue_entries q
        WHERE q.conversation_id = p_conversation_id AND q.state IN ('queued', 'offered', 'accepted') AND q.expires_at > v_now
     ) THEN
    RETURN QUERY SELECT 'call_active'::text, v_status, NULL::timestamptz, NULL::uuid, NULL::timestamptz,
      NULL::uuid, NULL::text, NULL::timestamptz, NULL::text;
    RETURN;
  END IF;

  -- What it was when it ended, in 287's words (conversation_idle_check).
  v_outcome := CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM public.conversation_messages m
       WHERE m.conversation_id = p_conversation_id AND m.sender_type = 'contact'
         AND public.conversation_message_turn(m.sender_type::text, m.body, m.metadata) = 'visitor'
    ) THEN 'no_visitor_message'
    WHEN EXISTS (
      SELECT 1 FROM public.conversation_messages m
       WHERE m.conversation_id = p_conversation_id AND m.sender_type = 'agent'
         AND public.conversation_message_turn(m.sender_type::text, m.body, m.metadata) = 'team'
    ) OR EXISTS (
      SELECT 1 FROM public.call_sessions cs
       WHERE cs.context_type = 'conversation' AND cs.context_id = p_conversation_id AND cs.connected_at IS NOT NULL
    ) THEN 'human'
    WHEN EXISTS (
      SELECT 1 FROM public.conversation_messages m
       WHERE m.conversation_id = p_conversation_id AND m.sender_type = 'ai'
         AND NOT starts_with(coalesce(m.metadata->>'source', ''), 'ai_agent_intro')
         AND public.conversation_message_turn(m.sender_type::text, m.body, m.metadata) = 'team'
    ) THEN CASE WHEN v_meta->'ai_memory'->>'issueStatus' = 'resolved' THEN 'ai_resolved' ELSE 'ai_unresolved' END
    ELSE 'unanswered'
  END;

  -- The closed line, forced to read as the visitor's end: no closer and no
  -- name; operator_* (who the rating is about) and rated_line_id come from the
  -- caller (conversationClosedNotice.ts).
  IF p_line_body IS NOT NULL THEN
    INSERT INTO public.conversation_messages (conversation_id, sender_type, body, created_at, metadata)
    VALUES (
      p_conversation_id, 'system', p_line_body, v_now,
      (CASE WHEN jsonb_typeof(p_line_metadata) = 'object' THEN p_line_metadata ELSE '{}'::jsonb END - 'internal')
        || jsonb_build_object('kind', 'conversation_closed', 'by', 'visitor', 'closed_reason', 'visitor',
                              'status', 'closed', 'agent_id', NULL, 'agent_name', NULL)
    )
    RETURNING id, created_at INTO v_line, v_line_at;
  END IF;

  UPDATE public.conversations cv
     SET status = 'closed',
         updated_at = v_now,
         metadata = coalesce(cv.metadata, '{}'::jsonb)
           || CASE WHEN jsonb_typeof(p_thread_end) IS DISTINCT FROM 'object' OR v_meta->>'ai_state' = 'ai_managed'
                   THEN '{}'::jsonb ELSE p_thread_end END
           || jsonb_build_object(
                'closed_reason', 'visitor',
                'closed_by', 'visitor',
                'closed_at', v_iso,
                'closed_from', v_status,
                'closed_source', NULL,
                'closed_idle_hours', NULL,
                'closed_last_exchange_at', NULL,
                'closed_outcome', v_outcome,
                'closed_line_id', v_line,
                'closed_prev_stamps', jsonb_build_object(
                  'routing_thread_ended_at', v_meta->'routing_thread_ended_at',
                  'ai_thread_reset_at', v_meta->'ai_thread_reset_at'),
                'routing_thread_ended_at', v_iso,
                'ai_thread_reset_at', v_iso)
   WHERE cv.id = p_conversation_id;

  -- The timeline, as every close files it: from open or pending a 'resolved'
  -- event with to 'closed' ("Closed"), from resolved a 'status_changed' one.
  v_event_type := CASE WHEN v_status = 'resolved' THEN 'status_changed' ELSE 'resolved' END;
  INSERT INTO public.conversation_events (workspace_id, conversation_id, event_type, actor_type, actor_id, payload, created_at)
  VALUES (
    p_workspace_id, p_conversation_id, v_event_type, 'visitor', NULL,
    jsonb_build_object('from', v_status, 'to', 'closed', 'reason', 'visitor', 'source', 'widget'), v_now
  )
  RETURNING id, created_at INTO v_event, v_event_at;

  RETURN QUERY SELECT 'closed'::text, v_status, v_now, v_line, v_line_at, v_event, v_event_type, v_event_at, v_outcome;
END;
$fn_end$;
COMMENT ON FUNCTION public.conversation_close_by_visitor(uuid, uuid, jsonb, text, jsonb) IS
  'The visitor ends their own widget conversation: row-locked, once, with closed_reason ''visitor'', the timeline event and the closed line in one transaction; refused while a call is live. Server-only. Migration 465.';

-- 3. The transcript mail: a row is taken BEFORE the mail goes out ('sending'),
-- so two processes never send one more than the limits allow. One that was
-- never settled (a crash) counts as sent. The numbers are the caller's
-- (server/services/visitorTranscript.ts).
DO $m465$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'conversation_transcript_emails_status_check'
       AND conrelid = 'public.conversation_transcript_emails'::regclass
       AND position('sending' in pg_get_constraintdef(oid)) > 0
  ) THEN
    ALTER TABLE public.conversation_transcript_emails DROP CONSTRAINT IF EXISTS conversation_transcript_emails_status_check;
    ALTER TABLE public.conversation_transcript_emails
      ADD CONSTRAINT conversation_transcript_emails_status_check CHECK (status IN ('sent', 'failed', 'sending'));
  END IF;
END $m465$;

CREATE OR REPLACE FUNCTION public.visitor_transcript_claim(
  p_workspace_id uuid,
  p_conversation_id uuid,
  p_per_conversation integer,
  p_cooldown_seconds integer,
  p_per_workspace_day integer
)
RETURNS TABLE (outcome text, claim_id uuid, retry_after integer)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $fn_claim$
DECLARE
  v_count integer;
  v_last timestamptz;
  v_wait integer;
  v_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('visitor_transcript:' || p_workspace_id::text, 0));
  IF NOT EXISTS (SELECT 1 FROM public.conversations cv WHERE cv.id = p_conversation_id AND cv.workspace_id = p_workspace_id) THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::integer;
    RETURN;
  END IF;
  SELECT count(*)::integer, max(e.created_at) INTO v_count, v_last
    FROM public.conversation_transcript_emails e
   WHERE e.conversation_id = p_conversation_id AND e.status IN ('sent', 'sending');
  IF v_count >= greatest(coalesce(p_per_conversation, 3), 1) THEN
    RETURN QUERY SELECT 'limit_reached'::text, NULL::uuid, NULL::integer;
    RETURN;
  END IF;
  v_wait := ceil(extract(epoch FROM v_last + make_interval(secs => greatest(coalesce(p_cooldown_seconds, 600), 0)) - clock_timestamp()))::integer;
  IF v_wait > 0 THEN
    RETURN QUERY SELECT 'rate_limited'::text, NULL::uuid, v_wait;
    RETURN;
  END IF;
  SELECT count(*)::integer INTO v_count
    FROM public.conversation_transcript_emails e
   WHERE e.workspace_id = p_workspace_id AND e.created_at > now() - interval '24 hours';
  IF v_count >= greatest(coalesce(p_per_workspace_day, 100), 1) THEN
    RETURN QUERY SELECT 'workspace_limit'::text, NULL::uuid, NULL::integer;
    RETURN;
  END IF;
  INSERT INTO public.conversation_transcript_emails (workspace_id, conversation_id, status)
  VALUES (p_workspace_id, p_conversation_id, 'sending')
  RETURNING id INTO v_id;
  RETURN QUERY SELECT 'claimed'::text, v_id, NULL::integer;
END;
$fn_claim$;
COMMENT ON FUNCTION public.visitor_transcript_claim(uuid, uuid, integer, integer, integer) IS
  'Takes the right to mail one transcript (a ''sending'' row of conversation_transcript_emails), or says which limit refuses it. Server-only. Migration 465.';

-- 4. The one reminder of a rating.
CREATE TABLE IF NOT EXISTS public.visitor_rating_reminders (
  closed_message_id uuid        NOT NULL,
  workspace_id      uuid        NOT NULL,
  conversation_id   uuid        NOT NULL,
  due_at            timestamptz NOT NULL,
  claimed_until     timestamptz,
  outcome           text,
  settled_at        timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT visitor_rating_reminders_pkey PRIMARY KEY (closed_message_id),
  CONSTRAINT visitor_rating_reminders_workspace_fkey FOREIGN KEY (workspace_id)
    REFERENCES public.workspaces (id) ON DELETE CASCADE,
  CONSTRAINT visitor_rating_reminders_conversation_fkey FOREIGN KEY (conversation_id)
    REFERENCES public.conversations (id) ON DELETE CASCADE,
  CONSTRAINT visitor_rating_reminders_outcome_check CHECK (outcome IS NULL OR outcome ~ '^[a-z_]{2,40}$')
);
CREATE INDEX IF NOT EXISTS visitor_rating_reminders_due_idx
  ON public.visitor_rating_reminders (due_at) WHERE outcome IS NULL;
CREATE INDEX IF NOT EXISTS visitor_rating_reminders_conversation_idx
  ON public.visitor_rating_reminders (conversation_id);
CREATE INDEX IF NOT EXISTS visitor_rating_reminders_workspace_idx
  ON public.visitor_rating_reminders (workspace_id);
COMMENT ON TABLE public.visitor_rating_reminders IS
  'Per closed line of a chat the AI solved: when its one rating reminder is looked at (due_at) and what came of it (outcome; NULL: it waits). Written only while the platform sends visitors mail. No address, no text. Server-only. Migration 465.';

CREATE OR REPLACE FUNCTION public.visitor_rating_reminder_schedule(
  p_workspace_id uuid,
  p_conversation_id uuid,
  p_closed_message_id uuid,
  p_after_seconds integer
) RETURNS boolean
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $fn$
  WITH noted AS (
    INSERT INTO public.visitor_rating_reminders (closed_message_id, workspace_id, conversation_id, due_at)
    SELECT m.id, cv.workspace_id, cv.id, m.created_at + make_interval(secs => greatest(coalesce(p_after_seconds, 86400), 60))
      FROM public.conversations cv
      JOIN public.conversation_messages m ON m.conversation_id = cv.id
     WHERE cv.id = p_conversation_id AND cv.workspace_id = p_workspace_id
       AND cv.status = 'closed' AND cv.metadata->>'closed_outcome' = 'ai_resolved'
       AND m.id = p_closed_message_id AND m.sender_type = 'system' AND m.metadata->>'kind' = 'conversation_closed'
    ON CONFLICT (closed_message_id) DO NOTHING
    RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM noted);
$fn$;

CREATE OR REPLACE FUNCTION public.visitor_rating_reminder_take(p_limit integer, p_hold_seconds integer)
RETURNS TABLE (closed_message_id uuid, workspace_id uuid, conversation_id uuid, due_at timestamptz)
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $fn$
  WITH due AS (
    SELECT d.closed_message_id
      FROM public.visitor_rating_reminders d
     WHERE d.outcome IS NULL AND d.due_at <= now() AND (d.claimed_until IS NULL OR d.claimed_until <= now())
     ORDER BY d.due_at
     LIMIT greatest(1, least(coalesce(p_limit, 50), 200))
     FOR UPDATE SKIP LOCKED
  )
  UPDATE public.visitor_rating_reminders r
     SET claimed_until = now() + make_interval(secs => greatest(coalesce(p_hold_seconds, 300), 60))
    FROM due
   WHERE r.closed_message_id = due.closed_message_id
  RETURNING r.closed_message_id, r.workspace_id, r.conversation_id, r.due_at;
$fn$;
COMMENT ON FUNCTION public.visitor_rating_reminder_schedule(uuid, uuid, uuid, integer) IS
  'Notes one rating reminder for the closed line of a chat the AI solved; true when it was not noted before. Server-only. Migration 465.';
COMMENT ON FUNCTION public.visitor_rating_reminder_take(integer, integer) IS
  'Takes the due visitor_rating_reminders for a while (p_hold_seconds); one that is not settled in it is taken again. Server-only. Migration 465.';

-- 5. The backend's alone.
DO $m465$
DECLARE
  f text;
  r text;
BEGIN
  ALTER TABLE public.visitor_rating_reminders ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON public.visitor_rating_reminders FROM PUBLIC;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON public.visitor_rating_reminders FROM %I', r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT ALL ON public.visitor_rating_reminders TO service_role;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'visitor_rating_reminders' AND policyname = 'service_role_only') THEN
      CREATE POLICY service_role_only ON public.visitor_rating_reminders FOR ALL TO service_role USING (true) WITH CHECK (true);
    END IF;
  END IF;
  FOREACH f IN ARRAY ARRAY[
    'public.conversation_close_by_visitor(uuid, uuid, jsonb, text, jsonb)',
    'public.visitor_transcript_claim(uuid, uuid, integer, integer, integer)',
    'public.visitor_rating_reminder_schedule(uuid, uuid, uuid, integer)',
    'public.visitor_rating_reminder_take(integer, integer)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r);
      END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
    END IF;
  END LOOP;
END $m465$;

-- 6. Super Admin → Database (331): made by use, emptied with the conversations.
DO $purge$
DECLARE _tables text[];
BEGIN
  IF to_regprocedure('public.admin_reset_operational_tables()') IS NULL THEN RETURN; END IF;
  SELECT public.admin_reset_operational_tables() INTO _tables;
  IF NOT ('visitor_rating_reminders' = ANY (_tables)) THEN
    EXECUTE format('CREATE OR REPLACE FUNCTION public.admin_reset_operational_tables() RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = public AS $list$ SELECT %L::text[] $list$',
      array_append(_tables, 'visitor_rating_reminders'));
  END IF;
END $purge$;

-- 7. The reminder's template, only where there is no such row yet.
INSERT INTO public.email_templates (workspace_id, edition, slug, locale, subject, html_body, text_body, is_active)
SELECT NULL, e.edition, n.slug, n.locale, n.subject, n.html_body, n.text_body, true
  FROM (VALUES
  ('visitor_rating_reminder', 'fa',
     'گفتگوی شما در {site} چطور بود؟',
     '<div class="preheader">شما به‌تازگی در سایت {site} با {workspace} گفتگو کردید. اگر فرصت دارید، به آن گفتگو امتیاز بدهید.</div><h1>گفتگوی شما چطور بود؟</h1><p>شما به‌تازگی در سایت {site} با {workspace} گفتگو کردید. اگر فرصت دارید، به آن گفتگو امتیاز بدهید.</p><p class="action"><a href="{action_url}">باز کردن سایت</a></p><p class="note">برای امتیاز دادن، سایت را با همان دستگاه و مرورگری باز کنید که پیام را با آن فرستادید؛ سؤال امتیاز در پایان همان گفتگو، در پنجره‌ی گفتگوی سایت است. یادآوری دیگری برای آن فرستاده نمی‌شود.</p>',
     'شما به‌تازگی در سایت {site} با {workspace} گفتگو کردید. اگر فرصت دارید، به آن گفتگو امتیاز بدهید.' || chr(10) || chr(10) || 'باز کردن سایت: {action_url}' || chr(10) || chr(10) || 'برای امتیاز دادن، سایت را با همان دستگاه و مرورگری باز کنید که پیام را با آن فرستادید؛ سؤال امتیاز در پایان همان گفتگو، در پنجره‌ی گفتگوی سایت است. یادآوری دیگری برای آن فرستاده نمی‌شود.'),
  ('visitor_rating_reminder', 'en',
     'How was your chat on {site}?',
     '<div class="preheader">You recently chatted with {workspace} on {site}. If you have a moment, please rate that chat.</div><h1>How was your chat?</h1><p>You recently chatted with {workspace} on {site}. If you have a moment, please rate that chat.</p><p class="action"><a href="{action_url}">Open the site</a></p><p class="note">To rate it, open the site on the same device and browser you wrote from. The question is at the end of that chat, in the site’s chat window. You will get no other reminder about it.</p>',
     'You recently chatted with {workspace} on {site}. If you have a moment, please rate that chat.' || chr(10) || chr(10) || 'Open the site: {action_url}' || chr(10) || chr(10) || 'To rate it, open the site on the same device and browser you wrote from. The question is at the end of that chat, in the site’s chat window. You will get no other reminder about it.'),
  ('visitor_rating_reminder', 'tr',
     '{site} sitesindeki sohbetiniz nasıldı?',
     '<div class="preheader">Kısa süre önce {site} sitesinde {workspace} ile sohbet ettiniz. Vaktiniz varsa o sohbeti değerlendirin.</div><h1>Sohbetiniz nasıldı?</h1><p>Kısa süre önce {site} sitesinde {workspace} ile sohbet ettiniz. Vaktiniz varsa o sohbeti değerlendirin.</p><p class="action"><a href="{action_url}">Siteyi aç</a></p><p class="note">Değerlendirmek için siteyi mesajı yazdığınız cihaz ve tarayıcıda açın. Soru, sitenin sohbet penceresinde, o sohbetin sonunda. Bunun için başka hatırlatma almayacaksınız.</p>',
     'Kısa süre önce {site} sitesinde {workspace} ile sohbet ettiniz. Vaktiniz varsa o sohbeti değerlendirin.' || chr(10) || chr(10) || 'Siteyi aç: {action_url}' || chr(10) || chr(10) || 'Değerlendirmek için siteyi mesajı yazdığınız cihaz ve tarayıcıda açın. Soru, sitenin sohbet penceresinde, o sohbetin sonunda. Bunun için başka hatırlatma almayacaksınız.')
  ) AS n(slug, locale, subject, html_body, text_body)
 CROSS JOIN (VALUES ('iran'), ('international')) AS e(edition)
 WHERE NOT EXISTS (
   SELECT 1 FROM public.email_templates t
    WHERE t.workspace_id IS NULL AND t.edition = e.edition AND t.slug = n.slug AND t.locale = n.locale
 );

RESET lock_timeout;
