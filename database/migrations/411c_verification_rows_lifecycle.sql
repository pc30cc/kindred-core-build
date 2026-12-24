-- 411c — verification codes: guest orders, how long rows stay, and the Super
-- Admin's sign-up switch.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app) BEFORE the deploy of
-- the code that comes with it, per CLAUDE.md "Migrations": a dry run inside
-- BEGIN … ROLLBACK first. RESPOK's migrator applies it on push. The code
-- running today works with it. A second run changes nothing.
--
-- 1. verification_challenges.subject_kind also takes 'commerce_order', the
--    kind the guest order check has always sent (149 enabled its purpose but
--    not its kind, so no code was ever issued). Only widens the CHECK.
-- 2. gv_purge_expired_challenges(_limit), new: deletes challenges, with their
--    proofs, attempts and deliveries (ON DELETE CASCADE), seven days after
--    they expired. No rate window is longer than a day, so no limit is
--    loosened. The backend's daily cleanup calls it, together with the four
--    cleanup functions of 087, 098 and 239 (before it only 087's had a
--    caller, the invitation worker's own sweep).
-- 3. cleanup_expired_widget_identity() (239) also deletes continuity tokens
--    that expired without ever being revoked: they can no longer be used.
-- 4. profiles_forget_verifications: when a profile is deleted, whichever
--    function deletes it, the person's address and id leave the verification
--    tables in the same transaction. The rows themselves, which then hold
--    keyed hashes only, still count for the sending limits of that address
--    until (2) removes them.
-- 5. The sign-up e-mail purpose is switched on in the Super Admin's settings.
--    Its codes have always been sent whatever the switch said; the code that
--    comes with this file reads the switch and the values saved beside it, so
--    the row must say what is true today. One row, once: the change is
--    recorded in the settings' own history under the request id
--    'migration-411c', and a later run that finds it there leaves the switch
--    as the Super Admin set it.
--
-- Needs 087, 098, 099, 149 and 239. No hosted twin under
-- supabase/migrations. It opens no transaction of its own and touches no
-- archive schema or table.

SET lock_timeout = '5s';

-- ---------- 1. guest orders ----------
ALTER TABLE public.verification_challenges
  DROP CONSTRAINT IF EXISTS verification_challenges_subject_kind_check;
ALTER TABLE public.verification_challenges
  ADD CONSTRAINT verification_challenges_subject_kind_check
  CHECK (subject_kind IN ('user', 'pending_account', 'anonymous', 'commerce_order'));

-- ---------- 2. old challenges ----------
CREATE OR REPLACE FUNCTION public.gv_purge_expired_challenges(_limit integer DEFAULT 1000)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _n integer;
BEGIN
  WITH doomed AS (
    SELECT id FROM public.verification_challenges
    WHERE expires_at < now() - interval '7 days'
    ORDER BY expires_at
    LIMIT greatest(_limit, 0)
    FOR UPDATE SKIP LOCKED
  )
  DELETE FROM public.verification_challenges c
  USING doomed d WHERE c.id = d.id;
  GET DIAGNOSTICS _n = ROW_COUNT;
  RETURN _n;
END;
$function$;

REVOKE ALL ON FUNCTION public.gv_purge_expired_challenges(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gv_purge_expired_challenges(integer) TO service_role;

-- ---------- 3. continuity tokens ----------
CREATE OR REPLACE FUNCTION public.cleanup_expired_widget_identity()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  DELETE FROM public.contact_verifications WHERE expires_at < now() - interval '1 day';
  DELETE FROM public.user_continuity_tokens WHERE expires_at < now() - interval '7 days';
END;
$function$;

REVOKE ALL ON FUNCTION public.cleanup_expired_widget_identity() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_widget_identity() TO service_role;

-- ---------- 4. a deleted person ----------
CREATE OR REPLACE FUNCTION public.profiles_forget_verifications()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _ids uuid[];
BEGIN
  SELECT coalesce(array_agg(id), '{}') INTO _ids
  FROM public.verification_challenges
  WHERE subject_kind = 'user' AND subject_ref = OLD.id::text;
  IF array_length(_ids, 1) IS NULL THEN RETURN OLD; END IF;

  -- The ledger keeps a copy of the address with each answered request.
  DELETE FROM public.verification_idempotency WHERE challenge_id = ANY (_ids);

  UPDATE public.verification_proofs
  SET subject_ref = NULL, destination_normalized = '',
      status = CASE WHEN status = 'active' THEN 'revoked' ELSE status END,
      revoked_at = CASE WHEN status = 'active' THEN now() ELSE revoked_at END
  WHERE challenge_id = ANY (_ids);

  UPDATE public.verification_challenges
  SET subject_ref = NULL, destination_normalized = '',
      status = CASE WHEN status IN ('pending_delivery', 'provider_accepted') THEN 'revoked' ELSE status END,
      revoked_at = CASE WHEN status IN ('pending_delivery', 'provider_accepted') THEN now() ELSE revoked_at END,
      revoked_reason = CASE WHEN status IN ('pending_delivery', 'provider_accepted') THEN 'account_deleted' ELSE revoked_reason END
  WHERE id = ANY (_ids);
  RETURN OLD;
END;
$function$;

REVOKE ALL ON FUNCTION public.profiles_forget_verifications() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.profiles_forget_verifications() TO service_role;

DROP TRIGGER IF EXISTS profiles_forget_verifications ON public.profiles;
CREATE TRIGGER profiles_forget_verifications
  AFTER DELETE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.profiles_forget_verifications();

-- ---------- 5. the sign-up switch ----------
DO $switch$
DECLARE
  _before jsonb;
  _after jsonb;
BEGIN
  IF EXISTS (SELECT 1 FROM public.verification_purpose_settings_audit WHERE request_id = 'migration-411c') THEN
    RETURN;
  END IF;
  SELECT public.gv_admin_sanitize_settings(s) INTO _before
  FROM public.verification_purpose_settings s
  WHERE s.purpose = 'signup_email' FOR UPDATE;
  IF _before IS NULL THEN RETURN; END IF;
  UPDATE public.verification_purpose_settings s
  SET admin_enabled = true, revision = revision + 1, updated_at = now()
  WHERE s.purpose = 'signup_email'
  RETURNING public.gv_admin_sanitize_settings(s) INTO _after;
  INSERT INTO public.verification_purpose_settings_audit (purpose, action, previous_settings, new_settings, request_id)
  VALUES ('signup_email', 'update', _before, _after, 'migration-411c');
END
$switch$;
