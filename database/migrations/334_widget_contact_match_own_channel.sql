-- 334 — a widget visitor's message continues a widget conversation of their
-- contact, never another channel's.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), BEFORE the merge of
-- the code that comes with it, per CLAUDE.md "Migrations": a dry run inside
-- BEGIN … ROLLBACK first. RESPOK's migrator applies it on push. It writes no
-- data: it only replaces one function, and a second run replaces it with
-- itself. The code running before it keeps working with it.
--
-- ensure_active_conversation() (071, last replaced by 072) finds the live
-- conversation a message belongs to, or creates one, by up to three keys: the
-- channel's thread key, the visitor's session, the visitor's contact. The
-- contact key is the website widget's alone (POST /api/widget/message; the
-- channels and platform support pass NULL), but it matched every live
-- conversation of that contact. A contact may also have a Telegram, WhatsApp
-- or platform support conversation, and a message typed on the website does
-- not belong there. The widget's own lookups already keep to its channel
-- (server/services/widget/visitorConversations.ts, WIDGET_CHANNEL_FILTER);
-- this key now does too: no channel recorded, or 'widget'.
--
-- This is 072's function, verbatim, with that one condition added to its third
-- match. Nothing else changes: the signature, the lock, the two other keys,
-- the insert, SECURITY DEFINER, SET search_path, and EXECUTE for service_role
-- only.
--
-- Needs 072 (the function it replaces). No hosted twin under
-- supabase/migrations. It opens no transaction of its own and touches no
-- archive schema or table. It sets lock_timeout 5s itself.

SET lock_timeout = '5s';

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
