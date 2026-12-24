-- 415 — Linking a visitor to their contact leaves their conversations' last
-- activity as it is.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), per CLAUDE.md
-- "Migrations": a dry run inside BEGIN … ROLLBACK first. RESPOK's migrator
-- applies it on push. It writes no data: it only replaces one function, and a
-- second run replaces it with itself. The code running before it calls the
-- same function with the same arguments and reads the same answer.
--
-- merge_visitor_into_contact() (239) links a visitor's sessions and
-- conversations to a contact. It runs on every call, callback, pre-chat and
-- restored visit of a known visitor, and set updated_at = now() on every
-- conversation of theirs, the ones already linked included. updated_at is the
-- conversation's last activity: the Inbox sorts by it and shows it, the plan's
-- chat history limit and the close of a quiet conversation count from it. A
-- link is not activity, so:
--
--   · updated_at is no longer written here;
--   · only a conversation without a contact is written, and
--     conversations_merged counts those (one already linked needs nothing).
--
-- The rest is 239's function, verbatim: the sessions, the audit row, the
-- answer, SECURITY DEFINER, SET search_path and EXECUTE (service_role only).
--
-- Needs 239 (the function it replaces). No hosted twin under
-- supabase/migrations. It opens no transaction of its own.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.merge_visitor_into_contact(_workspace_id uuid, _visitor_id text, _contact_id uuid, _method text, _metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _merged_count integer := 0;
BEGIN
  -- Attach visitor sessions to contact
  UPDATE public.visitor_sessions
  SET contact_id = _contact_id,
      identity_state = 'identified'
  WHERE workspace_id = _workspace_id
    AND visitor_id = _visitor_id
    AND (contact_id IS NULL OR contact_id = _contact_id);

  -- Link this visitor's conversations without a contact. Not an activity of
  -- theirs: updated_at stays.
  WITH updated AS (
    UPDATE public.conversations c
    SET contact_id = _contact_id
    WHERE c.workspace_id = _workspace_id
      AND c.visitor_session_id IN (
        SELECT vs.id FROM public.visitor_sessions vs
        WHERE vs.workspace_id = _workspace_id AND vs.visitor_id = _visitor_id
      )
      AND c.contact_id IS NULL
    RETURNING c.id
  )
  SELECT count(*) INTO _merged_count FROM updated;

  -- Audit
  INSERT INTO public.identity_merges (workspace_id, visitor_id, contact_id, method, conversations_merged, metadata)
  VALUES (_workspace_id, _visitor_id, _contact_id, _method, _merged_count, COALESCE(_metadata, '{}'::jsonb));

  RETURN jsonb_build_object(
    'success', true,
    'contact_id', _contact_id,
    'visitor_id', _visitor_id,
    'conversations_merged', _merged_count
  );
END;
$function$;

DO $acl$
DECLARE
  f text := 'public.merge_visitor_into_contact(uuid, text, uuid, text, jsonb)';
BEGIN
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
END $acl$;

RESET lock_timeout;
