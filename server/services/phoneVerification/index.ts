/**
 * PHONE VERIFICATION SERVICE
 *
 * Reusable, purpose-driven OTP verification bound to a *user account*
 * (never to a workspace). A workspace is considered verified when its current
 * owner is verified — the status is always computed, never stored on the
 * workspace, so an ownership transfer takes effect immediately.
 *
 * Everything provider-related (vendor, template, sender, message id, raw
 * errors) stays inside the SMS service and the internal audit trail.
 */

import type { ServerConfig } from '../../config.js';
import { randomUUID } from 'node:crypto';
import { getServiceClient } from '../../supabase.js';
import { insertAuditLogRows } from '../auditLog.js';
import {
  getSmsVerificationDelivery,
  getSmsVerificationDeliveryState,
  isInternationalSmsVerificationActive,
  sendSmsVerification,
  type SmsRuntimeOptions,
} from '../sms/index.js';
import type { VerificationDeliveryChannel } from '../sms/types.js';
import { getPlatformEditionOrNull } from '../platformRegion.js';
import { smsVerificationAvailable } from '../../../shared/edition.js';
import {
  digestCode,
  generateOtpCode,
  hasPepper,
  hashIpForRateLimit,
  PhoneVerificationPepperMissing,
} from './crypto.js';
import {
  ANY_E164_COUNTRY,
  countryOfE164,
  maskE164,
  normalizeInternationalPhone,
  normalizePhoneToE164,
  toProviderFormat,
} from './phone.js';
import { PHONE_VERIFICATION_PURPOSES, type PhoneVerificationPurpose } from './policies.js';
import {
  CHALLENGE_TTL_SECONDS,
  MAX_ATTEMPTS,
  PhoneVerificationError,
  RESEND_COOLDOWN_SECONDS,
  isPhoneVerificationErrorCode,
  type PhoneChallengeResponse,
  type PhoneDeliveryStateResponse,
  type PhoneVerificationState,
  type PhoneVerificationStatusResponse,
} from './types.js';

export * from './types.js';
export * from './phone.js';
export * from './policies.js';
export { hasPepper } from './crypto.js';

