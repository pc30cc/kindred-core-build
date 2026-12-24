/**
 * Bot API update → provider-neutral inbound message.
 *
 * Shared by every Telegram-compatible provider (Telegram, Bale): the update
 * envelope is identical, so only the `provider` tag differs.
 *
 * All text is length-capped and control characters stripped before it can
 * reach the database, the Inbox UI or an AI prompt. Unsupported update kinds
 * return null so the worker can complete the job as "ignored" instead of
 * retrying forever.
 */

import type { NormalizedInboundMessage } from '../inboundProcessing.js';
import { botProvider } from '../../../../shared/channels/botProviders.js';
import { TELEGRAM_CALLBACK_PREFIX } from './menu.js';

const MAX_TEXT_LENGTH = 8000;
const MAX_NAME_LENGTH = 120;

export function sanitizeText(input: unknown, max = MAX_TEXT_LENGTH): string {
  if (typeof input !== 'string') return '';
  return input
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, max);
}

/** A pressed button as whatsapp/ and instagram/toBotUpdate.ts report it. */
type PressedButton = { data?: unknown; title?: unknown; from?: unknown; message?: Record<string, unknown> };

/**
 * A button of WhatsApp or Instagram that is not one of our menu screens'
 * (`tg:…`), as the message it stands for.
 *
 * The main menu is a reply keyboard, whose buttons come back there as a press
 * carrying their own label; and a template's quick reply or an ice breaker
 * set up at Meta carries whatever its author put behind it. Both are what
 * the customer says, so they go the way of a written message: a label of the
 * menu opens its screen (runtime.ts), anything else reaches the AI or the
 * team. Telegram and Bale send a keyboard button as text already, and a press
 * only for a button of ours.
 */
export function pressedButtonAsMessage(update: Record<string, unknown>, provider: string): Record<string, unknown> {
  const pressed = update.callback_query as PressedButton | null | undefined;
  if (!pressed || botProvider(provider).keyboardStyle === 'telegram') return update;
  const data = sanitizeText(pressed.data);
  if (data.startsWith(TELEGRAM_CALLBACK_PREFIX)) return update;
  // What the button said. Its label is cut to 20 characters on the way out,
  // and is then the beginning of the whole one.
  const title = sanitizeText(pressed.title);
  const text = title && !data.startsWith(title) ? title : data;
  return { update_id: update.update_id, message: { ...pressed.message, from: pressed.from, text } };
}

type Ctx = { workspaceId: string; integrationId: string; provider?: string };

export function normalizeTelegramUpdate(
  update: Record<string, any>,
  ctx: Ctx,
): NormalizedInboundMessage | null {
  const message = update?.message ?? update?.edited_message;
  // Bale sends the same envelope but has been observed to serialize
  // `update_id` as a string, so accept both shapes.
  const updateId = update?.update_id;
  if (!message || (typeof updateId !== 'number' && typeof updateId !== 'string')) return null;

  const chatId = message?.chat?.id;
  if (chatId === undefined || chatId === null) return null;

  const from = message.from ?? {};
  const name = [from.first_name, from.last_name].filter(Boolean).join(' ');

  const attachments: NormalizedInboundMessage['attachments'] = [];
  if (Array.isArray(message.photo) && message.photo.length) {
    const largest = message.photo[message.photo.length - 1];
    attachments.push({ fileId: largest.file_id, kind: 'photo', size: largest.file_size ?? null });
  }
  for (const [kind, key] of [
    ['document', 'document'],
    ['voice', 'voice'],
    ['audio', 'audio'],
    ['video', 'video'],
  ] as const) {
    const media = message[key];
    if (media?.file_id) {
      attachments.push({
        fileId: media.file_id,
        kind,
        fileName: sanitizeText(media.file_name, MAX_NAME_LENGTH) || null,
        mimeType: sanitizeText(media.mime_type, 120) || null,
        size: media.file_size ?? null,
      });
    }
  }

  const text = sanitizeText(message.text ?? message.caption);
  if (!text && attachments.length === 0) return null;

  return {
    provider: ctx.provider ?? 'telegram',
    workspaceId: ctx.workspaceId,
    integrationId: ctx.integrationId,
    providerEventId: String(updateId),
    externalChatId: String(chatId),
    externalUserId: from.id ? String(from.id) : null,
    senderName: sanitizeText(name, MAX_NAME_LENGTH) || null,
    senderUsername: sanitizeText(from.username, MAX_NAME_LENGTH) || null,
    senderLanguage: sanitizeText(from.language_code, 10) || null,
    senderProfile: {
      firstName: sanitizeText(from.first_name, MAX_NAME_LENGTH) || null,
      lastName: sanitizeText(from.last_name, MAX_NAME_LENGTH) || null,
      isPremium: from.is_premium === true,
      isBot: from.is_bot === true,
      chatType: sanitizeText(message?.chat?.type, 32) || null,
    },
    text,
    attachments,
    sentAt: message.date ? new Date(message.date * 1000).toISOString() : null,
  };
}
