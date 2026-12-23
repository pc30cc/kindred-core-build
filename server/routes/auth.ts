/**
 * AUTH ROUTES — first-party login/signup.
 *
 * `/login` and `/signup` are the real authentication endpoints as of the
 * auth migration: identity lives in `profiles` + `user_credentials`
 * (Argon2id, server/services/auth/password.ts), sessions are opaque
 * HttpOnly cookies (server/services/auth/sessions.ts). Supabase Auth/GoTrue
 * is not used here — `sb.auth.admin.*` / `auth.users` are neither read nor
 * written by this file.
 */

import { Router, type Request } from 'express';
import crypto from 'crypto';
import type { ServerConfig } from '../config.js';
import { getServiceClient, type ServiceClient } from '../supabase.js';
import {
  authRateLimiter,
  sessionActionRateLimiter,
  checkBruteForce,
  recordLoginAttempt,
  verifyCaptcha,
  logSecurityEvent,
} from '../middleware/security.js';
import { z } from 'zod';
import { issueVerificationEmail } from '../services/auth-email.js';
import { takeAuthLinkQuota } from '../services/auth/linkQuota.js';
import { findIdentityByEmail, findIdentityById } from '../services/auth/identity.js';
import { hashPassword, verifyPassword, needsRehash, InvalidPasswordError } from '../services/auth/password.js';
import { redeemImpersonationToken } from '../services/auth/impersonation.js';
import {
  createSession,
  setSessionCookie,
  clearSessionCookie,
  validateSessionToken,
  verifyOriginForMutation,
  revokeSession,
  revokeAllSessions,
  SESSION_COOKIE_NAME,
  IMPERSONATOR_COOKIE_NAME,
  setImpersonationCookies,
  clearImpersonatorCookie,
} from '../services/auth/sessions.js';
import { isGlobalAdmin } from '../middleware/adminBypass.js';
import { readSessionToken } from '../lib/sessionTransport.js';
import { allowsMobileTokenIssuance, mutationOrigins } from '../services/platformOrigins.js';
import { checkNewWebsite } from '../services/ownerWebsite.js';
import { getSignupVerificationPolicy } from '../services/auth/signupPolicy.js';
import { getClientIp } from '../utils/clientIp.js';
import { serverConfigOf } from '../lib/workspaceAuth.js';

/** Shape of the `captcha_provider` row in app_runtime_config. */
interface CaptchaSettings {
  provider?: 'turnstile' | 'recaptcha';
  secretKey: string;
}

/**
 * The single writer of `login_attempts` — the durable record of who tried to
 * sign in, from where, and whether it worked. Both call sites (the generic
 * invalid-credentials path and the successful login) go through here so
 * COMPLIANCE_AUDIT_LOGGING has one place to stop.
 *
 * This table does NOT drive lockout: the in-memory brute-force tracker in
 * middleware/security.ts (recordLoginAttempt — a different function, note)
 * is what throttles, and count_recent_login_failures has no caller in server
 * code. So suppressing these rows costs forensics and the user-visible
 * "recent login history" in Account settings, never enforcement.
 */
async function insertLoginAttempt(
  config: ServerConfig,
  sb: ServiceClient,
  req: Request,
  email: string,
  success: boolean,
): Promise<void> {
  if (config.complianceAuditLoggingEnabled === false) return;
  await sb.from('login_attempts').insert({
    ip_address: getClientIp(req) || 'unknown',
    email,
    success,
  });
}



export const authSecurityRouter = Router();

const loginSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(1).max(255),
  captchaToken: z.string().optional(),
  // Native (Capacitor) clients ask for a Bearer-transport session instead of
  // a cookie. Everything else about this endpoint — brute force, captcha,
  // Argon2id verification, rehash, disabled-account checks, auditing — is
  // the SAME code path; only the session's transport and lifetime policy
  // differ. There is no separate mobile login handler.
  client: z.enum(['web', 'mobile']).optional(),
});

const signupSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(8).max(255),
  fullName: z.string().trim().max(120).optional(),
  website: z.string().trim().max(255).optional().default(''),
  locale: z.string().trim().min(2).max(10).optional(),
  captchaToken: z.string().optional(),
  metadata: z.record(z.any()).optional(),
});

