/**
 * What a plugin's error reads as, in the panel's language.
 *
 * Every refusal and every problem of a plugin goes through here: the server's
 * code (shared/plugins/errorCodes.ts) becomes a title and one sentence that
 * says what to do. A code nobody has words for says so plainly, with the code
 * in small type for our support: raw codes and English server messages never
 * reach the page or a toast on their own.
 */
import { useCallback } from 'react';
import { useTranslation, type TranslationKey } from '@/i18n';
import { withRedirect } from '@/lib/inAppRedirect';
import { PluginApiError } from '@/lib/plugins-api';
import { toast } from '@/lib/toast';
import { pluginErrorKeyOf, type PluginErrorKey } from '../../../shared/plugins/errorCodes';

export interface PluginErrorWords {
  title: string;
  body: string;
  /** Only when we have no words for it: the code to name to support. */
  code: string | null;
  /** The session has ended: the address that signs in again and comes back to this page. */
  signIn?: string;
}

/** What a status means when the answer has no code of ours, only an English sentence. */
const KEY_OF_STATUS: Readonly<Record<number, PluginErrorKey>> = {
  401: 'session_ended',
  403: 'not_allowed',
  429: 'rate_limited',
};

/** One word our support can look up, not a sentence of a server's or a provider's. */
export const isCode = (value: string): boolean => /^[\w.:-]{3,60}$/.test(value);

function read(problem: unknown): { code: string | null; status: number } {
  if (problem instanceof PluginApiError) return problem;
  return { code: typeof problem === 'string' ? problem : null, status: 0 };
}

/** `provider` is the plugin's own name in the panel's language ("Telegram", «تلگرام»). */
export function usePluginErrors(provider: string) {
  const { t } = useTranslation();

  /** The words for an error code, or for whatever a request threw. */
  const words = useCallback(
    (problem: unknown): PluginErrorWords => {
      const { code, status } = read(problem);
      const key = pluginErrorKeyOf(code) ?? KEY_OF_STATUS[status] ?? null;
      const unexplained = code && isCode(code) ? code : status ? `http_${status}` : null;
      const entry = key ?? 'generic';
      return {
        title: t(`plugins.errors.${entry}.title` as TranslationKey, { provider }),
        body: t(`plugins.errors.${entry}.body` as TranslationKey, { provider }),
        code: key ? null : unexplained,
        ...(key === 'session_ended' && { signIn: withRedirect('/auth/login', window.location.pathname + window.location.search) }),
      };
    },
    [t, provider],
  );

  /** The same words as a toast. */
  const toastError = useCallback(
    (problem: unknown) => {
      const { title, body, code, signIn } = words(problem);
      toast.error(title, {
        description: code ? `${body} (${code})` : body,
        // A page load, not a route: the panel reads who is signed in only when it starts.
        ...(signIn && { action: { label: t('auth.login'), onClick: () => window.location.assign(signIn) } }),
      });
    },
    [t, words],
  );

  return { words, toastError };
}
