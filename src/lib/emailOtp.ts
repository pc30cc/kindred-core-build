/**
 * Signup email verification — client helpers.
 *
 * Two operator-selected axes, both resolved server-side and merely READ
 * here (never assumed): how the code/link is delivered (`method`) and
 * whether a workspace exists before verification (`gate`). Everything goes
 * through this app's own Express backend.
 */
import { API_BASE } from './apiBase';

export type SignupVerificationMethod = 'link' | 'otp';
export type SignupVerificationGate = 'before' | 'after';

export interface SignupVerificationPolicy {
  /** Public self-signup open? Super Admin → Core settings → Signup. */
  enabled: boolean;
  method: SignupVerificationMethod;
  gate: SignupVerificationGate;
}

/**
 * Historical behaviour — also the fallback whenever the read fails. `enabled`
 * only drives what the UI shows; the server refuses a closed signup itself.
 */
export const DEFAULT_SIGNUP_POLICY: SignupVerificationPolicy = { enabled: true, method: 'link', gate: 'before' };

export async function fetchSignupPolicy(): Promise<SignupVerificationPolicy> {
  try {
    const res = await fetch(`${API_BASE}/api/auth/signup-policy`, { credentials: 'include' });
    if (!res.ok) return DEFAULT_SIGNUP_POLICY;
    const json = await res.json();
    return {
      enabled: json?.enabled !== false,
      method: json?.method === 'otp' ? 'otp' : 'link',
      gate: json?.gate === 'after' ? 'after' : 'before',
    };
  } catch {
    return DEFAULT_SIGNUP_POLICY;
  }
}

export interface EmailOtpChallenge {
  handle: string;
  expiresAt: string;
  resendAvailableAt: string;
  /** How many digits the code has; absent from an older server, which sends 6. */
  codeLength?: number;
  delivered: boolean;
  alreadyVerified?: boolean;
  /** The code was mailed by an earlier request (another device); this one mailed nothing. */
  alreadySent?: boolean;
}

export class EmailOtpError extends Error {
  code: string;
  status: number;
  constructor(code: string, status: number) {
    super(code);
    this.name = 'EmailOtpError';
    this.code = code;
    this.status = status;
  }
}

/**
 * The code an account is waiting for, kept in this browser until it expires.
 * A reload, or the tab a phone dropped while its owner read the e-mail, then
 * goes on with the code that was sent; a later request makes that code invalid.
 * A browser that kept nothing asks: within the cooldown the server answers the
 * code already sent.
 * The handle opens nothing without the account's own session.
 */
const CHALLENGE_KEY = 'email-otp-challenge';

export function readOtpChallenge(account: string): EmailOtpChallenge | null {
  try {
    const kept = JSON.parse(localStorage.getItem(CHALLENGE_KEY) || 'null') as { account?: unknown; challenge?: EmailOtpChallenge } | null;
    if (kept?.account !== account || !kept.challenge?.handle) return null;
    return new Date(kept.challenge.expiresAt).getTime() > Date.now() ? kept.challenge : null;
  } catch {
    return null;
  }
}

/** Keep the account's challenge; `null` forgets it. */
export function keepOtpChallenge(account: string, challenge: EmailOtpChallenge | null): void {
  try {
    if (challenge) localStorage.setItem(CHALLENGE_KEY, JSON.stringify({ account, challenge }));
    else localStorage.removeItem(CHALLENGE_KEY);
  } catch {
    /* storage unavailable: the code still works on this page */
  }
}

async function otpPost<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${API_BASE}/api/auth-email/otp/${path}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new EmailOtpError(json?.error || json?.reason || 'unknown', res.status);
  return json as T;
}

/** Ask for a fresh code for the signed-in account's own email. */
export function startEmailOtp(locale?: string) {
  return otpPost<EmailOtpChallenge>('start', { locale });
}

/** Resend the code for one specific in-flight challenge. */
export function resendEmailOtp(handle: string, locale?: string) {
  return otpPost<EmailOtpChallenge>('resend', { handle, locale });
}

/**
 * Submit a code. `requestId` is stable per submit attempt so a retried
 * network call replays the same outcome instead of burning an attempt.
 */
export function verifyEmailOtp(handle: string, code: string, requestId: string) {
  return otpPost<{ ok: boolean; email?: string; alreadyVerified?: boolean }>('verify', {
    handle,
    code,
    requestId,
  });
}