/**
 * POST /api/auth/check-brute-force
 * Client calls this before login to check if brute force protection is active
 */
authSecurityRouter.post('/check-brute-force', authRateLimiter, async (req, res) => {
  const { email } = req.body;
  if (!email) return res.status(400).json({ error: 'Email required' });

  const result = await checkBruteForce(req, String(email).trim().toLowerCase());
  return res.json({
    blocked: result.blocked || !!result.accountLocked,
    retryAfter: Math.max(result.retryAfter || 0, result.accountLocked ? result.accountRetryAfter || 0 : 0),
    failCount: result.failCount || 0,
    requiresCaptcha: (result.failCount || 0) >= 3,
  });
});

/**
 * POST /api/auth/login
 * Real first-party login: brute force + captcha, Argon2id password
 * verification against `user_credentials`, then an application session.
 */
authSecurityRouter.post('/login', authRateLimiter, async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten().fieldErrors });
    }

    const { password, captchaToken } = parsed.data;
    const normalizedEmail = parsed.data.email.trim().toLowerCase();
    const sb = getServiceClient(config);

    const bruteCheck = await checkBruteForce(req, normalizedEmail);
    if (bruteCheck.blocked) {
      await logSecurityEvent(req, 'brute_force', 'error', { email: normalizedEmail, failCount: bruteCheck.failCount });
      return res.status(429).json({
        error: 'Account temporarily locked due to too many failed attempts.',
        retryAfter: bruteCheck.retryAfter,
      });
    }
    // The same account guessed from many addresses (middleware/security.ts,
    // ACCOUNT_LOCK_AFTER): refused before a password is checked, and not
    // counted again, so the wait never grows past the window.
    if (bruteCheck.accountLocked) {
      await logSecurityEvent(req, 'brute_force', 'error', { email: normalizedEmail, scope: 'account' });
      return res.status(429).json({
        error: 'Account temporarily locked due to too many failed attempts.',
        retryAfter: bruteCheck.accountRetryAfter,
      });
    }

    // 3+ recent failures requires a verified captcha before we even touch credentials.
    if ((bruteCheck.failCount || 0) >= 3) {
      const { data: captchaConfig } = await sb
        .from('app_runtime_config')
        .select('value')
        .eq('key', 'captcha_provider')
        .single();

      if (captchaConfig?.value) {
        const captchaSettings = captchaConfig.value as CaptchaSettings;
        if (!captchaToken) {
          return res.status(400).json({ error: 'Captcha verification required', requiresCaptcha: true });
        }
        const verification = await verifyCaptcha(
          captchaToken,
          captchaSettings.provider || 'turnstile',
          captchaSettings.secretKey,
          req.ip
        );
        if (!verification.success) {
          await logSecurityEvent(req, 'captcha_failed', 'warn', { email: normalizedEmail, provider: captchaSettings.provider });
          return res.status(400).json({ error: 'Captcha verification failed' });
        }
      }
    }

    const genericInvalid = async () => {
      recordLoginAttempt(req, normalizedEmail, false);
      await logSecurityEvent(req, 'login_failed', 'warn', { email: normalizedEmail });
      await insertLoginAttempt(config, sb, req, normalizedEmail, false);
      return res.status(401).json({ error: 'Invalid email or password' });
    };

    const identity = await findIdentityByEmail(config, normalizedEmail);
    if (!identity) return genericInvalid();

    // A disabled account says so only to someone who knows its password
    // (checked below); before the password it is the same "invalid" as any
    // other failure. An account with no password at all cannot be checked,
    // so it answers here, as it always has.
    const disabledAnswer = async () => {
      recordLoginAttempt(req, normalizedEmail, false);
      await logSecurityEvent(req, 'login_failed', 'warn', { email: normalizedEmail, userId: identity.id, reason: 'disabled' });
      return res.status(403).json({ error: 'This account has been disabled.' });
    };
    if (identity.status === 'disabled' && !identity.passwordHash) return disabledAnswer();

    if (!identity.passwordHash) {
      // Migrated (pre-first-party) user, or a brand-new profile row with no
      // credentials yet: there is no password to check against. This is a
      // deliberate, documented departure from the generic-failure response —
      // the account genuinely needs a one-time password-setup step (via the
      // same forgot-password flow), which is a different remediation than
      // "your password was wrong". It does not reveal anything an attacker
      // couldn't already learn by attempting "forgot password" for the email.
      recordLoginAttempt(req, normalizedEmail, false);
      await logSecurityEvent(req, 'login_failed', 'info', { email: normalizedEmail, userId: identity.id, reason: 'password_setup_required' });
      return res.status(403).json({ error: 'Password setup required', passwordSetupRequired: true });
    }

    const validPassword = await verifyPassword(identity.passwordHash, password);
    if (!validPassword) return genericInvalid();
    if (identity.status === 'disabled') return disabledAnswer();

    // POLICY DECISION — email verification is NOT required to log in.
    // GoTrue-off closure pass: `029_backfill_legacy_email_verification.sql`
    // now backfills `user_credentials.email_verified_at` from the legacy
    // `auth.users.email_confirmed_at` for every migrated account (a
    // one-time, migration-time-only read — see that file), so this is no
    // longer "every current user reads unverified." But gating LOGIN itself
    // on this flag is still not done: it would depend on that migration
    // having been applied in every deployment before this code ships, and a
    // login-time lockout is a worse failure mode than the alternative below.
    //
    // Instead, verification is enforced server-side at the specific
    // abuse-relevant operations an unverified/squatted account could use
    // maliciously — see `isEmailVerified()` (server/services/auth/
    // identity.ts), enforced on workspace creation (workspaces.ts) and
    // invitation creation (workspaceMembers.ts). An unverified account can
    // sign in and use an EXISTING membership, but cannot become an owner or
    // pull other people into a workspace it controls. This is enforced
    // server-side, not just surfaced in the UI.
    //
    // This is safe independently of the account-takeover fix above: that
    // fix is structural (signup can never attach a password to an existing
    // identity at all, verified or not), so leaving login non-blocking here
    // does not reopen it. Verified/unverified is exposed to the client
    // (`emailVerified` in the response) so the UI can still nudge toward
    // verification.
    recordLoginAttempt(req, normalizedEmail, true);
    await insertLoginAttempt(config, sb, req, normalizedEmail, true);

    // Silent rehash-on-login when stored params are weaker than current policy.
    if (needsRehash(identity.passwordHash)) {
      try {
        const upgradedHash = await hashPassword(password);
        await sb.from('user_credentials').update({ password_hash: upgradedHash }).eq('user_id', identity.id);
      } catch (rehashErr) {
        console.error('[auth] Rehash-on-login failed (non-fatal):', rehashErr);
      }
    }

    await sb
      .from('user_credentials')
      .update({ last_login_at: new Date().toISOString(), failed_login_count: 0 })
      .eq('user_id', identity.id);

    // TRUST BOUNDARY — where a raw session token may leave the server.
    //
    // The token is returned in the response BODY only for the native shell.
    // A browser must never be able to opt into that by simply sending
    // `client: 'mobile'` / `X-Client-Platform: ios`, because a body-borne
    // token is JS-readable and would defeat the HttpOnly cookie entirely
    // (an XSS or a rogue same-site page could mint and exfiltrate a
    // long-lived 60-day credential).
    //
    // So the client hint is only HONOURED when the request cannot be a
    // browser page on a normal web origin:
    //   * `Origin: capacitor://localhost` — the bundled iOS shell, or
    //   * no `Origin` header at all — a non-browser client (the native
    //     WebView on older iOS, curl, tests). Browsers always send Origin
    //     on POST, including same-origin POSTs, so a web page can never
    //     reach this branch.
    // Anything else falls back to the normal web flow: HttpOnly cookie set,
    // no token in the body, byte-for-byte the pre-existing behaviour.
    const originAllowsMobile = allowsMobileTokenIssuance(req.headers.origin);
    const mobileRequested =
      parsed.data.client === 'mobile' ||
      String(req.headers['x-client-platform'] || '').toLowerCase() === 'ios' ||
      String(req.headers['x-client-platform'] || '').toLowerCase() === 'android';
    const isMobileClient = mobileRequested && originAllowsMobile;


    const session = await createSession(config, {
      userId: identity.id,
      email: identity.email,
      ipAddress: getClientIp(req) || null,
      userAgent: (req.headers['user-agent'] as string | undefined) || null,
      clientType: isMobileClient ? 'mobile' : 'web',
    });
    if (!isMobileClient) {
      setSessionCookie(res, session.token, session.expiresAt);
    }

    await logSecurityEvent(req, 'login_success', 'info', {
      email: normalizedEmail,
      userId: identity.id,
      client: isMobileClient ? 'mobile' : 'web',
    });

    return res.json({
      user: {
        id: identity.id,
        email: identity.email,
        emailVerified: !!identity.emailVerifiedAt,
        fullName: identity.fullName,
      },
      ...(isMobileClient
        ? { sessionToken: session.token, expiresAt: session.expiresAt.toISOString() }
        : {}),
    });
  } catch (err) {
    console.error('[auth] Login error:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
});

