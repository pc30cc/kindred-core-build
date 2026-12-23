import type { TranslationKey } from '@/i18n';
import { isolate } from './testRunLabels';

type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string;

const TABLES = ['aiAgent.overview.syncCode', 'knowledgeBase.files.error'];

/** A sync's error in words. One with no words of its own (a page's answer, a server's message) is shown as it came. */
export function syncErrorText(t: Translate, error: string): string {
  if (/^[a-z_]+$/.test(error)) {
    for (const table of TABLES) {
      const key = `${table}.${error}`;
      const words = t(key as TranslationKey);
      if (words && words !== key) return words;
    }
  }
  return isolate(error);
}

/**
 * What a website or a file says of its last sync: null, or that it failed and
 * why. The server keeps the error of the last sync until one succeeds, so
 * while a new one runs there is nothing to say.
 */
export function lastSyncFailure(
  t: Translate,
  source: { status?: string | null; last_error?: string | null },
): string | null {
  if (!source.last_error || source.status === 'syncing') return null;
  return t('aiAgent.overview.lastSyncFailed', { error: syncErrorText(t, source.last_error) });
}
