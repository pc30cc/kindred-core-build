import type { TranslationKey } from '@/i18n';
import { isolate } from './testRunLabels';

type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string;

const TABLES = ['aiAgent.overview.syncCode', 'knowledgeBase.files.error'];

/**
 * A sync's error in words, with the page it is about when it names one
 * ("http_503: https://…"). An error with no words of its own (a server's
 * message) is shown as it came.
 */
export function syncErrorText(t: Translate, error: string): string {
  const [, code, detail] = error.match(/^([a-z0-9_]+)(?::\s*(.+))?$/s) ?? [];
  const words = code ? syncCodeText(t, code) : null;
  if (!words) return isolate(error);
  return detail && /^https?:\/\/\S+$/.test(detail) ? `${words} (${isolate(detail)})` : words;
}

/** The words of a sync's error code; null for one that has none. */
export function syncCodeText(t: Translate, code: string): string | null {
  const status = code.match(/^http_(\d{3})$/)?.[1];
  if (status) return t('aiAgent.overview.syncCode.http_error', { status });
  for (const table of TABLES) {
    const key = `${table}.${code}`;
    const words = t(key as TranslationKey);
    if (words && words !== key) return words;
  }
  return null;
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