/**
 * POST /api/auth/signup
 * First-party account creation: `profiles` is the identity root (026 freed
 * it from requiring an `auth.users` row), `user_credentials` holds the
 * Argon2id hash. No `sb.auth.admin.*` call anywhere in this path.
 */
authSecurityRouter.post('/signup', authRateLimiter, async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const parsed = signupSchema.safeParse(req.body);

    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten().fieldErrors });
    }

    // Super Admin → Core settings → Signup can close public registration.
    // Checked before the existing-identity lookup so a closed signup never
    // doubles as an email-enumeration oracle. Invited users are unaffected:
    // they get their account through /api/workspace-invitations/accept-new.
    const policy = await getSignupVerificationPolicy(config);
    if (!policy.enabled) {
      return res.status(403).json({ error: 'New account registration is disabled', code: 'signup_disabled' });
    }

    const { password, fullName, website, locale, metadata } = parsed.data;
    const normalizedEmail = parsed.data.email.trim().toLowerCase();
    const sb = getServiceClient(config);

    // SECURITY (account-takeover fix): a signup request must NEVER create or
    // replace credentials, or mutate profile fields, for an identity that
    // already existed before this request — whether it's a migrated
    // (pre-first-party) user with password_hash IS NULL, an unverified
    // signup, or a fully set-up account. Every existing user starts with
    // password_hash = NULL after the auth migration, so writing credentials
    // here for "existing, no password yet" let anyone who knew a victim's
    // email attach an attacker-chosen password to the victim's identity via
    // a bare POST — instant account takeover, no proof of email ownership
    // required. This check runs BEFORE hashing the submitted password, so an
    // existing-identity signup attempt never pays (or needs) the Argon2id
    // cost at all.
    //
    // The only path that may ever set a password on an EXISTING identity is
    // proof-of-email-ownership through a token mailed to that address:
    // POST /api/auth-email/reset-password. Its own comment documents that it
    // doubles as the migrated-user "password setup" flow — the same
    // user_credentials upsert this route used to do, but gated by a
    // single-use token instead of a bare, unauthenticated POST body.
    //
    // The response is identical regardless of whether the existing identity
    // has a password — signup deliberately does NOT reveal that (it did
    // previously, via a passwordSetupRequired flag, which let an
    // unauthenticated caller enumerate which emails are migrated accounts
    // still needing a password vs. accounts with one already set, without
    // even attempting a real login). The frontend routes every
    // "account already exists" case to a single generic "sign in or reset
    // your password" message. A legitimate migrated user who actually
    // tries to log in still gets routed to password setup correctly — that
    // decision is made by /login (which already knows the caller reached
    // it with the right email), not by /signup (reachable by anyone probing
    // arbitrary addresses with no login attempt at all).
    const existing = await findIdentityByEmail(config, normalizedEmail);
    if (existing) {
      return res.status(409).json({ error: 'An account with this email already exists' });
    }

    // THE WEBSITE IS REQUIRED, REGISTERED ONCE AND FIXED (owner, 2026-10-28;
    // services/ownerWebsite.ts). It becomes the verified primary domain of the
    // first workspace (trg_workspaces_auto_register_owner_domain), so it is
    // refused here, before any row exists, when it is missing or does not
    // parse, names a platform host, or is verified by a workspace already;
    // and it is stored in the canonical form that was checked. `error` is the
    // code, as the panel's signup reads only `error` (settingsErrorMessage).
    const claimedWebsite = website || (typeof metadata?.websiteDomain === 'string' ? metadata.websiteDomain : '');
    const checkedWebsite = await checkNewWebsite(config, claimedWebsite);
    if (checkedWebsite.ok === false) {
      return res.status(checkedWebsite.status).json({ error: checkedWebsite.code, code: checkedWebsite.code });
    }

    let passwordHash: string;
    try {
      passwordHash = await hashPassword(password);
    } catch (err) {
      if (err instanceof InvalidPasswordError) {
        return res.status(400).json({ error: err.message });
      }
      throw err;
    }

    const profileFields = {
      email: normalizedEmail,
      full_name: fullName?.trim() || null,
      company_name: metadata?.companyName || null,
      website_domain: checkedWebsite.domain,
      main_goal: metadata?.mainGoal || null,
      ai_mode: metadata?.aiMode || null,
      signup_ip: getClientIp(req) || null,
      signup_locale: locale || null,
    };

    const newUserId = crypto.randomUUID();
    const { error: profileError } = await sb.from('profiles').insert({ id: newUserId, ...profileFields });
    if (profileError) {
      // Most likely a unique-email race with a concurrent signup for the same address.
      return res.status(409).json({ error: 'An account with this email already exists' });
    }

    const { error: credError } = await sb.from('user_credentials').insert({
      user_id: newUserId,
      password_hash: passwordHash,
      password_algo: 'argon2id',
      password_set_at: new Date().toISOString(),
    });
    if (credError) {
      // Don't leave an unusable, password-less identity behind.
      await sb.from('profiles').delete().eq('id', newUserId);
      console.error('[auth] Failed to create credentials, rolled back profile:', credError);
      return res.status(500).json({ error: 'Failed to create account' });
    }

    // DELIVERY IS POLICY-DRIVEN (platform_settings, see
    // server/services/auth/signupPolicy.ts):
    //   method 'link' — mail a verification URL, exactly as before.
    //   method 'otp'  — mail NOTHING here: the client, which signs in
    //                   immediately after this call, requests a 6-digit
    //                   code from /api/auth-email/otp/start (self-hosted
    //                   Generic Verification Core). No link is ever sent
    //                   in this mode.
    if (policy.method === 'link') {
      // The first of this account's links; the "resend" buttons count on from it.
      await takeAuthLinkQuota(config, 'verify', newUserId);
      const verificationResult = await issueVerificationEmail(config, {
        userId: newUserId,
        email: normalizedEmail,
        fullName,
        locale,
        ipAddress: getClientIp(req) || null,
      });
      if (!verificationResult.success) {
        // Account exists and is usable — user can resend from the panel banner.
        console.warn('[auth] Signup succeeded but verification email failed:', verificationResult.error);
      }
    }

    return res.json({
      user: {
        id: newUserId,
        email: normalizedEmail,
        email_confirmed_at: null,
        created_at: new Date().toISOString(),
      },
      needsEmailVerification: true,
      verification: { method: policy.method, gate: policy.gate },
    });

  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[auth] Signup error:', message, err);
    return res.status(500).json({ error: message || 'Internal error' });
  }
});

