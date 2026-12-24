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
import { PluginApiError } from '@/lib/plugins-api';
import { toast } from '@/lib/toast';
import { pluginErrorKeyOf } from '../../../shared/plugins/errorCodes';

export interface PluginErrorWords {
  title: string;
  body: string;
  /** Only when we have no words for it: the code to name to support. */
  code: string | null;
}

function codeOf(problem: unknown): string | null {
  if (typeof problem === 'string') return problem || null;
  if (problem instanceof PluginApiError) return problem.code ?? (problem.status ? `http_${problem.status}` : null);
  return null;
}

/** `provider` is the plugin's own name in the panel's language ("Telegram", «تلگرام»). */
export function usePluginErrors(provider: string) {
  const { t } = useTranslation();

  /** The words for an error code, or for whatever a request threw. */
  const words = useCallback(
    (problem: unknown): PluginErrorWords => {
      const code = codeOf(problem);
      const key = pluginErrorKeyOf(code) ?? (problem instanceof PluginApiError && problem.status === 403 ? 'not_allowed' : null);
      const entry = key ?? 'generic';
      return {
        title: t(`plugins.errors.${entry}.title` as TranslationKey, { provider }),
        body: t(`plugins.errors.${entry}.body` as TranslationKey, { provider }),
        code: key ? null : code,
      };
    },
    [t, provider],
  );

  /** The same words as a toast. */
  const toastError = useCallback(
    (problem: unknown) => {
      const { title, body, code } = words(problem);
      toast.error(title, { description: code ? `${body} (${code})` : body });
    },
    [words],
  );

  return { words, toastError };
}
