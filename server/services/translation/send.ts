/**
 * A translation on its way out (docs/visitor-widget/P2B.md §6.2 and §6.3):
 * reserved for one send, tied to its message, corrected before that. No
 * function here calls the AI: a send only takes a stored, ready result.
 *
 * `send_key` is the send's client_message_id, written before the message: two
 * sends of one translation cannot both become messages (a second key is
 * refused), and two requests of one send are collapsed by the messages' own
 * unique key (migration 070).
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { translationFinalText, type TranslationRefusal } from '../../../shared/messageTranslation.js';
import { missingParts } from '../../../shared/translationProtect.js';
import { TRANSLATIONS_TABLE, TranslationSchemaMissingError, translationDbError, type TranslationRow } from './store.js';

/** A send that reserved a translation and never wrote its message gives it up after this long. */
const RESERVATION_MS = 60_000;

export type TranslationRefused = { ok: false; status: number; code: TranslationRefusal };
const refused = (status: number, code: TranslationRefusal): TranslationRefused => ({ ok: false, status, code });

interface OwnTranslation { id: string; workspaceId: string; conversationId?: string; userId: string }

async function readOwn(config: ServerConfig, of: OwnTranslation): Promise<TranslationRow | null> {
  let read = getServiceClient(config).from(TRANSLATIONS_TABLE).select('*')
    .eq('id', of.id).eq('workspace_id', of.workspaceId).eq('direction', 'outbound').eq('created_by', of.userId);
  if (of.conversationId) read = read.eq('conversation_id', of.conversationId);
  const { data, error } = await read.maybeSingle();
  if (error) throw translationDbError('reading a translation', error);
  return (data as TranslationRow | null) ?? null;
}

/**
 * Whether another send holds the row: it is tied to a message, or its key is
 * recent, or a message carries that key (the binding is then written now).
 */
async function heldByAnother(config: ServerConfig, row: TranslationRow, ownKey: string | null): Promise<boolean> {
  if (row.send_key && row.send_key === ownKey) return false;
  if (row.message_id) return true;
  if (!row.send_key) return false;
  if (Date.now() - new Date(row.send_key_at ?? 0).getTime() < RESERVATION_MS) return true;
  const { data, error } = await getServiceClient(config).from('conversation_messages').select('id')
    .eq('conversation_id', row.conversation_id).filter('metadata->>client_message_id', 'eq', row.send_key).maybeSingle();
  if (error) throw translationDbError('looking for a sent translation', error);
  if (!data) return false;
  await bindToMessage(config, { id: row.id, conversationId: row.conversation_id, messageId: (data as { id: string }).id, clientMessageId: row.send_key });
  return true;
}

/**
 * Takes a ready translation for the send `clientMessageId`. One conditional
 * write: of two sends at once one gets it, and a correction saved in between
 * is seen.
 */
export async function reserveForSend(
  config: ServerConfig,
  input: { id: string; workspaceId: string; conversationId: string; userId: string; body: string; clientMessageId: string },
): Promise<{ ok: true; row: TranslationRow } | TranslationRefused> {
  try {
    for (let tries = 0; tries < 3; tries += 1) {
      const row = await readOwn(config, input);
      if (!row) return refused(404, 'translation_not_found');
      if (await heldByAnother(config, row, input.clientMessageId)) return refused(409, 'translation_already_sent');
      if (row.status !== 'ready') return refused(409, 'translation_not_ready');
      if (input.body !== translationFinalText(row)) return refused(409, 'translation_changed');
      // This very send, tied by a request beside this one: the insert finds its message.
      const own = row.send_key === input.clientMessageId;
      if (own && row.message_id) return { ok: true, row };
      const now = new Date().toISOString();
      const write = getServiceClient(config).from(TRANSLATIONS_TABLE)
        .update({ send_key: input.clientMessageId, send_key_at: now, updated_at: now })
        .eq('id', row.id).eq('status', 'ready').is('message_id', null);
      // A correction takes the key away, so a key still there says the text is
      // the one read; without it, nothing may have changed since.
      const { data, error } = await (own ? write.eq('send_key', input.clientMessageId) : write.eq('updated_at', row.updated_at)).select('*');
      if (error) throw translationDbError('reserving a translation', error);
      const taken = (data as TranslationRow[] | null)?.[0];
      if (taken) return { ok: true, row: taken };
      // Changed between the read and the write: look again.
    }
    return refused(409, 'translation_changed');
  } catch (err) {
    if (err instanceof TranslationSchemaMissingError) return refused(404, 'translation_not_found');
    console.warn('[translation] not reserved:', err instanceof Error ? err.message : err);
    return refused(503, 'translation_unavailable');
  }
}