/**
 * GET /api/auth/session
 * Resolves the caller's session from the `gs_session` HttpOnly cookie.
 * Frontend AuthProvider.getSession() reads state here — never from
 * browser-readable storage, since the cookie itself isn't visible to JS.
 */
authSecurityRouter.get('/session', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const { token, transport } = readSessionToken(req);
    // `user: null` means "nobody is signed in", and the apps drop their
    // session on it: a failed read throws and is answered 503 below.
    const session = await validateSessionToken(config, token);
    const identity = session ? await findIdentityById(config, session.userId) : null;
    if (!session || !identity) {
      // Signed out: the admin session parked beside the one that ended
      // ("Login as user") does not stay behind the login page.
      if (transport === 'cookie' && req.cookies?.[IMPERSONATOR_COOKIE_NAME]) clearImpersonatorCookie(res);
      return res.json({ user: null });
    }

    // "Login as user": tell the panel who is really behind this session so
    // it can show the banner with "back to Super Admin".
    let impersonator: { id: string; email: string } | null = null;
    if (transport === 'cookie') {
      // Only the banner: a failed lookup never costs the session's own answer.
      const admin = await resolveImpersonator(config, req, session.userId).catch(() => null);
      if (admin) impersonator = { id: admin.session.userId, email: admin.session.email };
    }

    return res.json({
      user: {
        id: identity.id,
        email: identity.email,
        emailVerified: !!identity.emailVerifiedAt,
        fullName: identity.fullName,
      },
      ...(impersonator ? { impersonator } : {}),
    });
  } catch (err) {
    console.error('[auth] Session check error:', err);
    return res.status(503).json({ error: 'Service temporarily unavailable', retryable: true });
  }
});

