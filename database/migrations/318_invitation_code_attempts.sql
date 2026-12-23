-- 318 — an invitation's one-time code runs out after its wrong tries, and a
-- finished request is replayed for a day, not for ever.
--
-- APPLIED BY HAND on WebYar's database (host.respok.app) BEFORE the deploy of
-- the code that needs it, per CLAUDE.md "Migrations": a dry run inside BEGIN …
-- ROLLBACK first. RESPOK's migrator applies it on push. It writes no data: it
-- replaces three functions and a second run replaces them with themselves.
--
-- 1. A wrong code counts. wi_verify_invitation_otp() answers a wrong code with
--    {"refused": "OTP_INVALID"} (or "OTP_RATE_LIMITED") and no longer with an
--    exception, which would undo the attempt written just before it: the count
--    stays, and at max_attempts (5) the code is revoked. A code that is
--    missing, expired or of another link is still an exception: nothing is
--    written before it.
-- 2. wi_execute_idempotent() passes that refusal on as
--    {"replayed": false, "refused": …} and keeps no ledger row for it, when the
--    server says it reads it (args.refusal_as_answer, true from this release
--    on). A server that does not say so gets the exception it knows, so the
--    code running today works with this file applied.
-- 3. The ledger's expires_at (a day by default) is respected: an expired row is
--    treated as gone, as wi_purge_expired_idempotency() has always deleted it.
--    wi_peek_idempotent() follows.
--
-- The rest of the three functions is the text of 082, 091 and 092, unchanged:
-- signatures, SECURITY DEFINER, search_path, and EXECUTE for service_role only.
--
-- Needs 092. No hosted twin under supabase/migrations. It opens no transaction
-- of its own and touches no archive schema or table.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.wi_verify_invitation_otp(_token_hash text, _code_digest text, _proof_hash text, _proof_expires_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _ctx record;
  _inv public.workspace_invitations%ROWTYPE;
  _otp public.workspace_invitation_otps%ROWTYPE;
BEGIN
  SELECT * INTO _ctx FROM public.wi_lock_and_validate_token(_token_hash, 'manual_handoff');
  SELECT * INTO _inv FROM public.workspace_invitations WHERE id = _ctx.invitation_id;

  SELECT * INTO _otp FROM public.workspace_invitation_otps o
  WHERE o.invitation_id = _inv.id
    AND o.consumed_at IS NULL
    AND o.revoked_at IS NULL
  ORDER BY o.created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF _otp.id IS NULL
     OR _otp.manual_token_id <> _ctx.token_id
     OR _otp.notification_generation <> _inv.notification_generation
     OR _otp.expires_at <= now() THEN
    RAISE EXCEPTION 'OTP_INVALID';
  END IF;

  -- From here on a refusal is an answer, not an exception: raising would undo
  -- the attempt written just before it, and the code would never run out.
  IF _otp.attempts >= _otp.max_attempts THEN
    UPDATE public.workspace_invitation_otps SET revoked_at = now() WHERE id = _otp.id;
    RETURN jsonb_build_object('refused', 'OTP_RATE_LIMITED');
  END IF;

  IF _otp.code_digest <> _code_digest THEN
    UPDATE public.workspace_invitation_otps
    SET attempts = attempts + 1,
        revoked_at = CASE WHEN attempts + 1 >= max_attempts THEN now() ELSE revoked_at END
    WHERE id = _otp.id;
    RETURN jsonb_build_object('refused', 'OTP_INVALID');
  END IF;

  UPDATE public.workspace_invitation_otps
  SET consumed_at = now(), attempts = attempts + 1
  WHERE id = _otp.id;

  -- Only ONE live proof per invitation.
  UPDATE public.workspace_invitation_proofs
  SET revoked_at = now()
  WHERE invitation_id = _inv.id AND consumed_at IS NULL AND revoked_at IS NULL;

  INSERT INTO public.workspace_invitation_proofs (
    otp_id, invitation_id, workspace_id, email_normalized, manual_token_id,
    manual_token_generation, notification_generation, proof_hash, expires_at
  ) VALUES (
    _otp.id, _inv.id, _inv.workspace_id, _inv.invited_email_normalized,
    _ctx.token_id, _otp.manual_token_generation, _inv.notification_generation,
    _proof_hash, _proof_expires_at
  );

  RETURN jsonb_build_object('invitation_id', _inv.id, 'expires_at', _proof_expires_at);
END;
$function$;

REVOKE ALL ON FUNCTION public.wi_verify_invitation_otp(text, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wi_verify_invitation_otp(text, text, text, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.wi_execute_idempotent(_key text, _fingerprint text, _operation text, _scope_kind text, _workspace_id uuid, _invitation_id uuid, _actor_id uuid, _args jsonb, _ttl_seconds integer DEFAULT 86400)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _row public.workspace_invitation_idempotency%ROWTYPE;
  _result jsonb;
  _safe jsonb;
  _code text;
  _depts uuid[];
  _inv_json jsonb;
BEGIN
  IF _key IS NULL OR length(_key) < 16 THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED'; END IF;
  IF _fingerprint IS NULL OR length(_fingerprint) < 16 THEN RAISE EXCEPTION 'IDEMPOTENCY_FINGERPRINT_REQUIRED'; END IF;
  IF _operation NOT IN (
    'create', 'edit', 'resend', 'rotate', 'revoke', 'archive',
    'login_context', 'otp_request', 'otp_verify', 'accept_new', 'accept_existing',
    'offboard'
  ) THEN
    RAISE EXCEPTION 'IDEMPOTENCY_OPERATION_UNKNOWN';
  END IF;

  -- A result is replayed until its row expires and not after: an expired row is
  -- a row that is no longer there, whether or not the purge has reached it.
  DELETE FROM public.workspace_invitation_idempotency
  WHERE key = _key AND expires_at <= now();

  INSERT INTO public.workspace_invitation_idempotency
    (key, scope_kind, operation, workspace_id, invitation_id, actor_id,
     request_fingerprint, result_state, expires_at)
  VALUES
    (_key, _scope_kind, _operation, _workspace_id, _invitation_id, _actor_id,
     _fingerprint, 'in_progress', now() + make_interval(secs => greatest(_ttl_seconds, 60)))
  ON CONFLICT (key) DO NOTHING;

  SELECT * INTO _row FROM public.workspace_invitation_idempotency
  WHERE key = _key FOR UPDATE;

  IF _row.key IS NULL THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT'; END IF;

  -- scope / fingerprint binding: the same key may never mean two things.
  IF _row.operation IS DISTINCT FROM _operation
     OR _row.scope_kind IS DISTINCT FROM _scope_kind
     OR _row.request_fingerprint IS DISTINCT FROM _fingerprint
     OR (_workspace_id IS NOT NULL AND _row.workspace_id IS DISTINCT FROM _workspace_id) THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED';
  END IF;

  IF _row.result_state = 'committed' THEN
    RETURN jsonb_build_object(
      'replayed', true,
      'result_code', coalesce(_row.result_code, 'COMMITTED'),
      'safe_result', coalesce(_row.safe_result, '{}'::jsonb)
    );
  END IF;

  -- Reaching here the row is ours (just inserted) or a stale/failed remnant.
  IF _row.completed_at IS NOT NULL THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT'; END IF;

  CASE _operation
    WHEN 'create' THEN
      SELECT array_agg(d::uuid) INTO _depts
      FROM jsonb_array_elements_text(coalesce(_args -> 'department_ids', '[]'::jsonb)) AS t(d);
      _result := public.create_workspace_invitation_v2(
        _workspace_id                := _workspace_id,
        _actor_id                    := _actor_id,
        _first_name                  := _args ->> 'first_name',
        _last_name                   := _args ->> 'last_name',
        _email_normalized            := _args ->> 'email_normalized',
        _phone_e164                  := _args ->> 'phone_e164',
        _member_type                 := _args ->> 'member_type',
        _role                        := (_args ->> 'role')::public.workspace_role,
        _expires_at                  := (_args ->> 'expires_at')::timestamptz,
        _department_ids              := CASE WHEN coalesce(array_length(_depts, 1), 0) = 0 THEN NULL ELSE _depts END,
        _manual_token_hash           := _args ->> 'manual_token_hash',
        _manual_token_prefix         := _args ->> 'manual_token_prefix',
        _manual_token_expires_at     := (_args ->> 'manual_token_expires_at')::timestamptz,
        _email_job_idempotency_key   := _args ->> 'email_job_idempotency_key',
        _sms_job_idempotency_key     := _args ->> 'sms_job_idempotency_key',
        _email_destination_hash      := _args ->> 'email_destination_hash',
        _sms_destination_hash        := _args ->> 'sms_destination_hash',
        _job_title                   := _args ->> 'job_title',
        _staff_code                  := _args ->> 'staff_code'
      );
      _code := 'OPERATION_COMMITTED_LINK_NOT_REPLAYABLE';

    WHEN 'edit' THEN
      SELECT array_agg(d::uuid) INTO _depts
      FROM jsonb_array_elements_text(coalesce(_args -> 'department_ids', '[]'::jsonb)) AS t(d);
      _result := public.edit_workspace_invitation_v2(
        _invitation_id               := _invitation_id,
        _actor_id                    := _actor_id,
        _first_name                  := _args ->> 'first_name',
        _last_name                   := _args ->> 'last_name',
        _email_normalized            := _args ->> 'email_normalized',
        _phone_e164                  := _args ->> 'phone_e164',
        _member_type                 := _args ->> 'member_type',
        _role                        := (_args ->> 'role')::public.workspace_role,
        _expires_at                  := (_args ->> 'expires_at')::timestamptz,
        _department_ids              := CASE WHEN coalesce(array_length(_depts, 1), 0) = 0 THEN NULL ELSE _depts END,
        _email_job_idempotency_key   := _args ->> 'email_job_idempotency_key',
        _sms_job_idempotency_key     := _args ->> 'sms_job_idempotency_key',
        _email_destination_hash      := _args ->> 'email_destination_hash',
        _sms_destination_hash        := _args ->> 'sms_destination_hash',
        _job_title                   := _args ->> 'job_title',
        _staff_code                  := _args ->> 'staff_code'
      );
      _code := 'COMMITTED';

    WHEN 'resend' THEN
      _result := public.resend_invitation_email_v2(
        _invitation_id     := _invitation_id,
        _actor_id          := _actor_id,
        _job_idempotency_key := _args ->> 'job_idempotency_key',
        _destination_hash  := _args ->> 'destination_hash'
      );
      _code := 'COMMITTED';

    WHEN 'rotate' THEN
      _result := public.rotate_manual_link_v2(
        _invitation_id     := _invitation_id,
        _actor_id          := _actor_id,
        _token_hash        := _args ->> 'token_hash',
        _token_prefix      := _args ->> 'token_prefix',
        _token_expires_at  := (_args ->> 'token_expires_at')::timestamptz
      );
      _code := 'OPERATION_COMMITTED_LINK_NOT_REPLAYABLE';

    WHEN 'revoke' THEN
      _result := public.revoke_invitation_v2(
        _invitation_id := _invitation_id,
        _actor_id      := _actor_id,
        _reason        := _args ->> 'reason'
      );
      _code := 'COMMITTED';

    WHEN 'archive' THEN
      _result := public.archive_invitation_v2(
        _invitation_id := _invitation_id,
        _actor_id      := _actor_id
      );
      _code := 'COMMITTED';

    WHEN 'login_context' THEN
      _result := public.wi_create_login_context(
        _token_hash  := _args ->> 'token_hash',
        _purpose     := _args ->> 'purpose',
        _handle_hash := _args ->> 'handle_hash',
        _expires_at  := (_args ->> 'expires_at')::timestamptz
      );
      _code := 'COMMITTED';

    WHEN 'otp_request' THEN
      -- v5.1 B.5: the OTP row and its delivery job commit together.
      _result := public.wi_request_invitation_otp_v2(
        _token_hash          := _args ->> 'token_hash',
        _otp_id              := (_args ->> 'otp_id')::uuid,
        _code_digest         := _args ->> 'code_digest',
        _expires_at          := (_args ->> 'expires_at')::timestamptz,
        _job_idempotency_key := _args ->> 'job_idempotency_key',
        _ip_hash             := _args ->> 'ip_hash'
      );
      _code := 'COMMITTED';

    WHEN 'otp_verify' THEN
      _result := public.wi_verify_invitation_otp(
        _token_hash        := _args ->> 'token_hash',
        _code_digest       := _args ->> 'code_digest',
        _proof_hash        := _args ->> 'proof_hash',
        _proof_expires_at  := (_args ->> 'proof_expires_at')::timestamptz
      );
      -- A refused code keeps its counted attempt, so this transaction commits;
      -- the ledger row does not stay, because nothing was done to replay. A
      -- server that does not say it reads refusals from the answer still gets
      -- them as an exception.
      IF _result ? 'refused' THEN
        IF NOT coalesce((_args ->> 'refusal_as_answer')::boolean, false) THEN
          RAISE EXCEPTION '%', _result ->> 'refused';
        END IF;
        DELETE FROM public.workspace_invitation_idempotency WHERE key = _key;
        RETURN jsonb_build_object('replayed', false, 'refused', _result ->> 'refused');
      END IF;
      _code := 'COMMITTED';

    WHEN 'accept_new' THEN
      _result := public.accept_invitation_new_user_v2(
        _token_hash         := _args ->> 'token_hash',
        _purpose            := _args ->> 'purpose',
        _proof_hash         := _args ->> 'proof_hash',
        _user_id            := (_args ->> 'user_id')::uuid,
        _password_hash      := _args ->> 'password_hash',
        _terms_version_id   := (_args ->> 'terms_version_id')::uuid,
        _privacy_version_id := (_args ->> 'privacy_version_id')::uuid,
        _acceptance_method  := _args ->> 'acceptance_method',
        _locale             := _args ->> 'locale',
        _ip                 := _args ->> 'ip',
        _user_agent         := _args ->> 'user_agent'
      );
      _code := 'COMMITTED';

    WHEN 'accept_existing' THEN
      _result := public.accept_invitation_existing_context_v2(
        _handle_hash              := _args ->> 'handle_hash',
        _session_user_id          := (_args ->> 'session_user_id')::uuid,
        _session_email_normalized := _args ->> 'session_email_normalized',
        _terms_version_id         := (_args ->> 'terms_version_id')::uuid,
        _privacy_version_id       := (_args ->> 'privacy_version_id')::uuid,
        _locale                   := _args ->> 'locale',
        _ip                       := _args ->> 'ip',
        _user_agent               := _args ->> 'user_agent'
      );
      _code := 'COMMITTED';

    -- NEW (Section C.3): destructive member offboarding, replay-safe.
    WHEN 'offboard' THEN
      _result := public.offboard_workspace_member(
        _workspace_id := _workspace_id,
        _user_id      := (_args ->> 'user_id')::uuid,
        _actor_id     := _actor_id,
        _reason       := _args ->> 'reason'
      );
      _code := 'COMMITTED';

    ELSE
      RAISE EXCEPTION 'IDEMPOTENCY_OPERATION_UNKNOWN';
  END CASE;

  -- Secret-free projection. Explicit allow-list: nothing else is ever stored.
  -- Some primitives return the safe invitation directly, others wrap it in
  -- an 'invitation' member; normalize before projecting.
  _inv_json := CASE
    WHEN jsonb_typeof(_result -> 'invitation') = 'object' THEN _result -> 'invitation'
    ELSE coalesce(_result, '{}'::jsonb)
  END;

  _safe := jsonb_strip_nulls(jsonb_build_object(
    'operation', _operation,
    'invitation_id', coalesce(
      _result ->> 'invitation_id', _inv_json ->> 'invitation_id',
      _inv_json ->> 'id', _invitation_id::text),
    'workspace_id', coalesce(
      _result ->> 'workspace_id', _inv_json ->> 'workspace_id', _workspace_id::text),
    'status', coalesce(_result ->> 'status', _inv_json ->> 'status'),
    'notification_generation', coalesce(_result -> 'notification_generation', _inv_json -> 'notification_generation'),
    'token_generation', coalesce(_result -> 'token_generation', _result -> 'email_token_generation'),
    'user_id', coalesce(_result ->> 'user_id', _inv_json ->> 'accepted_by'),
    'role', coalesce(_result ->> 'role', _inv_json ->> 'role'),
    'member_type', coalesce(_result ->> 'member_type', _inv_json ->> 'member_type'),
    'revoked_invitations', _result -> 'revoked_invitations'
  ));

  UPDATE public.workspace_invitation_idempotency
  SET result_state = 'committed',
      result_code = _code,
      safe_result = _safe,
      invitation_id = coalesce(invitation_id, nullif(_safe ->> 'invitation_id', '')::uuid),
      workspace_id = coalesce(workspace_id, nullif(_safe ->> 'workspace_id', '')::uuid),
      completed_at = now()
  WHERE key = _key;

  RETURN jsonb_build_object(
    'replayed', false,
    'result_code', _code,
    'safe_result', _safe,
    'result', _result
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.wi_execute_idempotent(text, text, text, text, uuid, uuid, uuid, jsonb, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wi_execute_idempotent(text, text, text, text, uuid, uuid, uuid, jsonb, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.wi_peek_idempotent(_key text, _fingerprint text, _operation text, _scope_kind text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _row public.workspace_invitation_idempotency%ROWTYPE;
BEGIN
  IF _key IS NULL OR length(_key) < 16 THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED'; END IF;
  IF _fingerprint IS NULL OR length(_fingerprint) < 16 THEN RAISE EXCEPTION 'IDEMPOTENCY_FINGERPRINT_REQUIRED'; END IF;

  -- An expired row is no longer there (wi_execute_idempotent).
  SELECT * INTO _row FROM public.workspace_invitation_idempotency
  WHERE key = _key AND expires_at > now();
  IF _row.key IS NULL THEN
    RETURN jsonb_build_object('found', false, 'committed', false);
  END IF;

  IF _row.operation IS DISTINCT FROM _operation
     OR _row.scope_kind IS DISTINCT FROM _scope_kind
     OR _row.request_fingerprint IS DISTINCT FROM _fingerprint THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED';
  END IF;

  IF _row.result_state IS DISTINCT FROM 'committed' THEN
    RETURN jsonb_build_object('found', true, 'committed', false);
  END IF;

  RETURN jsonb_build_object(
    'found', true,
    'committed', true,
    'replayed', true,
    'result_code', coalesce(_row.result_code, 'COMMITTED'),
    'safe_result', coalesce(_row.safe_result, '{}'::jsonb)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.wi_peek_idempotent(text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wi_peek_idempotent(text, text, text, text) TO service_role;