/** The message was not written: the translation can be corrected or sent again. Never throws. */
export async function releaseReservation(config: ServerConfig, input: { id: string; clientMessageId: string }): Promise<void> {
  const { error } = await getServiceClient(config).from(TRANSLATIONS_TABLE)
    .update({ send_key: null, send_key_at: null, updated_at: new Date().toISOString() })
    .eq('id', input.id).eq('send_key', input.clientMessageId).is('message_id', null);
  if (error) console.warn('[translation] reservation not given back:', (error as { code?: string }).code ?? '');
}

/**
 * Ties the reserved translation to the message that was sent, once (a replay
 * finds nothing left to write). Never throws: the message stands without it,
 * and the thread read finds the row by its key.
 */
export async function bindToMessage(config: ServerConfig, input: { id: string; conversationId: string; messageId: string; clientMessageId: string }): Promise<void> {
  const { error } = await getServiceClient(config).from(TRANSLATIONS_TABLE)
    .update({ message_id: input.messageId, updated_at: new Date().toISOString() })
    .eq('id', input.id).eq('conversation_id', input.conversationId).eq('direction', 'outbound').eq('status', 'ready')
    .eq('send_key', input.clientMessageId).is('message_id', null);
  if (error) console.warn('[translation] not tied to its message:', input.messageId, (error as { code?: string }).code ?? '');
}

/**
 * A repeated send whose message is there: ties the caller's own translation
 * to it also when the reservation was given up meanwhile (the message's own
 * answer was lost), or the thread would no longer know what the operator
 * wrote. Never throws.
 */
export async function bindReplay(
  config: ServerConfig,
  input: { id: string; workspaceId: string; conversationId: string; userId: string; body: string; messageId: string; clientMessageId: string },
): Promise<void> {
  try {
    const row = await readOwn(config, input);
    if (row && row.status === 'ready' && !row.message_id && !row.send_key && translationFinalText(row) === input.body) {
      const now = new Date().toISOString();
      const { error } = await getServiceClient(config).from(TRANSLATIONS_TABLE)
        .update({ send_key: input.clientMessageId, send_key_at: now, updated_at: now })
        .eq('id', row.id).eq('status', 'ready').is('message_id', null).is('send_key', null).eq('updated_at', row.updated_at);
      if (error) throw translationDbError('reserving a sent translation', error);
    }
  } catch (err) {
    console.warn('[translation] replay not reserved:', err instanceof Error ? err.message : err);
  }
  await bindToMessage(config, input);
}

/** Whether the database itself said that a write did not happen; anything else (a lost connection, a proxy) leaves it open. */
export function writeWasRefused(error: unknown): boolean {
  const code = String((error as { code?: unknown } | null)?.code ?? '');
  return /^[0-9A-Z]{5}$/.test(code) && !code.startsWith('08');
}

/** The operator's correction of a translation that was not sent. No AI, no charge. */
export async function correctTranslation(
  config: ServerConfig,
  input: { id: string; workspaceId: string; userId: string; text: string },
): Promise<{ ok: true; row: TranslationRow; missing: string[] } | TranslationRefused> {
  for (let tries = 0; tries < 3; tries += 1) {
    const row = await readOwn(config, input);
    if (!row) return refused(404, 'translation_not_found');
    if (await heldByAnother(config, row, null)) return refused(409, 'translation_already_sent');
    if (row.status !== 'ready') return refused(409, 'translation_not_ready');
    const { data, error } = await getServiceClient(config).from(TRANSLATIONS_TABLE)
      .update({
        corrected_text: input.text === row.translated_text ? null : input.text,
        // A send that gave up long ago no longer holds it.
        send_key: null, send_key_at: null,
        updated_by: input.userId, updated_at: new Date().toISOString(),
      })
      .eq('id', row.id).eq('status', 'ready').is('message_id', null).eq('updated_at', row.updated_at).select('*');
    if (error) throw translationDbError('saving a correction', error);
    const saved = (data as TranslationRow[] | null)?.[0];
    if (saved) return { ok: true, row: saved, missing: missingParts(row.source_text ?? '', input.text) };
  }
  return refused(409, 'translation_changed');
}
