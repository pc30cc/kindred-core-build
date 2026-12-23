-- 321 — a contact is found by its address however it was typed, and a claimed
-- address stays marked as one.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app), BEFORE the merge of
-- the code that calls contact_identifier_holders(), per CLAUDE.md
-- "Migrations": a dry run inside BEGIN … ROLLBACK first. RESPOK's migrator
-- applies it on push. It adds two functions and one trigger on contacts and
-- writes no data; a second run changes nothing. The code running before it
-- keeps working with it, and the new code falls back to the exact spelling
-- until it is there (PGRST202 / 42883).
--
-- contact_identifier_holders(workspace, email, phone): the contact of the
-- workspace that holds this e-mail and the one that holds this phone, at most
-- one row each (`matched` says which). "Holds" is what the two unique indexes
-- on contacts compare (239): lower(btrim(email)), and the phone's digits and
-- "+". The widget and the store sign-ins (server/services/widget/
-- claimedIdentity.ts) looked for the exact text instead, so a contact typed or
-- imported as 'Sara@Example.com' or '0912 345 6789' was not found, and the
-- insert that followed was refused by the index. Both lookups read those
-- indexes, one row each.
--
-- trg_contacts_keep_claim_marker: metadata.unverified_email /
-- metadata.unverified_phone say that the contact's e-mail / phone was only
-- typed by the visitor, never proven (claimedIdentity.ts). contacts.metadata
-- is written whole by several writers that read it first (the pre-chat and
-- consent records, the contact page), and one that read it a moment before
-- the claim was written would drop the marker with its copy, leaving the
-- address looking proven. While the column keeps its value, a metadata write
-- that does not name the marker keeps it; an explicit null (what a proof
-- writes) clears it, and a changed or emptied column is left to its writer.
-- It fires only for a contact that carries a marker.
--
-- Needs 239 (contacts and its unique indexes). Index use needs no new index.
-- No hosted twin under supabase/migrations, like every file since 272. It
-- opens no transaction of its own and sets lock_timeout 5s itself.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.contact_identifier_holders(
  p_workspace_id uuid,
  p_email        text,
  p_phone        text
)
RETURNS TABLE (
  matched      text,
  id           uuid,
  name         text,
  email        text,
  phone        text,
  visitor_code text,
  metadata     jsonb
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $fn_holders$
  (SELECT 'email', c.id, c.name, c.email, c.phone, c.visitor_code, c.metadata
     FROM public.contacts c
    WHERE c.workspace_id = p_workspace_id
      AND btrim(p_email) <> ''
      AND c.email IS NOT NULL AND btrim(c.email) <> ''
      AND lower(btrim(c.email)) = lower(btrim(p_email))
    LIMIT 1)
  UNION ALL
  (SELECT 'phone', c.id, c.name, c.email, c.phone, c.visitor_code, c.metadata
     FROM public.contacts c
    WHERE c.workspace_id = p_workspace_id
      AND regexp_replace(p_phone, '[^0-9+]', '', 'g') <> ''
      AND c.phone IS NOT NULL AND regexp_replace(c.phone, '[^0-9+]', '', 'g') <> ''
      AND regexp_replace(c.phone, '[^0-9+]', '', 'g') = regexp_replace(p_phone, '[^0-9+]', '', 'g')
    LIMIT 1)
$fn_holders$;

COMMENT ON FUNCTION public.contact_identifier_holders(uuid, text, text) IS
  'The contact of the workspace holding this e-mail and the one holding this phone (matched: email | phone), compared as the unique indexes on contacts compare them. server/services/widget/claimedIdentity.ts. Server-only. Migration 321.';

CREATE OR REPLACE FUNCTION public.contacts_keep_claim_marker()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $fn_marker$
BEGIN
  IF jsonb_typeof(NEW.metadata) <> 'object' THEN
    RETURN NEW;
  END IF;
  IF NEW.email IS NOT NULL AND NEW.email = OLD.email
     AND coalesce(OLD.metadata->>'unverified_email', '') <> ''
     AND NOT coalesce(NEW.metadata ? 'unverified_email', false) THEN
    NEW.metadata := coalesce(NEW.metadata, '{}'::jsonb) || jsonb_build_object('unverified_email', OLD.metadata->'unverified_email');
  END IF;
  IF NEW.phone IS NOT NULL AND NEW.phone = OLD.phone
     AND coalesce(OLD.metadata->>'unverified_phone', '') <> ''
     AND NOT coalesce(NEW.metadata ? 'unverified_phone', false) THEN
    NEW.metadata := coalesce(NEW.metadata, '{}'::jsonb) || jsonb_build_object('unverified_phone', OLD.metadata->'unverified_phone');
  END IF;
  RETURN NEW;
END
$fn_marker$;

COMMENT ON FUNCTION public.contacts_keep_claim_marker() IS
  'Trigger: a whole-metadata write that does not name unverified_email / unverified_phone keeps them while the contact''s e-mail / phone is unchanged; an explicit null clears them. Migration 321.';

DROP TRIGGER IF EXISTS trg_contacts_keep_claim_marker ON public.contacts;
CREATE TRIGGER trg_contacts_keep_claim_marker
  BEFORE UPDATE OF metadata ON public.contacts
  FOR EACH ROW
  WHEN (OLD.metadata ?| ARRAY['unverified_email', 'unverified_phone'])
  EXECUTE FUNCTION public.contacts_keep_claim_marker();

-- ─── Access: the backend (service_role) only ──────────────────────────────
DO $acl$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.contact_identifier_holders(uuid, text, text)',
    'public.contacts_keep_claim_marker()'
  ] LOOP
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
