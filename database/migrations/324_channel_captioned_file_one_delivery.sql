-- 324 — a file an operator sends on a messaging channel leaves with its
-- caption, as one delivery.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), BEFORE the merge of
-- the code that ships with it, per CLAUDE.md "Migrations": a dry run inside
-- BEGIN … ROLLBACK first. RESPOK's migrator applies it on push. It writes no
-- data: it only replaces one function, and a second run replaces it with
-- itself.
--
-- An operator's reply with a file is ONE message row: its text in `body`, the
-- file named by `metadata.attachment_id`. Core sends it (POST
-- /api/conversations/send-message → server/services/channels/mediaOutbound.ts)
-- as a `<channel>_outbound_media` job that carries the signed file and the
-- text as its caption. A message has one delivery job
-- (channel_jobs_outbound_message_unique, 150).
--
-- channel_enqueue_outbound_message() (049; last replaced by 150) queues a
-- text job for every operator reply with a body, in the message's own
-- transaction. For a file with a caption that text job took the message's one
-- delivery, so Core's media job was never queued and the file stayed behind.
-- Now a reply that names a file (`metadata.attachment_id`) is left to Core,
-- which queues the media job, or the text alone when the file could not be
-- attached. The code running before this change already asks for the media
-- job, so it delivers the file as soon as this is applied.
--
-- This is 150's function, verbatim, except for that one early return: a text
-- reply, and a server-written message with `metadata.attachments`, are queued
-- here as before. The trigger, SECURITY DEFINER, SET search_path and EXECUTE
-- (service_role only) are unchanged.
--
-- Needs 150 (the function it replaces). No hosted twin under
-- supabase/migrations. It opens no transaction of its own.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.channel_enqueue_outbound_message()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  c_workspace uuid;
  c_metadata  jsonb;
  c_channel   text;
  v_integration uuid;
  v_chat        text;
  v_attachments jsonb;
  v_job_type    text;
BEGIN
  IF NEW.sender_type::text NOT IN ('agent', 'bot', 'ai') THEN
    RETURN NEW;
  END IF;

  IF COALESCE(NEW.metadata->>'channel_inbound', '') = 'true'
     OR COALESCE(NEW.metadata->>'channel_delivery_skip', '') = 'true' THEN
    RETURN NEW;
  END IF;

  -- A reply that names a file: Core queues it with the text as its caption.
  IF COALESCE(NEW.metadata->>'attachment_id', '') <> '' THEN
    RETURN NEW;
  END IF;

  SELECT workspace_id, COALESCE(metadata, '{}'::jsonb)
    INTO c_workspace, c_metadata
  FROM public.conversations
  WHERE id = NEW.conversation_id;

  IF c_workspace IS NULL THEN
    RETURN NEW;
  END IF;

  c_channel := COALESCE(c_metadata->>'channel', '');
  IF c_channel NOT IN ('telegram', 'bale', 'whatsapp', 'instagram', 'x') THEN
    RETURN NEW;
  END IF;

  v_integration := NULLIF(c_metadata->>'channel_integration_id', '')::uuid;
  v_chat := NULLIF(c_metadata->>'channel_chat_id', '');
  IF v_integration IS NULL OR v_chat IS NULL THEN
    RETURN NEW;
  END IF;

  v_attachments := COALESCE(NEW.metadata->'attachments', '[]'::jsonb);
  IF jsonb_typeof(v_attachments) = 'array' AND jsonb_array_length(v_attachments) > 0 THEN
    v_job_type := c_channel || '_outbound_media';
  ELSE
    v_job_type := c_channel || '_outbound_message';
    IF COALESCE(btrim(NEW.body), '') = '' THEN
      RETURN NEW;
    END IF;
  END IF;

  INSERT INTO public.channel_jobs (provider, job_type, workspace_id, integration_id, payload)
  VALUES (
    c_channel,
    v_job_type,
    c_workspace,
    v_integration,
    jsonb_build_object(
      'chat_id', v_chat,
      'text', COALESCE(NEW.body, ''),
      'message_id', NEW.id::text,
      'conversation_id', NEW.conversation_id::text,
      'attachments', v_attachments
    )
  )
  ON CONFLICT DO NOTHING;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.channel_enqueue_outbound_message() FROM PUBLIC;
DO $acl$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.channel_enqueue_outbound_message() FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION public.channel_enqueue_outbound_message() FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.channel_enqueue_outbound_message() TO service_role;
  END IF;
END $acl$;

RESET lock_timeout;