/**
 * POST /api/auth/logout
 * Revokes only the calling browser's session and clears its cookie.
 */
authSecurityRouter.post('/logout', sessionActionRateLimiter, async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const { token, transport } = readSessionToken(req);
    // CSRF only applies to the browser-cookie transport (see
    // workspaceAuth.requireUser): a Bearer token is never auto-attached.
    if (transport === 'cookie' && !verifyOriginForMutation(req, mutationOrigins(config))) {
      return res.status(403).json({ error: 'Origin not allowed' });
    }
    const session = await validateSessionToken(config, token);
    if (!session) {
      // Nothing valid to revoke server-side — this IS "already logged
      // out", so clearing a stale/absent cookie and reporting 200 is honest.
      clearSessionCookie(res);
      clearImpersonatorCookie(res);
      return res.json({ success: true });
    }
    try {
      // Revocation must be CONFIRMED before the browser is told it's safe
      // to consider itself signed out: revokeSession() now throws on any
      // database failure (rather than silently no-opping), so reaching the
      // cookie-clear below is itself the proof the DB write succeeded — a
      // valid session must never be left usable while the client believes
      // logout succeeded.
      await revokeSession(config, session.sessionId, 'logout');
    } catch (revokeErr) {
      console.error('[auth] Logout revocation failed:', revokeErr);
      // Do NOT clear the cookie: the session may still be valid
      // server-side, and the UI must not be told it is safely signed out.
      return res.status(500).json({ error: 'Failed to sign out. Please try again.' });
    }
    await logSecurityEvent(req, 'session_revoked', 'info', { userId: session.userId, reason: 'logout' });
    clearSessionCookie(res);
    clearImpersonatorCookie(res);
    return res.json({ success: true });
  } catch (err) {
    console.error('[auth] Logout error:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
});

