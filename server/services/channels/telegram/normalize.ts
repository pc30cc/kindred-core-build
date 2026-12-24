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
import { sharedContentText } from '../sharedContent.js';

const MAX_TEXT_LENGTH = 8000;
const MAX_NAME_LENGTH = 120;
const MAX_FILE_REFERENCE_LENGTH = 4096;

export function sanitizeText(input: unknown, max = MAX_TEXT_LENGTH): string {
  if (typeof input !== 'string') return '';
  return input
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, max);
}

/**
 * What names a file: a provider's own file id, or the address of the media
 * (Instagram, X). Null for what is none, or longer than either ever is.
 */
function fileReference(value: unknown): string | null {
  const id = typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  return id && id.length <= MAX_FILE_REFERENCE_LENGTH ? id : null;
}

/** `locale`: the platform's language, for the line on what cannot be shown. */
type Ctx = { workspaceId: string; integrationId: string; provider?: string; locale?: string };

/** The parts of a message read below. */
type BotFile = { file_id?: unknown; file_name?: unknown; mime_type?: unknown; file_size?: number };
type BotMessage = {
  chat?: { id?: unknown; type?: unknown };
  from?: {
    id?: unknown;
    first_name?: unknown;
    last_name?: unknown;
    username?: unknown;
    language_code?: unknown;
    is_premium?: unknown;
    is_bot?: unknown;
  };
  date?: number;
  text?: unknown;
  caption?: unknown;
  photo?: BotFile[];
  document?: BotFile;
  voice?: BotFile;
  audio?: BotFile;
  video?: BotFile;
  video_note?: BotFile;
};

export function normalizeTelegramUpdate(
  update: Record<string, unknown>,
  ctx: Ctx,
): NormalizedInboundMessage | null {
  const message = (update?.message ?? update?.edited_message) as BotMessage | undefined;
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
    const fileId = fileReference(largest?.file_id);
    if (fileId) attachments.push({ fileId, kind: 'photo', size: largest.file_size ?? null });
  }
  for (const [kind, key] of [
    ['document', 'document'],
    ['voice', 'voice'],
    ['audio', 'audio'],
    ['video', 'video'],
    ['video', 'video_note'],
  ] as const) {
    const media = message[key];
    const fileId = fileReference(media?.file_id);
    if (fileId) {
      attachments.push({
        fileId,
        kind,
        fileName: sanitizeText(media.file_name, MAX_NAME_LENGTH) || null,
        mimeType: sanitizeText(media.mime_type, 120) || null,
        size: media.file_size ?? null,
      });
    }
  }

  let text = sanitizeText(message.text ?? message.caption);
  // A place that moves arrives again and again as an edit: only the message.
  if (!text && attachments.length === 0 && update.message) text = sanitizeText(sharedContentText(message, ctx.locale));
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
