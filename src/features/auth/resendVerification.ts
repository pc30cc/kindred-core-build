/**
 * What a resend of the confirmation mail says when it was not sent: the wait
 * the server names (one a minute, five an hour), else that it failed.
 */
import type { TranslationKey } from '@/i18n';
import { ResendVerificationError } from '@/lib/api';

type Translate = (key: TranslationKey) => string;

export function resendWaitText(t: Translate, seconds: number): string {
  return seconds >= 60
    ? t('auth.resendCooldown').replace('{minutes}', String(Math.ceil(seconds / 60)))
    : t('auth.resendCooldownSeconds').replace('{seconds}', String(seconds));
}

/** The seconds to wait before the next mail; null for any other failure. */
export function resendWait(err: unknown): number | null {
  return err instanceof ResendVerificationError && err.code === 'too_many_requests'
    ? err.retryAfterSeconds || 60
    : null;
}

export function resendErrorText(err: unknown, t: Translate): string {
  const wait = resendWait(err);
  return wait === null ? t('auth.resendFailed') : resendWaitText(t, wait);
}