/**
 * POST /api/auth/logout-all
 * Revokes every session for the caller's account (all devices), including
 * this one, and clears this browser's cookie.
 */
authSecurityRouter.post('/logout-all', sessionActionRateLimiter, async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const { token, transport } = readSessionToken(req);
    if (transport === 'cookie' && !verifyOriginForMutation(req, mutationOrigins(config))) {
      return res.status(403).json({ error: 'Origin not allowed' });
    }
    const session = await validateSessionToken(config, token);
    if (!session) {
      clearSessionCookie(res);
      clearImpersonatorCookie(res);
      return res.status(401).json({ error: 'Not authenticated' });
    }
    const revokedCount = await revokeAllSessions(config, session.userId, 'logout_all');
    await logSecurityEvent(req, 'logout_all', 'info', { userId: session.userId, revokedCount });
    clearSessionCookie(res);
    clearImpersonatorCookie(res);
    return res.json({ success: true, revokedCount });
  } catch (err) {
    console.error('[auth] Logout-all error:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
});

/** Lifetime of a "login as user" session: long enough for a support visit, never the user's 30 days. */
const IMPERSONATION_SESSION_TTL_MS = 8 * 60 * 60 * 1000;

/**
 * The Super Admin behind the current impersonation, from the
 * `gs_impersonator` cookie: their session must still be valid, belong to
 * someone other than the signed-in (impersonated) user, and that someone
 * must still be a platform admin. Anything else → null.
 */
