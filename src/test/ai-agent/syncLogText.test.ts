// @vitest-environment node
/**
 * The lines of a source's sync log are words on every page that lists them:
 * each status and message the server writes has its text in the panel's three
 * languages; a text not known is shown as it came.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import { syncMessageText, syncStatusText } from '@/pages/app/ai-agent/syncLogText';

const LOCALES = { en, fa, tr };
type Locale = keyof typeof LOCALES;
const translate = (locale: Locale) => (key: string, params: Record<string, string | number> = {}): string => {
  const text = key.split('.').reduce<unknown>((at, part) => (at as Record<string, unknown> | undefined)?.[part], LOCALES[locale]);
  return typeof text === 'string' ? text.replace(/\{\{(\w+)\}\}/g, (_, name) => String(params[name] ?? '')) : key;
};

const WRITERS = ['sourceWorker.ts', 'files/fileIngestion.ts', 'sourceRefreshTicker.ts']
  .map((file) => readFileSync(`server/services/ai-agent/${file}`, 'utf8')).join('\n');
const STATUSES = [...new Set(WRITERS.match(/(?<=')file_(?:upload|stored|job|ingest_|index|parse_|paused|resumed|deleted)[a-z_]*(?=')/g))]
  .concat(['queued', 'started', 'completed', 'failed']);

const MESSAGES = [
  'Worker started', 'Sync completed', 'Sync job queued', 'Retry sync job queued', 'Sync job queued (daily refresh)',
  'Original stored', 'Ingestion job queued', 'Reindex queued', 'Indexed', 'Source resumed',
  'Source paused; chunks marked stale; queued jobs cancelled', 'Deleted; chunks_removed=3, storage_deleted=true',
  'Storage upload failed: timeout of the store', 'pdf_parse_failed', 'empty_text', 'final_update_lost_race:paused', 'source_status=deleted', 'job_status=cancelled',
];

describe.each(['fa', 'tr', 'en'] as const)('the sync log in words (%s)', (locale) => {
  const t = translate(locale);

  it('each status the server writes', () => {
    expect(STATUSES.length).toBeGreaterThan(15);
    // `file_ingest` is a job's type, `file_ingest_failed` an error code: neither is a log line's status.
    const without = STATUSES.filter((s) => s !== 'file_ingest_failed' && s !== 'file_ingest' && syncStatusText(t, s) === s);
    expect(without).toEqual([]);
  });

  it('each message, and what a page answered', () => {
    for (const message of MESSAGES) {
      const text = syncMessageText(t, message);
      expect(text, message).not.toMatch(/aiAgent\.|_|\u2068/);
      if (locale === 'fa') expect(text, message).not.toMatch(/(?!PDF)[A-Za-z]{3,}/);
    }
    const page = syncMessageText(t, 'Crawl failed: http_503: https://shop.example/');
    expect(page).toContain(t('aiAgent.overview.syncCode.http_error', { status: '503' }));
    expect(page).toContain('\u2068https://shop.example/\u2069');
    expect(page).not.toContain('http_503');
  });

  it('a text of its own stays as it came', () => {
    expect(syncMessageText(t, 'Something new happened')).toBe('Something new happened');
    expect(syncStatusText(t, 'mystery_status')).toBe('mystery_status');
    expect(syncMessageText(t, null)).toBe('');
  });
});
