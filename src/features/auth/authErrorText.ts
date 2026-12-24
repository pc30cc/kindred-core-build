/**
 * Why a sign-in, sign-up or password request was refused, in the panel's
 * language. The server answers with an English sentence; the HTTP status says
 * what kind of refusal it is, so that sentence never reaches the screen.
 */
import type { TranslationKey } from '@/i18n';
import { httpStatusOf } from '@/lib/queryRetry';

export function authErrorText(error: unknown, t: (key: TranslationKey) => string): string {
  // fetch() rejects with a TypeError when the server was not reached at all.
  if (error instanceof TypeError) return t('workspaceRedirect.connectionFailed');
  switch (httpStatusOf(error)) {
    case 400:
      return t('auth.errInvalidInput');
    case 401:
      return t('auth.errWrongCredentials');
    case 403:
      return /disabled/i.test((error as Error).message) ? t('auth.errAccountDisabled') : t('auth.errNotAllowed');
    case 429:
      return t('auth.errTooManyAttempts');
    default:
      return t('auth.errGeneric');
  }
}
