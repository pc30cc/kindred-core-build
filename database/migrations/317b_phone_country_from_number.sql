-- 317b — The country kept beside a verified phone is the number's own.
--
-- phone_verification_start and phone_verification_verify wrote 'IR' beside
-- every number, from the days when only Iranian numbers were taken. The
-- International edition takes any E.164 number, so a +90 or +1 number read as
-- Iran on the Super Admin's phone card.
--
--   phone_country_code(_phone): new. The country of an E.164 number by its
--     calling code, for the countries of COUNTRY_TABLE
--     (server/services/phoneVerification/phone.ts, whose countryOfE164 is the
--     same rule for what the server answers; a test holds the two together).
--     Any other number is 'ZZ', which ISO 3166 reserves for "unknown": the
--     column is NOT NULL. The server answers no country for it.
--   phone_verification_start, phone_verification_verify: the live text with
--     that country in place of 'IR', written again whenever the number itself
--     is (a second start with another number kept the first one's country).
--   user_phone_verifications.country_code: its default is 'ZZ', not 'IR'.
--
-- It writes data once: rows whose country is not their number's own get it
-- (one row per person who gave a number; a +98 row already reads 'IR').
--
-- Rollout: applied by hand on WebYar BEFORE the merge (CLAUDE.md,
-- Migrations), after a dry run inside BEGIN … ROLLBACK; by its migrator on
-- RESPOK, on push. The code running before it calls the two functions with
-- the same arguments and gets the same answers. The two stay SECURITY
-- DEFINER, search_path pinned, service_role only; the new one reads no table.
-- Re-runnable: a second run finds every row as it should be. It opens no
-- transaction of its own.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.phone_country_code(_phone text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public'
AS $function$
  SELECT coalesce(
    (SELECT c.code
       FROM (VALUES ('IR', '+98'), ('TR', '+90'), ('AE', '+971'), ('IQ', '+964'),
                    ('AF', '+93'), ('GB', '+44'), ('DE', '+49')) AS c(code, dial)
      WHERE starts_with(_phone, c.dial)
      ORDER BY length(c.dial) DESC
      LIMIT 1),
    'ZZ')
$function$;

REVOKE ALL ON FUNCTION public.phone_country_code(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.phone_country_code(text) TO service_role;

CREATE OR REPLACE FUNCTION public.phone_verification_start(_challenge_id uuid, _user_id uuid, _phone text, _purpose text, _code_digest text, _ttl_seconds integer, _created_by text, _created_by_admin_id uuid, _created_ip_hash text, _max_attempts integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _last timestamptz; _n int; _expires timestamptz;
BEGIN
  IF _code_digest IS NULL OR length(_code_digest) < 32 OR _code_digest = 'pending' THEN
    RETURN jsonb_build_object('error','phone_verification_unavailable');
  END IF;

  -- Serializes every concurrent start/resend for this user inside one tx.
  PERFORM pg_advisory_xact_lock(hashtextextended('pv:' || _user_id::text, 0));

  IF EXISTS (SELECT 1 FROM user_phone_verifications
              WHERE user_id = _user_id AND phone_verified_at IS NOT NULL) THEN
    RETURN jsonb_build_object('error','phone_already_verified');
  END IF;

  SELECT max(created_at) INTO _last FROM phone_verification_challenges
   WHERE user_id = _user_id AND created_at > now() - interval '10 minutes';
  IF _last IS NOT NULL AND _last > now() - interval '60 seconds' THEN
    RETURN jsonb_build_object('error','phone_resend_too_soon',
      'retryAfterSeconds', ceil(extract(epoch from (_last + interval '60 seconds' - now()))));
  END IF;

  SELECT count(*) INTO _n FROM phone_verification_challenges
   WHERE user_id = _user_id AND created_at > now() - interval '1 hour';
  IF _n >= 5 THEN RETURN jsonb_build_object('error','phone_rate_limited'); END IF;

  IF _created_by = 'admin' THEN
    SELECT count(*) INTO _n FROM phone_verification_challenges
     WHERE user_id = _user_id AND created_by = 'admin' AND created_at > now() - interval '1 hour';
    IF _n >= 5 THEN RETURN jsonb_build_object('error','phone_rate_limited'); END IF;
  END IF;

  SELECT count(*) INTO _n FROM phone_verification_challenges
   WHERE phone_e164 = _phone AND created_at > now() - interval '24 hours';
  IF _n >= 10 THEN RETURN jsonb_build_object('error','phone_rate_limited'); END IF;

  IF _created_ip_hash IS NOT NULL THEN
    SELECT count(*) INTO _n FROM phone_verification_challenges
     WHERE created_ip_hash = _created_ip_hash AND created_at > now() - interval '24 hours';
    IF _n >= 20 THEN RETURN jsonb_build_object('error','phone_rate_limited'); END IF;
  END IF;

  UPDATE phone_verification_challenges
     SET is_active = false, invalidated_at = now(), updated_at = now()
   WHERE user_id = _user_id AND is_active;

  _expires := now() + make_interval(secs => greatest(_ttl_seconds, 60));

  INSERT INTO phone_verification_challenges(
    id, user_id, phone_e164, purpose, code_digest, expires_at, max_attempts,
    created_by, created_by_admin_id, created_ip_hash)
  VALUES (_challenge_id, _user_id, _phone, _purpose, _code_digest, _expires,
          greatest(coalesce(_max_attempts,5),1),
          _created_by, _created_by_admin_id, _created_ip_hash);

  INSERT INTO user_phone_verifications(user_id, phone_e164, country_code)
  VALUES (_user_id, _phone, public.phone_country_code(_phone))
  ON CONFLICT (user_id) DO UPDATE
    SET phone_e164 = CASE WHEN user_phone_verifications.phone_verified_at IS NULL
                          THEN EXCLUDED.phone_e164 ELSE user_phone_verifications.phone_e164 END,
        country_code = CASE WHEN user_phone_verifications.phone_verified_at IS NULL
                          THEN EXCLUDED.country_code ELSE user_phone_verifications.country_code END,
        updated_at = now();

  RETURN jsonb_build_object('challengeId', _challenge_id,
                            'expiresAt', _expires,
                            'maxAttempts', greatest(coalesce(_max_attempts,5),1));
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('error','phone_resend_too_soon','retryAfterSeconds',60);
END $function$;

CREATE OR REPLACE FUNCTION public.phone_verification_verify(_challenge_id uuid, _user_id uuid, _candidate_digest text, _actor_user_id uuid DEFAULT NULL::uuid, _workspace_id uuid DEFAULT NULL::uuid, _purpose text DEFAULT 'widget_access'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE r phone_verification_challenges%ROWTYPE; _verified_at timestamptz; _left int;
BEGIN
  IF _candidate_digest IS NULL OR _candidate_digest !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('error','phone_code_invalid');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('pv:' || _user_id::text, 0));

  SELECT * INTO r FROM phone_verification_challenges
   WHERE id = _challenge_id AND user_id = _user_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','phone_challenge_not_found'); END IF;
  IF r.purpose IS DISTINCT FROM _purpose THEN
    RETURN jsonb_build_object('error','phone_challenge_not_found');
  END IF;
  IF r.consumed_at IS NOT NULL OR r.invalidated_at IS NOT NULL OR NOT r.is_active THEN
    RETURN jsonb_build_object('error','phone_challenge_not_found');
  END IF;
  IF r.delivery_status <> 'sent' THEN
    RETURN jsonb_build_object('error','phone_challenge_not_found');
  END IF;
  IF r.expires_at <= now() THEN
    UPDATE phone_verification_challenges
       SET is_active=false, invalidated_at=now(), updated_at=now() WHERE id = r.id;
    RETURN jsonb_build_object('error','phone_code_expired');
  END IF;
  IF r.attempt_count >= r.max_attempts THEN
    UPDATE phone_verification_challenges
       SET is_active=false, invalidated_at=now(), updated_at=now() WHERE id = r.id;
    RETURN jsonb_build_object('error','phone_attempts_exceeded');
  END IF;
  IF r.code_digest IS NULL OR r.code_digest !~ '^[0-9a-f]{64}$' THEN
    UPDATE phone_verification_challenges
       SET is_active=false, invalidated_at=now(), updated_at=now() WHERE id = r.id;
    RETURN jsonb_build_object('error','phone_code_invalid');
  END IF;

  -- Wrong code: burn one attempt, invalidate at the cap.
  IF r.code_digest <> _candidate_digest THEN
    UPDATE phone_verification_challenges
       SET attempt_count = attempt_count + 1,
           is_active = CASE WHEN attempt_count + 1 >= max_attempts THEN false ELSE true END,
           invalidated_at = CASE WHEN attempt_count + 1 >= max_attempts THEN now() ELSE invalidated_at END,
           updated_at = now()
     WHERE id = r.id
    RETURNING * INTO r;
    _left := greatest(r.max_attempts - r.attempt_count, 0);
    INSERT INTO audit_logs(action, entity_type, entity_id, user_id, workspace_id, new_value)
    VALUES ('phone_verification_code_failed','user_phone_verification', r.user_id,
            _actor_user_id, _workspace_id,
            jsonb_build_object('purpose', r.purpose,
                               'phone_masked', public.mask_phone_e164(r.phone_e164),
                               'attempts_left', _left,
                               'challenge_id', r.id));
    RETURN jsonb_build_object(
      'error', CASE WHEN _left = 0 THEN 'phone_attempts_exceeded' ELSE 'phone_code_invalid' END,
      'attemptsLeft', _left);
  END IF;

  -- Correct code: consume, verify the account, kill sibling challenges.
  UPDATE phone_verification_challenges
     SET consumed_at = now(), is_active = false, updated_at = now()
   WHERE id = r.id RETURNING * INTO r;

  UPDATE phone_verification_challenges
     SET is_active = false, invalidated_at = now(), updated_at = now()
   WHERE user_id = _user_id AND is_active;

  INSERT INTO user_phone_verifications(user_id, phone_e164, country_code,
      phone_verified_at, verification_method, last_verified_at)
  VALUES (_user_id, r.phone_e164, public.phone_country_code(r.phone_e164), now(), 'sms_otp', now())
  ON CONFLICT (user_id) DO UPDATE SET
      phone_e164 = EXCLUDED.phone_e164,
      country_code = EXCLUDED.country_code,
      phone_verified_at = COALESCE(user_phone_verifications.phone_verified_at, now()),
      verification_method = COALESCE(user_phone_verifications.verification_method, 'sms_otp'),
      verified_by_admin_id = CASE WHEN user_phone_verifications.phone_verified_at IS NULL
                                  THEN NULL ELSE user_phone_verifications.verified_by_admin_id END,
      manual_verification_reason = CASE WHEN user_phone_verifications.phone_verified_at IS NULL
                                  THEN NULL ELSE user_phone_verifications.manual_verification_reason END,
      last_verified_at = now(),
      updated_at = now()
  RETURNING phone_verified_at INTO _verified_at;

  -- Single canonical success event, same transaction as the state change.
  INSERT INTO audit_logs(action, entity_type, entity_id, user_id, workspace_id, new_value)
  VALUES ('phone_verification_succeeded','user_phone_verification', _user_id,
          _actor_user_id, _workspace_id,
          jsonb_build_object('purpose', r.purpose,
                             'verification_method','sms_otp',
                             'target_user_id', _user_id,
                             'phone_masked', public.mask_phone_e164(r.phone_e164),
                             'verified_at', _verified_at,
                             'challenge_id', r.id));

  RETURN jsonb_build_object('verifiedAt', _verified_at,
                            'phoneMasked', public.mask_phone_e164(r.phone_e164));
END $function$;

REVOKE ALL ON FUNCTION public.phone_verification_start(uuid, uuid, text, text, text, integer, text, uuid, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.phone_verification_start(uuid, uuid, text, text, text, integer, text, uuid, text, integer) TO service_role;
REVOKE ALL ON FUNCTION public.phone_verification_verify(uuid, uuid, text, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.phone_verification_verify(uuid, uuid, text, uuid, uuid, text) TO service_role;

ALTER TABLE public.user_phone_verifications ALTER COLUMN country_code SET DEFAULT 'ZZ';

UPDATE public.user_phone_verifications
   SET country_code = public.phone_country_code(phone_e164)
 WHERE country_code IS DISTINCT FROM public.phone_country_code(phone_e164);
