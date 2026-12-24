-- 411e — an invitation's newest link stays valid, and deleting an invitation
-- follows the same role rule as every other action on it.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app) BEFORE the deploy of
-- the code that comes with it, per CLAUDE.md "Migrations": a dry run inside
-- BEGIN … ROLLBACK first. RESPOK's migrator applies it on push. The code
-- running today works with it. A second run changes nothing.
--
-- It writes no data.
--   1. wi_prepare_invitation_job() (095): an e-mail job that is retried after
--      a later Resend is cancelled, instead of revoking the newer link and
--      going out with its own revoked one. The rest is 095's text.
--   2. wi_delete_invitation(): who may delete an invitation is what
--      wi_can_manage_invitation() says, as for revoke, archive, edit, resend
--      and rotate: an admin's own invitation of another admin is the owner's
--      to manage. Only that check changes, in the function as it stands: the
--      text is read from the database, so a newer version of the function
--      keeps the rest of what it does. A database that already has the check
--      is left alone, and a text without the known check stops the file.
--
-- Needs 077, 095 and 297. No hosted twin under supabase/migrations. It opens
-- no transaction of its own and touches no archive schema or table.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.wi_prepare_invitation_job(_job_id uuid, _claim_token uuid, _token_hash text DEFAULT NULL::text, _token_prefix text DEFAULT NULL::text, _token_expires_at timestamp with time zone DEFAULT NULL::timestamp with time zone, _derivation_key_version integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _job public.workspace_invitation_jobs%ROWTYPE;
  _inv public.workspace_invitations%ROWTYPE;
  _ws_name text;
BEGIN
  SELECT * INTO _job FROM public.workspace_invitation_jobs WHERE id = _job_id;
  IF _job.id IS NULL THEN RAISE EXCEPTION 'JOB_NOT_FOUND'; END IF;

  PERFORM 1 FROM public.workspaces WHERE id = _job.workspace_id FOR UPDATE;
  SELECT * INTO _inv FROM public.workspace_invitations WHERE id = _job.invitation_id FOR UPDATE;
  SELECT * INTO _job FROM public.workspace_invitation_jobs WHERE id = _job_id FOR UPDATE;

  IF _job.claim_token IS DISTINCT FROM _claim_token
     OR _job.status <> 'claimed'
     OR _job.claim_expires_at IS NULL
     OR _job.claim_expires_at <= now() THEN
    RAISE EXCEPTION 'JOB_CLAIM_LOST';
  END IF;

  IF _inv.id IS NULL
     OR _inv.status <> 'pending'
     OR _inv.invitation_flow_version <> 2
     OR _job.notification_generation <> _inv.notification_generation THEN
    UPDATE public.workspace_invitation_jobs
    SET status = 'cancelled', claim_token = NULL, locked_by = NULL,
        claim_expires_at = NULL, updated_at = now()
    WHERE id = _job_id;
    RETURN jsonb_build_object('cancelled', true);
  END IF;

  IF _job.channel = 'email' THEN
    IF _token_hash IS NULL OR _token_prefix IS NULL OR _token_expires_at IS NULL THEN
      RAISE EXCEPTION 'EMAIL_TOKEN_REQUIRED';
    END IF;

    -- A later Resend has its own mail and its own link: this older mail is
    -- not sent any more, and never touches the newer link.
    IF EXISTS (
         SELECT 1 FROM public.workspace_invitation_jobs j
         WHERE j.invitation_id = _inv.id AND j.channel = 'email' AND j.id <> _job_id
           AND j.notification_generation = _job.notification_generation
           AND COALESCE(j.email_token_generation, 1) > COALESCE(_job.email_token_generation, 1)
       ) OR EXISTS (
         SELECT 1 FROM public.workspace_invitation_tokens t
         WHERE t.token_hash = _token_hash AND t.revoked_at IS NOT NULL
       ) THEN
      UPDATE public.workspace_invitation_jobs
      SET status = 'cancelled', claim_token = NULL, locked_by = NULL,
          claim_expires_at = NULL, updated_at = now()
      WHERE id = _job_id;
      RETURN jsonb_build_object('cancelled', true);
    END IF;

    UPDATE public.workspace_invitation_tokens
    SET revoked_at = now()
    WHERE invitation_id = _inv.id AND purpose = 'email_claim'
      AND consumed_at IS NULL AND revoked_at IS NULL
      AND token_hash <> _token_hash;

    INSERT INTO public.workspace_invitation_tokens (
      invitation_id, workspace_id, purpose, token_hash, token_prefix,
      token_generation, notification_generation, derivation_key_version, expires_at
    ) VALUES (
      _inv.id, _inv.workspace_id, 'email_claim', _token_hash, _token_prefix,
      COALESCE(_job.email_token_generation, 1), _inv.notification_generation,
      _derivation_key_version, _token_expires_at
    )
    ON CONFLICT (token_hash) DO NOTHING;

    UPDATE public.workspace_invitation_jobs
    SET derivation_key_version = COALESCE(derivation_key_version, _derivation_key_version),
        updated_at = now()
    WHERE id = _job_id;
  END IF;

  SELECT w.name INTO _ws_name FROM public.workspaces w WHERE w.id = _inv.workspace_id;

  RETURN jsonb_build_object(
    'cancelled', false,
    'invitation_id', _inv.id,
    'workspace_id', _inv.workspace_id,
    'workspace_name', _ws_name,
    'channel', _job.channel,
    'email', _inv.invited_email_normalized,
    'phone', _inv.invited_phone_e164,
    'first_name', _inv.first_name,
    'last_name', _inv.last_name,
    'role', _inv.role,
    'locale', COALESCE(_inv.locale, 'en'),
    'expires_at', _inv.expires_at,
    'attempt_number', _job.attempt_count,
    'notification_generation', _inv.notification_generation
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.wi_prepare_invitation_job(uuid, uuid, text, text, timestamptz, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wi_prepare_invitation_job(uuid, uuid, text, text, timestamptz, integer) TO service_role;

DO $rule$
DECLARE
  _def text := pg_get_functiondef('public.wi_delete_invitation(uuid, uuid)'::regprocedure);
  _old CONSTANT text := $t$IF _actor_role IS NULL OR _actor_role NOT IN ('owner', 'admin') THEN$t$;
  _new CONSTANT text := $t$IF _actor_role IS NULL
     OR NOT public.wi_can_manage_invitation(_actor_role::public.workspace_role, _inv.role) THEN$t$;
BEGIN
  IF position('wi_can_manage_invitation' IN _def) > 0 THEN RETURN; END IF;
  IF position(_old IN _def) = 0 THEN
    RAISE EXCEPTION '411e: wi_delete_invitation no longer carries the check this file replaces';
  END IF;
  EXECUTE replace(_def, _old, _new);
END
$rule$;

REVOKE ALL ON FUNCTION public.wi_delete_invitation(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wi_delete_invitation(uuid, uuid) TO service_role;
