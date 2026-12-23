/**
 * AUTH EMAIL ROUTES — sends auth-related emails through configured provider
 * Uses auth_verify_tokens and auth_reset_tokens tables. First-party as of
 * the auth migration: `verify-email`/`reset-password` write directly to
 * `public.user_credentials` (Argon2id password hash, email_verified_at) —
 * `sb.auth.admin.updateUserById` / `auth.users` are not touched here.
 */

import { Router, type Request, type Response } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import { issueRecoveryEmail, issueVerificationEmail } from '../services/auth-email.js';
import { findIdentityByEmail, findIdentityById } from '../services/auth/identity.js';
import { takeEmailQuota } from '../services/email/sendQuota.js';
import { runInBackground } from '../services/jobs/background.js';
import { hashPassword, InvalidPasswordError } from '../services/auth/password.js';
import { forgetLoginFailures, logSecurityEvent } from '../middleware/security.js';
import { requireUser } from '../lib/workspaceAuth.js';
import {
  startEmailVerificationOtp,
  resendEmailVerificationOtp,
  confirmEmailVerificationOtp,
  EmailOtpUnavailableError,
  EmailOtpRateLimitedError,
} from '../services/auth/emailOtp.js';
import { getClientIp } from '../utils/clientIp.js';
import { disconnectMember } from '../services/realtime/memberConnections.js';


export const authEmailRouter = Router();

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function getErrorMessage(error: unknown, fallback: string = 'Internal error'): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  if (typeof error === 'string' && error.trim()) return error;
  return fallback;
}

function handleRouteError(res: Response, scope: string, error: unknown) {
  const message = getErrorMessage(error);
  console.error(scope, message, error);
  return res.status(500).json({ error: message });
}

/**
 * How often one account may be mailed a link of one kind from the public
 * forms: once a minute, five times an hour. Counted per account (the
 * recipient), not per caller, so a botnet cannot mail-bomb a person from
 * many addresses; the IP limit in front of this router still applies.
 */
const AUTH_LINK_COOLDOWN_SECONDS = 60;
const AUTH_LINKS_PER_HOUR = 5;

async function mayMailAuthLink(config: ServerConfig, kind: 'reset' | 'verify', userId: string): Promise<boolean> {
  const cooldown = await takeEmailQuota(config, {
    scope: `auth_${kind}_cooldown`, key: userId, windowSeconds: AUTH_LINK_COOLDOWN_SECONDS, max: 1,
  });
  if (!cooldown.allowed) return false;
  const hourly = await takeEmailQuota(config, {
    scope: `auth_${kind}_hour`, key: userId, windowSeconds: 3600, max: AUTH_LINKS_PER_HOUR,
  });
  return hourly.allowed;
}

/** The server config the app puts on every request. */
function configOf(req: Request): ServerConfig {
  return (req as Request & { serverConfig: ServerConfig }).serverConfig;
}

/**
 * The public reset and verification forms: every request that names an
 * address gets the same answer at once, `{ success: true }`, and whatever
 * the address leads to happens afterwards (jobs/background.ts). The answer
 * used to come after the lookup, the token and the provider's round trip for
 * a known address and at once for an unknown one, and its time told which
 * was which; the verification form also answered `already_confirmed` for a
 * verified account. In the background: nothing for an unknown address, a
 * disabled account, an already verified one (verification) or one over its
 * per-account limit; otherwise the link, through the outbox's
 * sendEmailWithRetry (services/auth-email.ts).
 */
function publicAuthLinkRoute(kind: 'reset' | 'verify') {
  return async (req: Request, res: Response) => {
    const config = configOf(req);
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!email || email.length > 254) return res.status(400).json({ error: 'email is required' });
    const locale = typeof body.locale === 'string' && /^[a-zA-Z-]{2,10}$/.test(body.locale) ? body.locale : 'en';
    const ipAddress = getClientIp(req) || null;

    res.json({ success: true });

    runInBackground(`auth-email:${kind}`, async () => {
      const identity = await findIdentityByEmail(config, email);
      if (!identity || identity.status === 'disabled') return;
      if (kind === 'verify' && identity.emailVerifiedAt) return;
      if (!(await mayMailAuthLink(config, kind, identity.id))) return;
      const options = {
        userId: identity.id,
        email: identity.email || email,
        fullName: identity.fullName,
        locale,
      };
      const result = kind === 'reset'
        ? await issueRecoveryEmail(config, options)
        : await issueVerificationEmail(config, { ...options, ipAddress });
      if (!result.success) console.error(`[auth-email] ${kind} link not sent:`, result.error);
    });
  };
}

/**
 * POST /api/auth-email/send-verification
 * A verification link for the account with this address, when there is one
 * that still needs it. Always `{ success: true }` (publicAuthLinkRoute).
 */
