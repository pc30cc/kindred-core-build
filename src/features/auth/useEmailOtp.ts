/**
 * The e-mail code of a new account: asking for it, sending it again and
 * redeeming it. The full page (VerifyOtpPage) and the in-app dialog
 * (EmailOtpDialog) are two faces of this one state, so a code asked for in one
 * can be entered in the other.
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from '@/i18n';
import { useAuth } from '@/features/auth/AuthContext';
import { toAsciiDigits } from '@/lib/asciiDigits';
import { toast } from '@/lib/toast';
import { randomUuid } from '@/lib/uuid';
import {
  EmailOtpError, keepOtpChallenge, readOtpChallenge, resendEmailOtp, startEmailOtp, verifyEmailOtp,
  type EmailOtpChallenge,
} from '@/lib/emailOtp';

/** What a server that names no length sends. */
const DEFAULT_CODE_LENGTH = 6;

/** Answers after which the code that was sent can no longer be redeemed. */
const SPENT = new Set(['expired', 'not_found', 'revoked', 'delivery_failed', 'already_verified', 'locked']);

const secondsUntil = (iso: string | undefined) =>
  iso ? Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 1000)) : 0;

/** @param active false while the dialog is closed: nothing is asked for yet. */
export function useEmailOtp({ active, onVerified }: { active: boolean; onVerified: () => void }) {
  const { t, locale } = useTranslation();
  const { user, isLoading } = useAuth();
  // A changed address is another account here: its code went elsewhere.
  const account = user ? `${user.id}:${user.email}` : null;

  const [challenge, setChallenge] = useState<EmailOtpChallenge | null>(null);
  const codeLength = challenge?.codeLength ?? DEFAULT_CODE_LENGTH;
  const [code, setCodeState] = useState('');
  const [starting, setStarting] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const requestedRef = useRef(false);
  // One id per code submitted: when the answer was lost, the same code sent
  // again replays the first outcome and spends no second attempt.
  const attemptRef = useRef<{ of: string; id: string } | null>(null);

  const describe = (err: unknown): string => {
    if (err instanceof TypeError) return t('workspaceRedirect.connectionFailed');
    const reason = err instanceof EmailOtpError ? err.code : '';
    if (reason === 'invalid_code') return t('auth.otpInvalidCode');
    if (reason === 'too_many_requests' || (err instanceof EmailOtpError && err.status === 429)) return t('auth.otpTooManyRequests');
    if (reason === 'otp_unavailable') return t('auth.otpUnavailable');
    if (reason === 'locked') return t('auth.otpLocked');
    if (SPENT.has(reason)) return t('auth.otpExpired');
    return t('auth.errGeneric');
  };

  const show = (next: EmailOtpChallenge) => {
    setChallenge(next);
    setCooldown(secondsUntil(next.resendAvailableAt));
    // The provider refused the mail: no code is on its way.
    setError(next.delivered ? null : t('auth.otpNotSent'));
  };

  const issue = async (again: EmailOtpChallenge | null) => {
    try {
      const next = again
        ? await resendEmailOtp(again.handle, locale).catch((err) => {
            // Replaced from another tab or already used: a new one is asked for.
            if (err instanceof EmailOtpError && err.code === 'not_found') return startEmailOtp(locale);
            throw err;
          })
        : await startEmailOtp(locale);
      if (next.alreadyVerified) {
        if (account) keepOtpChallenge(account, null);
        toast.success(t('auth.emailAlreadyVerified'));
        onVerified();
        return;
      }
      if (account) keepOtpChallenge(account, next);
      show(next);
      if (again && next.delivered && !next.alreadySent) toast.success(t('auth.otpResent'));
    } catch (err) {
      setError(describe(err));
    }
  };

  // The first time it is shown: the code this browser is waiting for, or a new one.
  useEffect(() => {
    if (!active || isLoading || requestedRef.current) return;
    requestedRef.current = true;
    const waiting = account ? readOtpChallenge(account) : null;
    if (waiting) {
      show(waiting);
      setStarting(false);
      return;
    }
    void issue(null).finally(() => setStarting(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when first shown
  }, [active, isLoading]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const id = setInterval(() => setCooldown((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(id);
  }, [cooldown]);

  const canSubmit = !!challenge && code.length === codeLength && !submitting;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!challenge || !canSubmit) return;
    setSubmitting(true);
    setError(null);
    const of = `${challenge.handle}:${code}`;
    if (attemptRef.current?.of !== of) attemptRef.current = { of, id: randomUuid() };
    try {
      await verifyEmailOtp(challenge.handle, code, attemptRef.current.id);
      if (account) keepOtpChallenge(account, null);
      toast.success(t('auth.otpVerified'));
      onVerified();
    } catch (err) {
      setError(describe(err));
      // The code goes only when it was judged: a 400 names it wrong or spent, a
      // 409 says it was replaced. After any other refusal (asked too often,
      // signed out) and without an answer it stays, with its id.
      if (err instanceof EmailOtpError && (err.status === 400 || err.status === 409)) {
        attemptRef.current = null;
        setCodeState('');
        if (account && SPENT.has(err.code)) keepOtpChallenge(account, null);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return {
    email: user?.email,
    code,
    codeLength,
    setCode: (typed: string) => setCodeState(toAsciiDigits(typed).replace(/\D/g, '').slice(0, codeLength)),
    starting,
    submitting,
    canSubmit,
    cooldown,
    error,
    submit,
    resend: () => void issue(challenge),
  };
}
