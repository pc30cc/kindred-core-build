-- 319 — replacing one link of an invitation leaves the other link alone.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app) BEFORE the deploy of
-- the code that comes with it, per CLAUDE.md "Migrations": a dry run inside
-- BEGIN … ROLLBACK first. RESPOK's migrator applies it on push. It writes no
-- data: it replaces one function and a second run replaces it with itself.
-- The code running today and the new code both work with it, and without it.
--
-- An invitation has two links: the one mailed to the address (email_claim) and
-- the one handed over by hand (manual_handoff), whose one-time code and proof
-- belong to that link only. wi_revoke_secrets(invitation, generation, purpose)
-- followed its purpose for the tokens alone; codes, proofs, sign-in contexts
-- and every waiting job of the invitation ended with it. Now the purpose
-- decides all of them:
--   email_claim (resend_invitation_email_v2): the mailed link, its contexts and
--     the invitation mails still waiting. The code or proof of someone who is
--     joining through the other link stays, and so does the waiting SMS.
--   manual_handoff (rotate_manual_link_v2): that link, its code, proof and
--     contexts and the code's waiting mail. The invitation mail and the SMS
--     stay.
--   no purpose (withdrawn, accepted, the contact changed, the member removed):
--     everything, as before.
--
-- The rest is the text of 078, unchanged: signature, SECURITY DEFINER,
-- search_path, and EXECUTE for service_role only.
--
-- Needs 078 and 089 (the otp_email channel). No hosted twin under
-- supabase/migrations. It opens no transaction of its own and touches no
-- archive schema or table.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.wi_revoke_secrets(_invitation_id uuid, _generation integer DEFAULT NULL::integer, _purpose text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  UPDATE public.workspace_invitation_tokens
  SET revoked_at = now()
  WHERE invitation_id = _invitation_id
    AND revoked_at IS NULL AND consumed_at IS NULL
    AND (_generation IS NULL OR notification_generation = _generation)
    AND (_purpose IS NULL OR purpose = _purpose);

  -- One-time codes and proofs exist for the link handed over by hand only.
  IF _purpose IS NULL OR _purpose = 'manual_handoff' THEN
    UPDATE public.workspace_invitation_otps
    SET revoked_at = now()
    WHERE invitation_id = _invitation_id
      AND revoked_at IS NULL AND consumed_at IS NULL
      AND (_generation IS NULL OR notification_generation = _generation);

    UPDATE public.workspace_invitation_proofs
    SET revoked_at = now()
    WHERE invitation_id = _invitation_id
      AND revoked_at IS NULL AND consumed_at IS NULL
      AND (_generation IS NULL OR notification_generation = _generation);
  END IF;

  UPDATE public.workspace_invitation_contexts
  SET revoked_at = now()
  WHERE invitation_id = _invitation_id
    AND revoked_at IS NULL AND consumed_at IS NULL
    AND (_generation IS NULL OR notification_generation = _generation)
    AND (_purpose IS NULL OR purpose = _purpose);

  UPDATE public.workspace_invitation_jobs
  SET status = 'cancelled', updated_at = now()
  WHERE invitation_id = _invitation_id
    AND status IN ('queued', 'retrying')
    AND (_generation IS NULL OR notification_generation = _generation)
    AND (_purpose IS NULL
         OR (_purpose = 'email_claim' AND channel = 'email')
         OR (_purpose = 'manual_handoff' AND channel = 'otp_email'));
END;
$function$;

REVOKE ALL ON FUNCTION public.wi_revoke_secrets(uuid, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wi_revoke_secrets(uuid, integer, text) TO service_role;