authEmailRouter.post('/send-verification', publicAuthLinkRoute('verify'));

/**
 * POST /api/auth-email/verify-email
 * Verify token and confirm user's email.
 *
 * Redemption is ATOMIC: `redeem_email_verify_token` (service_role-only,
 * database/migrations/030_atomic_auth_token_redemption.sql) claims the
 * token with a single conditional UPDATE ... WHERE used_at IS NULL ...
 * RETURNING and writes user_credentials.email_verified_at in the same
 * function call, so two simultaneous requests for the same raw token can
 * never both succeed — the old SELECT-then-UPDATE shape here let both
 * requests pass the "is it unused" check before either write landed.
 */
authEmailRouter.post('/verify-email', async (req, res) => {
  try {
    const config = configOf(req);
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';

    if (!token) return res.status(400).json({ error: 'token is required' });

    const tokenHash = hashToken(token);
    const sb = getServiceClient(config);

    const { data, error } = await sb.rpc('redeem_email_verify_token', { _token_hash: tokenHash });
    if (error) {
      console.error('[auth-email] redeem_email_verify_token error:', error);
      return res.status(500).json({ error: 'Failed to confirm email' });
    }

    const redeemed = Array.isArray(data) ? data[0] : data;
    if (!redeemed?.redeemed_user_id) {
      // A verification URL may be opened twice by browser prefetch/link
      // scanners or by a user refreshing the success page. Treat the same
      // already-consumed token as an idempotent success when it belongs to
      // an identity that is now verified; invalid, expired, revoked, or
      // never-issued tokens still fail closed.
      const { data: consumed } = await sb
        .from('auth_verify_tokens')
        .select('user_id, email, used_at, revoked_at, expires_at')
        .eq('token_hash', tokenHash)
        .maybeSingle();
      if (consumed?.used_at && !consumed.revoked_at) {
        const identity = await findIdentityById(config, consumed.user_id);
        if (identity?.emailVerifiedAt) {
          return res.json({ success: true, email: consumed.email, already_verified: true });
        }
      }
      return res.status(400).json({ error: 'Invalid or expired token' });
    }

    return res.json({ success: true, email: redeemed.redeemed_email });
  } catch (err) {
    return handleRouteError(res, '[auth-email] verify-email error:', err);
  }
});

/**
 * POST /api/auth-email/send-reset
 * A password reset link for the account with this address, when there is
 * one. Always `{ success: true }` (publicAuthLinkRoute).
 */
authEmailRouter.post('/send-reset', publicAuthLinkRoute('reset'));

/**
 * POST /api/auth-email/reset-password
 * Validate reset token and update user's password.
 *
 * Redemption is ATOMIC: `redeem_password_reset_token` (service_role-only,
 * database/migrations/030_atomic_auth_token_redemption.sql) claims the
 * token, writes the new hash, and revokes every existing session for that
 * user — all inside one function call/transaction — so two simultaneous
 * requests for the same raw token can never both succeed, and a failure
 * partway through can never leave the token "used" with no password
 * change or a password change with the old sessions still live. Identity
 * comes ONLY from the token row the function itself claims; this route
 * never passes a client-supplied user id into it.
 */
authEmailRouter.post('/reset-password', async (req, res) => {
  try {
    const config = configOf(req);
    const { token, newPassword } = req.body;

    if (!token || !newPassword) {
      return res.status(400).json({ error: 'token and newPassword are required' });
    }

    let passwordHash: string;
    try {
      passwordHash = await hashPassword(newPassword);
    } catch (err) {
      if (err instanceof InvalidPasswordError) {
        return res.status(400).json({ error: err.message });
      }
      throw err;
    }

    const tokenHash = hashToken(token);
    const sb = getServiceClient(config);

    const { data, error } = await sb.rpc('redeem_password_reset_token', {
      _token_hash: tokenHash,
      _new_password_hash: passwordHash,
    });
    if (error) {
      console.error('[auth-email] redeem_password_reset_token error:', error);
      return res.status(500).json({ error: 'Failed to reset password' });
    }

    const redeemed = Array.isArray(data) ? data[0] : data;
    if (!redeemed?.redeemed_user_id) {
      return res.status(400).json({ error: 'Invalid or expired token' });
    }

    void disconnectMember(config, redeemed.redeemed_user_id);
    // The new password works at once, also where the old one was mistyped.
    forgetLoginFailures(redeemed.redeemed_email);

    await logSecurityEvent(req, 'password_changed', 'info', {
      userId: redeemed.redeemed_user_id,
      revokedCount: redeemed.redeemed_sessions_revoked ?? 0,
    });

    return res.json({ success: true });
  } catch (err) {
    return handleRouteError(res, '[auth-email] reset-password error:', err);
  }
});

/**
 * POST /api/auth-email/resend-verification
 * The same as /send-verification (it used to answer `already_confirmed` for
 * a verified account, which told anyone that the account existed).
 */
