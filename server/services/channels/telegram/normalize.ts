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
import { contactCardText, placeText, pollText, type MessageNotice } from '../messageParts.js';
import { TELEGRAM_CALLBACK_PREFIX } from './menu.js';

/** An update as the Bot API sends it, or as the toBotUpdate.ts of WhatsApp and Instagram shape theirs. */
export type BotUpdate = Record<string, unknown> & { message?: Record<string, unknown> };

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
export function pressedButtonAsMessage(update: BotUpdate, provider: string): BotUpdate {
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

/** Messages of Telegram that hold something for people, which it does not give to a bot. */
const NOT_FOR_BOTS = ['story', 'paid_media', 'game', 'checklist'] as const;

type Place = { latitude?: unknown; longitude?: unknown };
type ContactCard = { first_name?: unknown; last_name?: unknown; phone_number?: unknown };
type BotFile = { file_id?: string; file_size?: number | null; file_name?: unknown; mime_type?: unknown };

/** The parts of a message that are neither words nor a file, as Telegram names them. */
type OtherParts = {
  location?: Place;
  /** A place with a name; its bare `location` is given beside it as well. */
  venue?: { location?: Place; title?: unknown; address?: unknown };
  /** whatsapp/toBotUpdate.ts gives all the cards of a message, Telegram has one. */
  contact?: ContactCard | ContactCard[];
  poll?: { question?: unknown; options?: unknown };
  dice?: { emoji?: unknown };
};

type BotMessage = OtherParts & Partial<Record<(typeof NOT_FOR_BOTS)[number], unknown>> & {
  chat?: { id?: string | number | null; type?: unknown };
  from?: {
    id?: string | number;
    /** The provider's other id of the same person (whatsapp/toBotUpdate.ts). */
    user_ref?: unknown;
    first_name?: unknown;
    last_name?: unknown;
    username?: unknown;
    language_code?: unknown;
    is_premium?: unknown;
    is_bot?: unknown;
  };
  date?: number;
  text?: string;
  caption?: string;
  photo?: BotFile[];
  sticker?: BotFile & { is_animated?: boolean; is_video?: boolean; thumbnail?: BotFile; thumb?: BotFile; emoji?: string };
  document?: BotFile;
  voice?: BotFile;
  audio?: BotFile;
  video?: BotFile;
  video_note?: BotFile;
  animation?: BotFile;
  /** What a message of WhatsApp or Instagram needs said about it (their toBotUpdate.ts). */
  notice?: MessageNotice;
};

function otherPartsText(message: OtherParts, isEdit: boolean): string[] {
  const { location, title, address } = message.venue ?? { location: message.location, title: null, address: null };
  const parts = [
    // Somebody's live location is one message, edited every few seconds.
    location && !isEdit ? placeText({ ...location, name: title, address }) : null,
    ...[message.contact ?? []].flat().map((card) => contactCardText({
      name: [card.first_name, card.last_name].filter(Boolean).join(' '),
      phones: [card.phone_number].flat(),
    })),
    message.poll ? pollText(message.poll) : null,
    typeof message.dice?.emoji === 'string' ? message.dice.emoji : null,
  ];
  return parts.filter((part): part is string => !!part);
}

export function normalizeTelegramUpdate(update: BotUpdate, ctx: Ctx): NormalizedInboundMessage | null {
  const message = (update?.message ?? update?.edited_message) as BotMessage | undefined;
  // Bale sends the same envelope but has been observed to serialize
  // `update_id` as a string, so accept both shapes.
  const updateId = update?.update_id;
  if (!message || (typeof updateId !== 'number' && typeof updateId !== 'string')) return null;

  const chatId = message.chat?.id;
  if (chatId === undefined || chatId === null) return null;

  const from = message.from ?? {};
  const name = [from.first_name, from.last_name].filter(Boolean).join(' ');

  const attachments: NormalizedInboundMessage['attachments'] = [];
  if (Array.isArray(message.photo) && message.photo.length) {
    const largest = message.photo[message.photo.length - 1];
    attachments.push({ fileId: largest.file_id, kind: 'photo', size: largest.file_size ?? null });
  }
  // A moving sticker is a format no browser draws; its preview is a picture.
  const sticker = message.sticker;
  const stickerPicture = sticker?.is_animated || sticker?.is_video ? sticker.thumbnail ?? sticker.thumb : sticker;
  if (stickerPicture?.file_id) {
    attachments.push({ fileId: stickerPicture.file_id, kind: 'photo', size: stickerPicture.file_size ?? null });
  }
  for (const [kind, media] of [
    // An animation comes as a document too, for bots that do not know the word.
    ['document', message.document],
    ['voice', message.voice],
    ['audio', message.audio],
    ['video', message.video ?? message.video_note ?? (message.document ? null : message.animation)],
  ] as const) {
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

  const text = sanitizeText([
    message.text ?? message.caption,
    ...otherPartsText(message, message !== update.message),
    sticker && !stickerPicture?.file_id ? sticker.emoji : null,
  ].filter(Boolean).join('\n'));
  const notice: MessageNotice | null = message.notice
    ?? (NOT_FOR_BOTS.some((kind) => message[kind]) ? { kind: 'unsupported' } : null);
  if (!text && attachments.length === 0 && !notice) return null;

  return {
    provider: ctx.provider ?? 'telegram',
    workspaceId: ctx.workspaceId,
    integrationId: ctx.integrationId,
    providerEventId: String(updateId),
    externalChatId: String(chatId),
    externalUserId: from.id ? String(from.id) : null,
    externalUserRef: sanitizeText(from.user_ref, MAX_NAME_LENGTH) || null,
    senderName: sanitizeText(name, MAX_NAME_LENGTH) || null,
    senderUsername: sanitizeText(from.username, MAX_NAME_LENGTH) || null,
    senderLanguage: sanitizeText(from.language_code, 10) || null,
    senderProfile: {
      firstName: sanitizeText(from.first_name, MAX_NAME_LENGTH) || null,
      lastName: sanitizeText(from.last_name, MAX_NAME_LENGTH) || null,
      isPremium: from.is_premium === true,
      isBot: from.is_bot === true,
      chatType: sanitizeText(message.chat?.type, 32) || null,
    },
    text,
    attachments,
    notice,
    sentAt: message.date ? new Date(message.date * 1000).toISOString() : null,
  };
}
