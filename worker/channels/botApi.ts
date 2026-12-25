/**
 * PROVIDER DIALECT DISPATCHER — Channels Worker.
 *
 * One protocol-neutral surface, one implementation per dialect:
 *   - `telegram-bot`    → Telegram Bot API (Telegram, Bale)
 *   - `whatsapp-cloud`  → Meta Graph API (WhatsApp Cloud API)
 *   - `instagram-graph` → Meta Graph API (Instagram Messaging)
 *   - `x-dm`            → X API v2 (Direct Messages)
 *
 * Job handlers and the provider-operation executor talk ONLY to this
 * interface, so adding a dialect never touches business logic and Core stays
 * completely network-isolated from providers.
 */

import * as telegram from '../../channels/providers/telegram/client.js';
import * as whatsapp from '../../channels/providers/whatsapp/client.js';
import * as instagram from '../../channels/providers/instagram/client.js';
import * as x from '../../channels/providers/x/client.js';
import { pluginErrorKeyOf } from '../../shared/plugins/errorCodes.js';
import { botProvider, type BotProviderDescriptor } from '../../shared/channels/botProviders.js';
import type { BotCredential } from '../../channels/providers/telegram/client.js';
import type { OnPart } from '../../channels/providers/replyParts.js';

export type BotApi = {
  getMe(credential: BotCredential): Promise<{ id: number | string; username: string | null; firstName: string | null }>;
  /**
   * What a valid credential still lacks where the callback is entered by hand
   * (Meta): the number's registration, the account's subscription. Throws when
   * the channel cannot be used without it; `warning` names a step that stays
   * open. Safe to repeat.
   */
  finishSetup?(
    credential: BotCredential,
    options: { registrationPin: string | null },
  ): Promise<{ warning: string | null }>;
  /** The same facts, only read; null where the provider does not say. */
  inspectSetup?(credential: BotCredential): Promise<{ registered: boolean | null; subscribed: boolean | null }>;
  setWebhook(
    credential: BotCredential,
    url: string,
    secretToken: string | null,
    allowedUpdates?: string[] | null,
  ): Promise<void>;
  deleteWebhook(credential: BotCredential): Promise<void>;
  getWebhookInfo(credential: BotCredential): Promise<{
    url: string;
    pending_update_count: number;
    last_error_date?: number;
    last_error_message?: string;
  }>;
  sendMessage(
    credential: BotCredential,
    input: {
      chatId: number | string;
      text: string;
      replyToMessageId?: number;
      parseMode?: 'HTML' | 'MarkdownV2';
      replyMarkup?: Record<string, unknown>;
      onPart?: OnPart;
    },
  ): Promise<{ message_id: number | string }>;
  sendChatAction(credential: BotCredential, chatId: number | string, action?: 'typing'): Promise<void>;
  editMessageText(
    credential: BotCredential,
    input: {
      chatId: number | string;
      messageId: number;
      text: string;
      parseMode?: 'HTML' | 'MarkdownV2';
      replyMarkup?: Record<string, unknown>;
    },
  ): Promise<void>;
  answerCallbackQuery(credential: BotCredential, callbackQueryId: string, text?: string): Promise<void>;
  getFile(credential: BotCredential, fileId: string): Promise<{ file_path: string; file_size?: number }>;
  downloadFile(credential: BotCredential, filePath: string, maxBytes: number): Promise<Uint8Array>;
  sendMedia(
    credential: BotCredential,
    input: { chatId: number | string; kind: string; url: string; fileName?: string | null; caption?: string | null; onPart?: OnPart },
  ): Promise<{ message_id: number | string }>;
  /**
   * Optional bytes-upload path. Present only for dialects that accept a
   * multipart upload (Telegram / Bale). When available the worker prefers it,
   * because it removes the requirement that OUR host be publicly fetchable by
   * the provider.
   */
  sendMediaBytes?(
    credential: BotCredential,
    input: {
      chatId: number | string;
      kind: string;
      bytes: Uint8Array;
      fileName?: string | null;
      mimeType?: string | null;
      caption?: string | null;
      onPart?: OnPart;
    },
  ): Promise<{ message_id: number | string }>;
  setMyName(credential: BotCredential, name: string): Promise<void>;
  setMyShortDescription(credential: BotCredential, value: string): Promise<void>;
  setMyDescription(credential: BotCredential, value: string): Promise<void>;
  setMyCommands(credential: BotCredential, commands: Array<{ command: string; description: string }>): Promise<void>;
  getUserProfilePhotoFileId(credential: BotCredential, userId: string | number): Promise<string | null>;
  /**
   * Who a customer is, in one question, where a message does not say
   * (`messagesNameSender` of botProviders.ts); null when it is not told. A
   * lookup that was not answered is thrown.
   */
  getUserProfile?(
    credential: BotCredential,
    userId: string | number,
  ): Promise<{ name: string | null; username: string | null; photo: string | null } | null>;
};