async function resolveImpersonator(
  config: ServerConfig,
  req: Request,
  currentUserId: string | null,
): Promise<{ token: string; session: Awaited<ReturnType<typeof validateSessionToken>> & object } | null> {
  const raw = (req as Request & { cookies?: Record<string, unknown> }).cookies?.[IMPERSONATOR_COOKIE_NAME];
  if (typeof raw !== 'string' || !raw) return null;
  const session = await validateSessionToken(config, raw);
  if (!session || session.userId === currentUserId) return null;
  if (!(await isGlobalAdmin(config, session.userId))) return null;
  return { token: raw, session };
}

/**
 * POST /api/auth/impersonate  { token }
 * Redeems a one-time "login as user" token (issued by POST
 * /api/admin/impersonate). The frontend page /impersonate calls this with
 * `fetch`, so the cookies are set on the API host — the same host every
 * other panel request goes to (a link opened on the app host set them
 * where the panel never sends them).
 *
 * The token only works in the browser of the admin who asked for it: the
 * caller's session (or the admin session already parked in
 * `gs_impersonator`, when switching from one user to another) must be the
 * token's creator, and still a platform admin. The admin's session is then
 * parked in `gs_impersonator` and `gs_session` becomes a fresh, 8-hour
 * session of the target user.
 */
const impersonateRedeemSchema = z.object({ token: z.string().min(1).max(512) });

authSecurityRouter.post('/impersonate', sessionActionRateLimiter, async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const { token: currentToken, transport } = readSessionToken(req);
    if (transport !== 'cookie') {
      return res.status(400).json({ error: 'Login as user is only available in the web panel.' });
    }
    if (!verifyOriginForMutation(req, mutationOrigins(config))) {
      return res.status(403).json({ error: 'Origin not allowed' });
    }
    const parsed = impersonateRedeemSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'This login link is invalid or has expired.' });
    }

    const current = await validateSessionToken(config, currentToken);
    const parked = await resolveImpersonator(config, req, current?.userId ?? null);

    const redeemed = await redeemImpersonationToken(config, parsed.data.token);
    if (!redeemed) {
      return res.status(400).json({ error: 'This login link is invalid or has expired.' });
    }

    // Whose browser is this? The admin's own session, or (switching users
    // while already impersonating) the admin session parked aside.
    let adminToken: string | null = null;
    let adminSession: NonNullable<typeof current> | null = null;
    if (current && current.userId === redeemed.createdBy) {
      adminToken = currentToken;
      adminSession = current;
    } else if (parked && parked.session.userId === redeemed.createdBy) {
      adminToken = parked.token;
      adminSession = parked.session;
    }
    if (!adminToken || !adminSession || !(await isGlobalAdmin(config, adminSession.userId))) {
      return res.status(403).json({ error: 'Sign in as the Super Admin who created this link, then try again.' });
    }

    const identity = await findIdentityById(config, redeemed.targetUserId);
    if (!identity) {
      return res.status(404).json({ error: 'This user no longer exists.' });
    }
    if (identity.id === adminSession.userId) {
      return res.status(400).json({ error: 'You are already signed in as this user.' });
    }
    if (identity.status === 'disabled') {
      // Blocking a user revokes their existing sessions (see
      // admin_set_user_block_status, database/migrations/034), but a
      // one-time impersonation token issued BEFORE the block (and redeemed
      // after) is a separate session-creation path that check doesn't cover
      // — an already-disabled target must never receive a fresh, valid
      // session through this route either.
      return res.status(403).json({ error: 'This user account has been disabled.' });
    }

    // Switching from one impersonated user to another: the previous
    // impersonation session ends here.
    if (current && current.userId !== adminSession.userId) {
      await revokeSession(config, current.sessionId, 'logout');
    }

    const session = await createSession(config, {
      userId: identity.id,
      email: identity.email,
      ipAddress: getClientIp(req) || null,
      userAgent: (req.headers['user-agent'] as string | undefined) || null,
      ttlMs: IMPERSONATION_SESSION_TTL_MS,
    });
    setImpersonationCookies(res, session, { token: adminToken, expiresAt: adminSession.expiresAt });
    await logSecurityEvent(req, 'admin_impersonation', 'warn', {
      userId: identity.id,
      adminUserId: adminSession.userId,
    });

    return res.json({ success: true, redirect: '/app' });
  } catch (err) {
    // Redemption / session creation hit the DB; a failure must answer a
    // generic error, never escape as an unhandled rejection.
    console.error('[auth] Impersonation redeem error:', err);
    if (res.headersSent) return;
    return res.status(500).json({ error: 'Internal error' });
  }
});

