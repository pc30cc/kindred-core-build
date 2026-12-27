/**
 * The `translation` field of the operators' thread read (GET
 * /api/conversations/:id/messages; docs/visitor-widget/P2B.md §8): of a
 * visitor's message the newest translation into the reader's language, of a
 * reply the operator's own words behind what the visitor reads.
 *
 * Translations are an addition to the thread: a read that fails, or a
 * database before 461b, is a thread without the field. Stored ones stay
 * readable when the plan or the conversation's switch is off. Operators only.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { keyPage, readRowsByKey, type KeyedRowsRead } from '../../lib/pagedRows.js';
import type { TranslationView } from '../../../shared/messageTranslation.js';
import { memberReadingLanguage, readTranslationSettings } from './settings.js';
import { bindToMessage } from './send.js';
import { TRANSLATIONS_TABLE, TranslationSchemaMissingError, translationDbError, translationView, type TranslationRow } from './store.js';

interface ThreadMessage {
  id?: string;
  sender_type?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface ThreadTranslations {
  /** Whether an operator turned translation on here; null when that could not be read. */
  on: boolean | null;
  /** The views, by message id. */
  byMessage: Map<string, TranslationView>;
}

/** What these messages of one website conversation read as for this member. Never throws. */
export async function readMessagesTranslations(
  config: ServerConfig,
  input: { conversationId: string; userId: string; messages: readonly ThreadMessage[] },
): Promise<ThreadTranslations> {
  const none = new Map<string, TranslationView>();
  let on: boolean | null = null;
  try {
    // One primary-key read for every conversation nobody turned it on for.
    const settings = await readTranslationSettings(config, input.conversationId);
    on = settings?.enabled === true;
    if (!settings) return { on, byMessage: none };
    const visitors = input.messages.filter((m) => m.id && m.sender_type === 'contact').map((m) => m.id as string);
    const replies = input.messages.filter((m) => m.id && m.sender_type === 'agent');

    const [inbound, outbound] = await Promise.all([
      visitors.length ? inboundViews(config, input.conversationId, input.userId, visitors) : none,
      replies.length ? outboundViews(config, input.conversationId, replies) : none,
    ]);
    return { on, byMessage: new Map([...inbound, ...outbound]) };
  } catch (err) {
    // Before 461b nobody turned it on.
    if (err instanceof TranslationSchemaMissingError) return { on: false, byMessage: none };
    console.warn('[translation] thread read without translations:', err instanceof Error ? err.message : err);
    return { on, byMessage: none };
  }
}

/** Every translation of a conversation's thread page that `scope` leaves (a page can hold more than one read returns). */
async function translationsWhere(
  config: ServerConfig,
  conversationId: string,
  scope: (query: ReturnType<typeof translationsOf>) => ReturnType<typeof translationsOf>,
): Promise<TranslationRow[]> {
  const read = ((after, size) => keyPage(scope(translationsOf(config, conversationId)), 'id', after, size)) as KeyedRowsRead<TranslationRow>;
  const { data, error } = await readRowsByKey<TranslationRow>('id', read);
  if (error) throw translationDbError('reading a thread\'s translations', error);
  return data;
}

const translationsOf = (config: ServerConfig, conversationId: string) =>
  getServiceClient(config).from(TRANSLATIONS_TABLE).select('*').eq('conversation_id', conversationId);

async function inboundViews(config: ServerConfig, conversationId: string, userId: string, ids: string[]): Promise<Map<string, TranslationView>> {
  const { language } = await memberReadingLanguage(config, userId);
  const rows = await translationsWhere(config, conversationId, (query) => query
    .eq('direction', 'inbound').eq('target_language', language).neq('status', 'pending').in('message_id', ids));
  // Asked for again in another source language: the newest answer is the one shown.
  const newest = new Map<string, TranslationRow>();
  for (const row of rows) {
    const known = newest.get(row.message_id!);
    if (!known || new Date(row.updated_at).getTime() >= new Date(known.updated_at).getTime()) newest.set(row.message_id!, row);
  }
  return new Map([...newest].map(([id, row]) => [id, translationView(row)]));
}

async function outboundViews(config: ServerConfig, conversationId: string, replies: readonly ThreadMessage[]): Promise<Map<string, TranslationView>> {
  // Sent ones by their message; one whose binding did not get written (the
  // server stopped right after the insert) by the send's own key.
  const byKey = new Map(replies.map((m) => [m.metadata?.client_message_id, m.id as string] as const).filter(([key]) => typeof key === 'string'));
  const [bound, reserved] = await Promise.all([
    translationsWhere(config, conversationId, (query) => query.eq('direction', 'outbound').in('message_id', replies.map((m) => m.id as string))),
    byKey.size
      ? translationsWhere(config, conversationId, (query) => query.eq('direction', 'outbound').is('message_id', null).in('send_key', [...byKey.keys()] as string[]))
      : [],
  ]);
  const views = new Map<string, TranslationView>();
  for (const row of reserved) {
    const id = byKey.get(row.send_key!);
    if (!id) continue;
    views.set(id, translationView(row));
    // Tied now, or the row would be cleared away as a reply never sent.
    void bindToMessage(config, { id: row.id, conversationId, messageId: id, clientMessageId: row.send_key! });
  }
  for (const row of bound) views.set(row.message_id!, translationView(row));
  return views;
}