const TELEGRAM_API: BotApi = {
  getMe: telegram.getMe,
  setWebhook: (c, url, secret, allowed) => telegram.setWebhook(c, url, secret, allowed),
  deleteWebhook: telegram.deleteWebhook,
  getWebhookInfo: telegram.getWebhookInfo,
  sendMessage: telegram.sendMessage,
  sendChatAction: (c, chatId, action) => telegram.sendChatAction(c, chatId, action),
  editMessageText: async (c, input) => {
    await telegram.editMessageText(c, input);
  },
  answerCallbackQuery: async (c, id, text) => {
    await telegram.answerCallbackQuery(c, id, text);
  },
  getFile: telegram.getFile,
  downloadFile: telegram.downloadFile,
  sendMedia: telegram.sendMedia,
  sendMediaBytes: telegram.sendMediaBytes,
  setMyName: telegram.setMyName,
  setMyShortDescription: telegram.setMyShortDescription,
  setMyDescription: telegram.setMyDescription,
  setMyCommands: telegram.setMyCommands,
  getUserProfilePhotoFileId: telegram.getUserProfilePhotoFileId,
};

const WHATSAPP_API: BotApi = {
  getMe: whatsapp.getMe,
  finishSetup: whatsapp.finishSetup,
  inspectSetup: whatsapp.inspectSetup,
  setWebhook: async () => whatsapp.setWebhook(),
  deleteWebhook: async () => whatsapp.deleteWebhook(),
  getWebhookInfo: async () => whatsapp.getWebhookInfo(),
  sendMessage: whatsapp.sendMessage,
  sendChatAction: async () => whatsapp.sendChatAction(),
  editMessageText: async () => whatsapp.editMessageText(),
  answerCallbackQuery: async () => whatsapp.answerCallbackQuery(),
  getFile: whatsapp.getFile,
  downloadFile: whatsapp.downloadFile,
  sendMedia: whatsapp.sendMedia,
  setMyName: async () => whatsapp.setMyName(),
  setMyShortDescription: whatsapp.setMyShortDescription,
  setMyDescription: whatsapp.setMyDescription,
  setMyCommands: async () => whatsapp.setMyCommands(),
  getUserProfilePhotoFileId: async () => whatsapp.getUserProfilePhotoFileId(),
};

const INSTAGRAM_API: BotApi = {
  getMe: instagram.getMe,
  finishSetup: instagram.finishSetup,
  inspectSetup: instagram.inspectSetup,
  setWebhook: async () => instagram.setWebhook(),
  deleteWebhook: async () => instagram.deleteWebhook(),
  getWebhookInfo: async () => instagram.getWebhookInfo(),
  sendMessage: instagram.sendMessage,
  sendChatAction: (c, chatId) => instagram.sendChatAction(c, chatId),
  editMessageText: async () => instagram.editMessageText(),
  answerCallbackQuery: async () => instagram.answerCallbackQuery(),
  getFile: instagram.getFile,
  downloadFile: instagram.downloadFile,
  sendMedia: instagram.sendMedia,
  setMyName: async () => instagram.setMyName(),
  setMyShortDescription: async () => instagram.setMyShortDescription(),
  setMyDescription: async () => instagram.setMyDescription(),
  setMyCommands: async () => instagram.setMyCommands(),
  getUserProfilePhotoFileId: async (c, userId) => (await instagram.getUserProfile(c, userId))?.photo ?? null,
  getUserProfile: instagram.getUserProfile,
};

const X_API: BotApi = {
  getMe: x.getMe,
  setWebhook: async () => x.setWebhook(),
  deleteWebhook: async () => x.deleteWebhook(),
  getWebhookInfo: async () => x.getWebhookInfo(),
  sendMessage: x.sendMessage,
  sendChatAction: async () => x.sendChatAction(),
  editMessageText: async () => x.editMessageText(),
  answerCallbackQuery: async () => x.answerCallbackQuery(),
  getFile: x.getFile,
  downloadFile: x.downloadFile,
  sendMedia: x.sendMedia,
  setMyName: async () => x.setMyName(),
  setMyShortDescription: async () => x.setMyShortDescription(),
  setMyDescription: async () => x.setMyDescription(),
  setMyCommands: async () => x.setMyCommands(),
  getUserProfilePhotoFileId: x.getUserProfilePhotoFileId,
};

/** Meta's words for a customer who has not written for 24 hours, whatever number it gives with them. */
const WINDOW_CLOSED = /outside (?:of )?(?:the )?allowed window/i;

/**
 * The code a refusal is stored and shown under (shared/plugins/errorCodes.ts):
 * the one its client gave it, else the provider's HTTP status.
 */
export function providerErrorCode(provider: string, err: telegram.TelegramApiError): string {
  const code = err.reason ?? `${provider}_${err.httpStatus}`;
  return WINDOW_CLOSED.test(err.message) && pluginErrorKeyOf(code) !== 'delivery_failed' ? `${provider}_window_closed` : code;
}

export function botApiFor(provider: string | BotProviderDescriptor): BotApi {
  const descriptor = typeof provider === 'string' ? botProvider(provider) : provider;
  if (descriptor.dialect === 'whatsapp-cloud') return WHATSAPP_API;
  if (descriptor.dialect === 'instagram-graph') return INSTAGRAM_API;
  if (descriptor.dialect === 'x-dm') return X_API;
  return TELEGRAM_API;
}