/**
 * POST /api/auth/impersonate/stop
 * "Back to Super Admin": ends the impersonated user's session and puts the
 * admin's parked session back into `gs_session`. When the parked session is
 * no longer usable (expired, revoked, no longer an admin), both cookies are
 * cleared and the browser is sent to the login page.
 */
authSecurityRouter.post('/impersonate/stop', sessionActionRateLimiter, async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const { token, transport } = readSessionToken(req);
    if (transport !== 'cookie') {
      return res.status(400).json({ error: 'Not impersonating.' });
    }
    if (!verifyOriginForMutation(req, mutationOrigins(config))) {
      return res.status(403).json({ error: 'Origin not allowed' });
    }
    const raw = (req as Request & { cookies?: Record<string, unknown> }).cookies?.[IMPERSONATOR_COOKIE_NAME];
    if (typeof raw !== 'string' || !raw) {
      return res.status(400).json({ error: 'Not impersonating.' });
    }

    const current = await validateSessionToken(config, token);
    const admin = await resolveImpersonator(config, req, current?.userId ?? null);
    if (current && (!admin || current.userId !== admin.session.userId)) {
      await revokeSession(config, current.sessionId, 'logout');
    }

    if (!admin) {
      clearSessionCookie(res);
      clearImpersonatorCookie(res);
      return res.json({ success: true, restored: false, redirect: '/auth/login' });
    }
    setSessionCookie(res, admin.token, admin.session.expiresAt);
    await logSecurityEvent(req, 'admin_impersonation_ended', 'info', {
      userId: current?.userId ?? null,
      adminUserId: admin.session.userId,
    });
    return res.json({ success: true, restored: true, redirect: '/admin/users' });
  } catch (err) {
    console.error('[auth] Impersonation stop error:', err);
    if (res.headersSent) return;
    return res.status(500).json({ error: 'Internal error' });
  }
});

/**
 * POST /api/auth/verify-captcha
 * Standalone captcha verification for signup and other actions
 */
authSecurityRouter.post('/verify-captcha', authRateLimiter, async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const { token } = req.body;
    if (!token) return res.status(400).json({ error: 'Captcha token required' });

    const sb = getServiceClient(config);
    const { data: captchaConfig } = await sb
      .from('app_runtime_config')
      .select('value')
      .eq('key', 'captcha_provider')
      .single();

    if (!captchaConfig?.value) {
      // No captcha configured — pass through
      return res.json({ success: true, message: 'No captcha provider configured' });
    }

    const settings = captchaConfig.value as CaptchaSettings;
    const result = await verifyCaptcha(token, settings.provider || 'turnstile', settings.secretKey, req.ip);

    if (!result.success) {
      await logSecurityEvent(req, 'captcha_failed', 'warn', { provider: settings.provider });
    }

    return res.json(result);
  } catch {
    return res.status(500).json({ error: 'Captcha verification error' });
  }
});

/**
 * GET /api/auth/signup-policy
 * PUBLIC (no session): the signup page needs to know, before an account
 * exists, whether verification is delivered as a link or a code and
 * whether the new user may enter their workspace right away — and whether
 * public signup is open at all. Exposes nothing beyond those
 * operator-chosen, non-sensitive values.
 */
authSecurityRouter.get('/signup-policy', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const policy = await getSignupVerificationPolicy(config);
    return res.json(policy);
  } catch (err) {
    console.error('[auth] signup-policy error:', err);
    return res.json({ enabled: false, method: 'link', gate: 'before' });
  }
});