function sb(config: ServerConfig) {
  return getServiceClient(config);
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/**
 * SMS phone verification is always on in the Iranian edition (Kavenegar,
 * SMS.ir; shared/edition.ts smsVerificationAvailable), and an unknown edition
 * behaves as before (on). In the International edition it is on only while
 * the Super Admin has Telnyx configured and enabled
 * (sms/index.ts isInternationalSmsVerificationActive); otherwise nothing is
 * required there, no gate blocks anyone, and no code is ever sent.
 */
export async function phoneVerificationEnabled(config: ServerConfig): Promise<boolean> {
  const edition = await getPlatformEditionOrNull(config);
  if (edition === null || smsVerificationAvailable(edition)) return true;
  return isInternationalSmsVerificationActive(config);
}

/** Reads `phone_verification_state` and shapes it into the internal state. */
export async function getPhoneVerificationState(
  config: ServerConfig,
  userId: string,
): Promise<PhoneVerificationState> {
  const { data, error } = await sb(config).rpc('phone_verification_state', { _user_id: userId });
  if (error) throw new PhoneVerificationError('phone_verification_unavailable', 500);
  const raw = asRecord(data);
  const method = str(raw.verificationMethod);
  const phone = str(raw.phone);
  return {
    userId,
    phone,
    phoneMasked: str(raw.phoneMasked),
    // The number's own; none for a country outside the table.
    country: countryOfE164(phone),
    verified: raw.verified === true,
    verifiedAt: str(raw.verifiedAt),
    verificationMethod: method === 'sms_otp' || method === 'admin_manual' ? method : null,
    verifiedByAdminId: str(raw.verifiedByAdminId),
    verifiedByAdminEmail: str(raw.verifiedByAdminEmail),
    manualVerificationReason: str(raw.manualVerificationReason),
    hasActiveChallenge: raw.hasActiveChallenge === true,
    activeChallengeId: str(raw.activeChallengeId),
    challengeExpiresInSeconds:
      typeof raw.challengeExpiresInSeconds === 'number' ? raw.challengeExpiresInSeconds : null,
    lastSentAt: str(raw.lastSentAt),
    lastCreatedAt: str(raw.lastCreatedAt),
    remainingAttempts: typeof raw.remainingAttempts === 'number' ? raw.remainingAttempts : null,
  };
}

export interface PurposeContext {
  workspaceId: string;
  /** Resolved from the workspace row — never from client input. */
  subjectUserId: string;
  /** True when the caller is the subject and may run the verification flow. */
  actorIsSubject: boolean;
  actorIsMember: boolean;
}

/**
 * Resolves the verification subject for a purpose from real workspace data.
 * Throws `phone_verification_not_allowed` when the actor is not a member.
 */
export async function resolvePurposeContext(
  config: ServerConfig,
  input: {
    purpose: PhoneVerificationPurpose;
    actorUserId: string;
    workspaceId?: string | null;
    workspaceSlug?: string | null;
  },
): Promise<PurposeContext> {
  const spec = PHONE_VERIFICATION_PURPOSES[input.purpose];
  if (spec.scope !== 'workspace') throw new PhoneVerificationError('phone_verification_not_allowed', 403);

  const client = sb(config);
  const query = client.from('workspaces').select('id, owner_id');
  const { data: workspace, error } = input.workspaceId
    ? await query.eq('id', input.workspaceId).maybeSingle()
    : await query.eq('slug', String(input.workspaceSlug ?? '')).maybeSingle();
  if (error) throw new PhoneVerificationError('phone_verification_unavailable', 500);
  if (!workspace) throw new PhoneVerificationError('phone_verification_not_allowed', 403);

  const workspaceId = String((workspace as { id: string }).id);
  const ownerId = String((workspace as { owner_id: string }).owner_id ?? '');

  const { data: isMember, error: memberError } = await client.rpc('is_workspace_member', {
    _workspace_id: workspaceId,
    _user_id: input.actorUserId,
  });
  if (memberError) throw new PhoneVerificationError('phone_verification_unavailable', 500);
  if (isMember !== true) throw new PhoneVerificationError('phone_verification_not_allowed', 403);

  return {
    workspaceId,
    subjectUserId: ownerId,
    actorIsSubject: ownerId !== '' && ownerId === input.actorUserId,
    actorIsMember: true,
  };
}

function resendAfterSeconds(lastCreatedAt: string | null): number {
  if (!lastCreatedAt) return 0;
  const elapsed = (Date.now() - new Date(lastCreatedAt).getTime()) / 1000;
  return Math.max(0, Math.ceil(RESEND_COOLDOWN_SECONDS - elapsed));
}

/** User-facing status. A non-owner never sees the owner's phone. */
export async function getStatusForActor(
  config: ServerConfig,
  input: { purpose: PhoneVerificationPurpose; actorUserId: string; workspaceId?: string; workspaceSlug?: string },
): Promise<PhoneVerificationStatusResponse & { workspaceId: string }> {
  const ctx = await resolvePurposeContext(config, input);
  if (!(await phoneVerificationEnabled(config))) {
    // International edition: not required, nothing to verify.
    return { workspaceId: ctx.workspaceId, required: false, satisfied: true, canVerify: false };
  }
  const state = await getPhoneVerificationState(config, ctx.subjectUserId);

  if (!ctx.actorIsSubject) {
    return {
      workspaceId: ctx.workspaceId,
      required: true,
      satisfied: state.verified,
      canVerify: false,
      phoneSet: false,
    };
  }
  if (state.verified) {
    return {
      workspaceId: ctx.workspaceId,
      required: true,
      satisfied: true,
      canVerify: false,
      phoneSet: state.phone !== null,
      phoneMasked: state.phoneMasked,
      verifiedAt: state.verifiedAt,
    };
  }
  return {
    workspaceId: ctx.workspaceId,
    required: true,
    satisfied: false,
    canVerify: true,
    phoneSet: state.phone !== null,
    phoneMasked: state.phoneMasked,
    // International: any E.164 number (pseudo-country ZZ, delivered by Telnyx).
    allowedCountries: (await getPlatformEditionOrNull(config)) === 'international' ? [ANY_E164_COUNTRY] : ['IR'],
    resendAfterSeconds: resendAfterSeconds(state.lastCreatedAt),
    // Resume: the OTP survives a page reload because the active challenge is
    // rehydrated from the database, never from client storage.
    hasActiveChallenge: state.hasActiveChallenge,
    activeChallengeId: state.hasActiveChallenge ? state.activeChallengeId : null,
    challengeExpiresInSeconds: state.hasActiveChallenge ? state.challengeExpiresInSeconds : null,
    remainingAttempts: state.hasActiveChallenge ? state.remainingAttempts : null,
    delivery: await getSmsVerificationDelivery(config),
  };
}

async function audit(
  config: ServerConfig,
  entry: {
    action: string;
    userId: string | null;
    targetUserId: string;
    workspaceId?: string | null;
    details: Record<string, unknown>;
  },
): Promise<boolean> {
  // Audit rows are internal. They never carry a raw code, a digest, a full
  // phone number or a provider credential.
  const row: {
    action: string;
    entity_type: string;
    entity_id: string;
    user_id: string | null;
    workspace_id: string | null;
    new_value: Record<string, unknown>;
  } = {
    action: entry.action,
    entity_type: 'user_phone_verification',
    entity_id: entry.targetUserId,
    user_id: entry.userId,
    workspace_id: entry.workspaceId ?? null,
    new_value: entry.details,
  };
  const { error } = await insertAuditLogRows(config, sb(config), row);
  if (error) {
    // Sanitized server-side log only: no phone, no code, no provider payload.
    console.error('[phoneVerification] audit insert failed', {
      action: entry.action,
      targetUserId: entry.targetUserId,
    });
    return false;
  }
  return true;
}

export interface IssueChallengeInput {
  purpose: PhoneVerificationPurpose;
  subjectUserId: string;
  phoneE164: string;
  createdBy: 'user' | 'admin';
  actorUserId: string | null;
  adminUserId?: string | null;
  clientIp?: string | null;
  workspaceId?: string | null;
  smsOptions?: SmsRuntimeOptions;
  /** 'call' reads the code out in a voice call. Omitted: the provider's default. */
  channel?: VerificationDeliveryChannel;
}

/**
 * Atomically replaces any active challenge, then sends the code through the
 * *currently active* platform provider. A failed send leaves no usable
 * challenge behind.
 */
export async function issueChallenge(
  config: ServerConfig,
  input: IssueChallengeInput,
): Promise<PhoneChallengeResponse> {
  if (!hasPepper()) {
    throw new PhoneVerificationError('phone_verification_unavailable', 503, undefined, {
      detail: 'pepper_missing',
    });
  }
  if (!(await phoneVerificationEnabled(config))) {
    // International edition: no SMS vendor, so no code is ever sent.
    throw new PhoneVerificationError('phone_verification_unavailable', 503);
  }
  // Refused before a challenge is minted, so asking for a call the provider
  // cannot make never spends a resend.
  if (input.channel === 'call' && !(await getSmsVerificationDelivery(config, input.smsOptions ?? {})).voiceCall) {
    throw new PhoneVerificationError('phone_call_unavailable', 400);
  }

  const client = sb(config);
  let ipHash: string | null = null;
  try {
    ipHash = hashIpForRateLimit(input.clientIp ?? null);
  } catch (err) {
    if (err instanceof PhoneVerificationPepperMissing) {
      throw new PhoneVerificationError('phone_verification_unavailable', 503, undefined, {
        detail: 'pepper_missing',
      });
    }
    throw err;
  }

  // The challenge id and the final digest are computed *before* the insert, so
  // a challenge is never persisted with a guessable or placeholder digest.
  const challengeId = randomUUID();
  const code = generateOtpCode();
  const codeDigest = digestCode({
    challengeId,
    userId: input.subjectUserId,
    phoneE164: input.phoneE164,
    code,
  });

  const { data, error } = await client.rpc('phone_verification_start', {
    _challenge_id: challengeId,
    _user_id: input.subjectUserId,
    _phone: input.phoneE164,
    _purpose: input.purpose,
    _code_digest: codeDigest,
    _ttl_seconds: CHALLENGE_TTL_SECONDS,
    _created_by: input.createdBy,
    _created_by_admin_id: input.adminUserId ?? null,
    _created_ip_hash: ipHash,
    _max_attempts: MAX_ATTEMPTS,
  });
  if (error) {
    throw new PhoneVerificationError('phone_verification_unavailable', 500, undefined, {
      detail: 'database_error',
    });
  }

  const result = asRecord(data);
  const errCode = str(result.error);
  if (errCode) {
    const code2 = isPhoneVerificationErrorCode(errCode) ? errCode : 'phone_rate_limited';
    const retry = typeof result.retryAfterSeconds === 'number' ? result.retryAfterSeconds : undefined;
    const status =
      code2 === 'phone_already_verified' ? 409
      : code2 === 'phone_verification_unavailable' ? 503
      : 429;
    throw new PhoneVerificationError(code2, status, retry);
  }
  if (str(result.challengeId) !== challengeId) {
    throw new PhoneVerificationError('phone_verification_unavailable', 500, undefined, {
      detail: 'database_error',
    });
  }

  const isAdminResend = input.createdBy === 'admin';

  if (isAdminResend) {
    // Durable "requested" trail before the external send, so a resend can
    // never happen without a record even if the finalize step later fails.
    const { data: requestAuditData, error: requestAuditError } = await client.rpc(
      'phone_verification_admin_resend_requested',
      {
        _challenge_id: challengeId,
        _user_id: input.subjectUserId,
        _admin_id: input.adminUserId ?? input.actorUserId,
        _phone_masked: maskE164(input.phoneE164),
      },
    );
    // Fail-closed: no SMS is sent — and no provider is initialized — unless
    // the requested-audit row is committed.
    if (requestAuditError || asRecord(requestAuditData).ok !== true) {
      const { error: invalidateError } = await client.rpc('phone_verification_invalidate', {
        _challenge_id: challengeId,
      });
      if (invalidateError) {
        console.error(
          '[phoneVerification] failed to invalidate challenge after resend audit failure',
          { challengeId, targetUserId: input.subjectUserId },
        );
      }
      throw new PhoneVerificationError('phone_verification_unavailable', 500, undefined, {
        detail: 'audit_write_failed',
      });
    }
  } else {
    await audit(config, {
      action: 'phone_verification_started',
      userId: input.actorUserId,
      targetUserId: input.subjectUserId,
      workspaceId: input.workspaceId,
      details: {
        purpose: input.purpose,
        created_by: input.createdBy,
        phone_masked: maskE164(input.phoneE164),
        channel: input.channel ?? 'default',
      },
    });
  }

  const sent = await sendSmsVerification(
    config,
    {
      to: toProviderFormat(input.phoneE164),
      code,
      ttlSeconds: CHALLENGE_TTL_SECONDS,
      ...(input.channel ? { channel: input.channel } : {}),
    },
    input.smsOptions ?? {},
  );
  const channel: VerificationDeliveryChannel = sent.channel ?? input.channel ?? 'sms';

  if (isAdminResend) {
    // Finalize transaction: delivery state and the canonical admin audit are
    // written together. If it fails, the OTP is invalidated and the admin gets
    // an error — never a silent success.
    const { data: finData, error: finError } = await client.rpc(
      'phone_verification_finalize_admin_resend',
      {
        _challenge_id: challengeId,
        _admin_id: input.adminUserId ?? input.actorUserId,
        _sent: sent.success,
        _provider_name: sent.provider,
        _provider_message_id: sent.messageId ?? null,
        _error_code: sent.errorCode ?? null,
      },
    );
    const finRow = asRecord(finData);
    // A failed provider send is finalized as `ok:false` by design; only a
    // transport/RPC error or an unexpected shape is a bookkeeping failure.
    const finalizeFailed =
      Boolean(finError) || str(finRow.error) !== null || (sent.success && finRow.ok !== true);
    if (finalizeFailed) {
      const { data: invalidateData, error: invalidateError } = await client.rpc(
        'phone_verification_invalidate',
        { _challenge_id: challengeId },
      );
      if (invalidateError || asRecord(invalidateData).ok !== true) {
        console.error('[phoneVerification] admin resend finalize and invalidation failed', {
          challengeId,
          targetUserId: input.subjectUserId,
        });
      }
      throw new PhoneVerificationError('phone_verification_unavailable', 500, undefined, {
        detail: 'delivery_bookkeeping_failed',
      });
    }
    if (!sent.success) {
      // The provider was reached and refused. `sent.errorCode` is the closed
      // SmsErrorCode union (sms_template_not_found, sms_auth_failed, ...) —
      // the one thing that actually tells an operator what to fix.
      throw new PhoneVerificationError('phone_verification_unavailable', 502, undefined, {
        detail: 'provider_rejected',
        ...(sent.errorCode ? { providerErrorCode: sent.errorCode } : {}),
      });
    }
    return {
      success: true,
      challengeId,
      phoneMasked: maskE164(input.phoneE164) ?? '',
      expiresInSeconds: CHALLENGE_TTL_SECONDS,
      resendAfterSeconds: RESEND_COOLDOWN_SECONDS,
      channel,
    };
  }

  const { data: markData, error: markError } = await client.rpc('phone_verification_mark_delivery', {
    _challenge_id: challengeId,
    _sent: sent.success,
    _provider_name: sent.provider,
    _provider_message_id: sent.messageId ?? null,
  });
  const markOk = !markError && asRecord(markData).ok === true;

  await audit(config, {
    action: sent.success ? 'phone_verification_sent' : 'phone_verification_delivery_failed',
    userId: input.actorUserId,
    targetUserId: input.subjectUserId,
    workspaceId: input.workspaceId,
    details: {
      purpose: input.purpose,
      phone_masked: maskE164(input.phoneE164),
      delivery_state_recorded: markOk,
      // Internal-only fields; never surfaced in any user or admin response.
      provider: sent.provider,
      error_code: sent.errorCode ?? null,
      channel,
    },
  });

  if (!sent.success) {
    throw new PhoneVerificationError('phone_verification_unavailable', 502, undefined, {
      detail: 'provider_rejected',
      ...(sent.errorCode ? { providerErrorCode: sent.errorCode } : {}),
    });
  }

  // Provider accepted the message but we could not record it: the OTP must not
  // stay usable, and the caller must not be told the send succeeded.
  if (!markOk) {
    console.error('[phoneVerification] delivery bookkeeping failed; challenge invalidated', {
      targetUserId: input.subjectUserId,
    });
    await client.rpc('phone_verification_invalidate', { _challenge_id: challengeId });
    await audit(config, {
      action: 'phone_verification_delivery_state_failed',
      userId: input.actorUserId,
      targetUserId: input.subjectUserId,
      workspaceId: input.workspaceId,
      details: { purpose: input.purpose, phone_masked: maskE164(input.phoneE164) },
    });
    throw new PhoneVerificationError('phone_verification_unavailable', 500, undefined, {
      detail: 'delivery_bookkeeping_failed',
    });
  }

  return {
    success: true,
    challengeId,
    phoneMasked: maskE164(input.phoneE164) ?? '',
    expiresInSeconds: CHALLENGE_TTL_SECONDS,
    resendAfterSeconds: RESEND_COOLDOWN_SECONDS,
    channel,
  };
}

/** Validates and normalizes the phone, then issues a challenge. */
export async function startVerification(
  config: ServerConfig,
  input: {
    purpose: PhoneVerificationPurpose;
    actorUserId: string;
    workspaceId?: string;
    workspaceSlug?: string;
    phone: unknown;
    country: unknown;
    clientIp?: string | null;
    smsOptions?: SmsRuntimeOptions;
  },
): Promise<PhoneChallengeResponse> {
  const ctx = await resolvePurposeContext(config, input);
  if (!ctx.actorIsSubject) throw new PhoneVerificationError('phone_verification_not_allowed', 403);

  const state = await getPhoneVerificationState(config, ctx.subjectUserId);
  if (state.verified) throw new PhoneVerificationError('phone_already_verified', 409);

  // The International edition's field takes the whole international number
  // (pseudo-country `ZZ`); everywhere else `ZZ` stays an unsupported country.
  const normalized =
    input.country === ANY_E164_COUNTRY && (await getPlatformEditionOrNull(config)) === 'international'
      ? normalizeInternationalPhone(input.phone)
      : normalizePhoneToE164(input.phone, input.country);
  if (normalized.ok !== true) throw new PhoneVerificationError(normalized.reason, 400);

  return issueChallenge(config, {
    purpose: input.purpose,
    subjectUserId: ctx.subjectUserId,
    phoneE164: normalized.e164,
    createdBy: 'user',
    actorUserId: input.actorUserId,
    clientIp: input.clientIp ?? null,
    workspaceId: ctx.workspaceId,
    ...(input.smsOptions ? { smsOptions: input.smsOptions } : {}),
  });
}

/** Resend always mints a fresh code and invalidates the previous challenge. */
export async function resendVerification(
  config: ServerConfig,
  input: {
    purpose: PhoneVerificationPurpose;
    actorUserId: string;
    workspaceId?: string;
    workspaceSlug?: string;
    clientIp?: string | null;
    smsOptions?: SmsRuntimeOptions;
    /** "Call me instead" / "Send SMS instead". Omitted: the provider's default. */
    channel?: VerificationDeliveryChannel;
  },
): Promise<PhoneChallengeResponse> {
  const ctx = await resolvePurposeContext(config, input);
  if (!ctx.actorIsSubject) throw new PhoneVerificationError('phone_verification_not_allowed', 403);

  const state = await getPhoneVerificationState(config, ctx.subjectUserId);
  if (state.verified) throw new PhoneVerificationError('phone_already_verified', 409);
  if (!state.phone) throw new PhoneVerificationError('phone_invalid', 400);

  return issueChallenge(config, {
    purpose: input.purpose,
    subjectUserId: ctx.subjectUserId,
    phoneE164: state.phone,
    createdBy: 'user',
    actorUserId: input.actorUserId,
    clientIp: input.clientIp ?? null,
    workspaceId: ctx.workspaceId,
    ...(input.smsOptions ? { smsOptions: input.smsOptions } : {}),
    ...(input.channel ? { channel: input.channel } : {}),
  });
}

/**
 * What the provider reports about the code of the subject's challenge, so
 * the screen can say "the SMS could not be delivered — get a call" instead
 * of leaving the user waiting. Only the subject may ask, only about their
 * own challenge; no vendor, message id or number is returned.
 */
export async function getDeliveryState(
  config: ServerConfig,
  input: {
    purpose: PhoneVerificationPurpose;
    actorUserId: string;
    workspaceId?: string;
    workspaceSlug?: string;
    challengeId: string;
    smsOptions?: SmsRuntimeOptions;
  },
): Promise<PhoneDeliveryStateResponse> {
  const ctx = await resolvePurposeContext(config, input);
  if (!ctx.actorIsSubject) throw new PhoneVerificationError('phone_verification_not_allowed', 403);

  const { data, error } = await sb(config)
    .from('phone_verification_challenges')
    .select('provider_name, provider_message_id, delivery_status, is_active')
    .eq('id', input.challengeId)
    .eq('user_id', ctx.subjectUserId)
    .maybeSingle();
  if (error) throw new PhoneVerificationError('phone_verification_unavailable', 500);
  if (!data) throw new PhoneVerificationError('phone_challenge_not_found', 404);
  const row = asRecord(data);
  if (row.delivery_status === 'failed') return { state: 'failed' };
  if (row.is_active !== true) return { state: 'unknown' };
  return {
    state: await getSmsVerificationDeliveryState(
      config,
      { providerName: str(row.provider_name), messageId: str(row.provider_message_id) },
      input.smsOptions ?? {},
    ),
  };
}

export interface CheckResult {
  success: true;
  verified: true;
  phoneMasked: string | null;
  verifiedAt: string | null;
}

/**
 * Single atomic database transition: the candidate HMAC is computed here (the
 * pepper and the raw code never leave the server process), and the database
 * re-validates the challenge, burns the attempt, consumes it and writes the
 * canonical success audit inside one locked transaction. A cancelled, expired,
 * failed-delivery or already-consumed challenge can never verify an account.
 */
export async function checkVerification(
  config: ServerConfig,
  input: {
    purpose: PhoneVerificationPurpose;
    actorUserId: string;
    workspaceId?: string;
    workspaceSlug?: string;
    challengeId: string;
    code: string;
  },
): Promise<CheckResult> {
  if (!hasPepper()) {
    throw new PhoneVerificationError('phone_verification_unavailable', 503, undefined, {
      detail: 'pepper_missing',
    });
  }
  const ctx = await resolvePurposeContext(config, input);
  if (!ctx.actorIsSubject) throw new PhoneVerificationError('phone_verification_not_allowed', 403);

  const client = sb(config);
  // The stored number is read from the subject's verification state, never
  // from the request body.
  const state = await getPhoneVerificationState(config, ctx.subjectUserId);
  if (state.verified) throw new PhoneVerificationError('phone_already_verified', 409);
  if (!state.phone) throw new PhoneVerificationError('phone_challenge_not_found', 400);

  const candidate = digestCode({
    challengeId: input.challengeId,
    userId: ctx.subjectUserId,
    phoneE164: state.phone,
    code: String(input.code ?? ''),
  });

  const { data, error } = await client.rpc('phone_verification_verify', {
    _challenge_id: input.challengeId,
    _user_id: ctx.subjectUserId,
    _candidate_digest: candidate,
    _actor_user_id: input.actorUserId,
    _workspace_id: ctx.workspaceId,
    _purpose: input.purpose,
  });
  if (error) throw new PhoneVerificationError('phone_verification_unavailable', 500);

  const row = asRecord(data);
  const errCode = str(row.error);
  if (errCode) {
    throw new PhoneVerificationError(
      isPhoneVerificationErrorCode(errCode) ? errCode : 'phone_challenge_not_found',
      400,
    );
  }

  // The success audit is written inside the verification transaction — the
  // server never adds a second success event here.
  return {
    success: true,
    verified: true,
    phoneMasked: str(row.phoneMasked) ?? maskE164(state.phone),
    verifiedAt: str(row.verifiedAt),
  };
}

/** True when the purpose requirement is satisfied for this workspace. */
export async function cancelVerification(
  config: ServerConfig,
  input: {
    purpose: PhoneVerificationPurpose;
    actorUserId: string;
    workspaceId?: string;
    workspaceSlug?: string;
    challengeId?: string | null;
  },
): Promise<{ success: true; cancelled: number }> {
  const ctx = await resolvePurposeContext(config, input);
  if (!ctx.actorIsSubject) throw new PhoneVerificationError('phone_verification_not_allowed', 403);

  const state = await getPhoneVerificationState(config, ctx.subjectUserId);
  if (state.verified) throw new PhoneVerificationError('phone_already_verified', 409);

  const { data, error } = await sb(config).rpc('phone_verification_cancel', {
    _user_id: ctx.subjectUserId,
    _challenge_id: input.challengeId ?? null,
    _actor_user_id: input.actorUserId,
    _workspace_id: ctx.workspaceId,
    _purpose: input.purpose,
  });
  if (error) throw new PhoneVerificationError('phone_verification_unavailable', 500);

  const row = asRecord(data);
  const cancelled = typeof row.cancelled === 'number' ? row.cancelled : 0;

  // The cancellation audit is written inside the cancel transaction.
  return { success: true, cancelled };
}

/** True when the purpose requirement is satisfied for this workspace. */
export async function isPhoneVerificationSatisfied(
  config: ServerConfig,
  input: { purpose: PhoneVerificationPurpose; workspaceId: string },
): Promise<boolean> {
  // International edition: SMS verification does not exist, so it never gates.
  if (!(await phoneVerificationEnabled(config))) return true;
  const { data, error } = await sb(config).rpc('workspace_owner_phone_verified', {
    _workspace_id: input.workspaceId,
  });
  if (error) return false; // fail closed
  return data === true;
}

/**
 * Reusable backend guard. Throws `phone_verification_required` when the
 * workspace owner has not verified their phone.
 */
export async function assertPhoneVerificationSatisfied(
  config: ServerConfig,
  input: { actorUserId: string; purpose: PhoneVerificationPurpose; workspaceId: string },
): Promise<void> {
  const ok = await isPhoneVerificationSatisfied(config, input);
  if (!ok) throw new PhoneVerificationError('phone_verification_required', 403);
}