authEmailRouter.post('/resend-verification', publicAuthLinkRoute('verify'));

// ═══════════════════════════════════════════════════════════════════════
// SIGNUP EMAIL OTP — the code-based alternative to the verification LINK.
//
// Available only to a SIGNED-IN caller acting on their own identity: the
// account always exists by the time a code is requested (/api/auth/signup
// creates it and the client signs in immediately), and the underlying
// Generic Verification Core binds `signup_email` to `subjectKind: 'user'`
// + `requiresAuth`. All cooldown / rate-limit / attempt-count / atomic
// redemption behaviour comes from that core — nothing is reimplemented
// here. Everything runs in this Express server; no edge function.
// ═══════════════════════════════════════════════════════════════════════

const otpStartSchema = z.object({ locale: z.string().trim().min(2).max(10).optional() });
const otpResendSchema = z.object({
  handle: z.string().trim().min(1).max(200),
  locale: z.string().trim().min(2).max(10).optional(),
});
const otpVerifySchema = z.object({
  handle: z.string().trim().min(1).max(200),
  code: z.string().trim().min(4).max(10),
  requestId: z.string().trim().min(1).max(200).optional(),
});

async function otpCaller(req: Request, res: Response) {
  const config = configOf(req);
  const userId = await requireUser(req, res);
  if (!userId) return null;
  const identity = await findIdentityById(config, userId);
  if (!identity?.email) {
    res.status(400).json({ error: 'no_email_on_account' });
    return null;
  }
  return { config, userId, identity };
}

function otpFailure(res: Response, err: unknown) {
  if (err instanceof EmailOtpUnavailableError) {
    return res.status(503).json({ error: 'otp_unavailable' });
  }
  if (err instanceof EmailOtpRateLimitedError) {
    return res.status(429).json({ error: 'too_many_requests' });
  }
  console.error('[auth-email] OTP error:', err);
  return res.status(500).json({ error: 'internal_error' });
}

/** POST /api/auth-email/otp/start — issue a fresh code for my own email. */
authEmailRouter.post('/otp/start', async (req, res) => {
  const ctx = await otpCaller(req, res);
  if (!ctx) return;
  const parsed = otpStartSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: 'invalid_request' });

  if (ctx.identity.emailVerifiedAt) {
    return res.json({ alreadyVerified: true });
  }

  try {
    const challenge = await startEmailVerificationOtp(ctx.config, {
      userId: ctx.userId,
      email: ctx.identity.email as string,
      locale: parsed.data.locale ?? null,
      ipAddress: getClientIp(req) || null,
      idempotencyKey: crypto.randomUUID(),
    });
    return res.json(challenge);
  } catch (err) {
    return otpFailure(res, err);
  }
});

/** POST /api/auth-email/otp/resend — resend ONE specific challenge. */
authEmailRouter.post('/otp/resend', async (req, res) => {
  const ctx = await otpCaller(req, res);
  if (!ctx) return;
  const parsed = otpResendSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: 'invalid_request' });

  if (ctx.identity.emailVerifiedAt) {
    return res.json({ alreadyVerified: true });
  }

  try {
    const challenge = await resendEmailVerificationOtp(ctx.config, {
      userId: ctx.userId,
      handle: parsed.data.handle,
      locale: parsed.data.locale ?? null,
      ipAddress: getClientIp(req) || null,
      idempotencyKey: crypto.randomUUID(),
    });
    return res.json(challenge);
  } catch (err) {
    return otpFailure(res, err);
  }
});

/** POST /api/auth-email/otp/verify — redeem a code and mark email verified. */
authEmailRouter.post('/otp/verify', async (req, res) => {
  const ctx = await otpCaller(req, res);
  if (!ctx) return;
  const parsed = otpVerifySchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: 'invalid_request' });

  if (ctx.identity.emailVerifiedAt) {
    return res.json({ ok: true, alreadyVerified: true });
  }

  try {
    const result = await confirmEmailVerificationOtp(ctx.config, {
      userId: ctx.userId,
      handle: parsed.data.handle,
      code: parsed.data.code,
      // Client-supplied when present so a retried submit replays the same
      // committed outcome instead of burning a second attempt.
      requestId: parsed.data.requestId || crypto.randomUUID(),
      ipAddress: getClientIp(req) || null,
    });
    if (!result.ok) {
      await logSecurityEvent(req, 'email_otp_failed', 'warn', { userId: ctx.userId, reason: result.reason });
      return res.status(400).json({ ok: false, reason: result.reason || 'invalid_code' });
    }
    await logSecurityEvent(req, 'email_verified', 'info', { userId: ctx.userId });
    return res.json({ ok: true, email: result.verifiedEmail });
  } catch (err) {
    return otpFailure(res, err);
  }
});
