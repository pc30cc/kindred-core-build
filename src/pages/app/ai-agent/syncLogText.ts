/**
 * A line of a source's sync log in words: the status and the message that
 * sourceWorker.ts, files/fileIngestion.ts, sourceRefreshTicker.ts and
 * routes/ai-agent/knowledge.ts write. One place for every page that lists
 * them; a text not known here is shown as it came.
 */
import type { TranslationKey } from '@/i18n';
import { syncErrorText } from './syncErrorText';

type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string;

const words = (t: Translate, key: string): string | undefined => {
  const text = t(key as TranslationKey);
  return text && text !== key ? text : undefined;
};

export function syncStatusText(t: Translate, status: string | null | undefined): string {
  if (!status) return '—';
  return words(t, `aiAgent.overview.syncStatus.${status}`) ?? words(t, `aiAgent.overview.runStatus.${status}`) ?? status;
}

const MESSAGE: Record<string, TranslationKey> = {
  'Worker started': 'aiAgent.overview.syncMessage.worker_started',
  'Sync completed': 'aiAgent.overview.syncMessage.sync_completed',
  'Sync job queued': 'aiAgent.overview.syncMessage.sync_queued',
  'Sync job queued (admin bypass)': 'aiAgent.overview.syncMessage.sync_queued_admin',
  'Retry sync job queued': 'aiAgent.overview.syncMessage.retry_queued',
  'Retry sync job queued (admin bypass)': 'aiAgent.overview.syncMessage.retry_queued_admin',
  'Original stored': 'aiAgent.overview.syncMessage.original_stored',
  'Ingestion job queued': 'aiAgent.overview.syncMessage.ingestion_queued',
  'Reindex queued': 'aiAgent.overview.syncMessage.reindex_queued',
  'Indexed': 'aiAgent.overview.syncStatus.file_index_completed',
  'Source resumed': 'aiAgent.overview.syncStatus.file_resumed',
};
const MESSAGE_PATTERN: Array<[RegExp, TranslationKey, 'name' | 'value']> = [
  [/^Upload accepted:\s*(.+)$/i, 'aiAgent.overview.syncMessage.upload_accepted', 'name'],
  [/^Crawl failed:\s*(.+)$/i, 'aiAgent.overview.syncMessage.crawl_failed', 'value'],
  [/^job_status=(.+)$/i, 'aiAgent.overview.syncMessage.job_status', 'value'],
  [/^source_status=(.+)$/i, 'aiAgent.overview.syncMessage.source_status', 'value'],
  [/^(?:complete|final_update)_lost_race:(.+)$/i, 'aiAgent.overview.syncMessage.complete_lost_race', 'value'],
  [/^fail_lost_race:(.+)$/i, 'aiAgent.overview.syncMessage.fail_lost_race', 'value'],
  [/^Sync job queued \((?:daily|weekly|monthly) refresh\)$/, 'aiAgent.overview.syncMessage.scheduled_queued', 'value'],
  [/^Source paused;/, 'aiAgent.overview.syncStatus.file_paused', 'value'],
  [/^Deleted;/, 'aiAgent.overview.syncStatus.file_deleted', 'value'],
  [/^Storage upload failed:/, 'aiAgent.overview.syncCode.upload_failed', 'value'],
];

/** A code (download_failed, http_503: address) or a source's status (paused, active) in words. */
const codeText = (t: Translate, code: string): string =>
  words(t, `aiAgent.overview.syncStatus.${code}`)
  ?? words(t, `knowledgeBase.files.status.${code}`)
  ?? words(t, `aiAgent.overview.syncCode.source_${code}`)
  ?? syncErrorText(t, code);

/** The message of a log line, '' for a line without one. */
export function syncMessageText(t: Translate, raw: string | null | undefined): string {
  const message = (raw || '').trim();
  if (!message) return '';
  if (Object.prototype.hasOwnProperty.call(MESSAGE, message)) return t(MESSAGE[message]);
  for (const [pattern, key, param] of MESSAGE_PATTERN) {
    const hit = message.match(pattern);
    if (!hit) continue;
    const value = (hit[1] ?? '').trim();
    return t(key, { [param]: param === 'value' && value ? codeText(t, value) : value });
  }
  return /^[a-z0-9_]+(: https?:\/\/\S+)?$/.test(message) ? codeText(t, message) : message;
}
