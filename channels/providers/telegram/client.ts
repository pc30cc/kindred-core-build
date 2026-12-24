/**
 * Minimal, hardened Telegram Bot API client.
 *
 * - The bot token is passed in by the caller after decryption and is NEVER
 *   logged, echoed, or persisted in plaintext.
 * - Errors are normalized so the worker can distinguish retryable transport /
 *   rate-limit failures from permanent 4xx rejections.
 */

import { redactToken } from '../../../shared/channels/redact.js';
import { BoundedFetchError, fetchBytesBounded } from '../../../shared/net/boundedFetch.js';
import { LostAnswerError, TelegramApiError, transportFailure } from '../apiError.js';
import { sendInOrder, splitText, type OnPart, type ReplyMessage } from '../replyParts.js';

export { redactToken, TelegramApiError };

const TELEGRAM_API_ROOT = 'https://api.telegram.org';
const DEFAULT_TIMEOUT_MS = 15_000;

/**
 * A bot credential plus the API root it belongs to.
 *
 * Bale (بله) speaks the same Bot API on a different host, so every function
 * here accepts either a bare Telegram token (legacy call sites) or an
 * explicit `{ token, apiRoot }` pair. NOTHING else in this file is
 * provider-specific — capability differences live in
 * `shared/channels/botProviders.ts`.
 */
export type BotCredential =
  | string
  | {
      token: string;
      apiRoot?: string | null;
      /** X only, whose tokens end: the next credential, for one the provider has just refused. */
      renew?: (refused: string) => Promise<string>;
    };

function credentialParts(credential: BotCredential): { token: string; apiRoot: string } {
  if (typeof credential === 'string') return { token: credential, apiRoot: TELEGRAM_API_ROOT };
  return {
    token: credential.token,
    apiRoot: (credential.apiRoot || TELEGRAM_API_ROOT).replace(/\/+$/, ''),
  };
}

/**
 * Maps a bounded media-download failure (shared/net/boundedFetch.ts) onto the
 * dispatcher's TelegramApiError contract, preserving retryability: provider
 * 5xx/429/timeouts retry, policy rejections and oversize bodies do not.
 */
export function mediaDownloadError(err: unknown, label: string): unknown {
  if (!(err instanceof BoundedFetchError)) return err;
  if (err.reason === 'http_status') {
    const status = err.status ?? 502;
    return new TelegramApiError(`${label} media download failed [${status}]`, status, null, null, status >= 500 || status === 429);
  }
  if (err.reason === 'too_large') return new TelegramApiError(`${label} media exceeds allowed size`, 413, null, null, false);
  if (err.reason === 'timeout' || err.reason === 'dns_failure') {
    return new TelegramApiError(`${label} media download failed (${err.reason})`, 504, null, null, true);
  }
  return new TelegramApiError(`${label} media URL rejected (${err.reason})`, 400, null, null, false);
}

/** The Bot API response envelope, as far as it is read here. */
type TelegramEnvelope<T> = {
  ok?: boolean;
  result?: T;
  error_code?: number;
  description?: unknown;
  parameters?: { retry_after?: number };
} | null;

const lostOn = (method: string, response: Response | null, err: unknown) =>
  transportFailure(`Telegram transport failure on ${method}: ${redactToken(String((err as Error)?.message || err))}`, response);

export async function callTelegram<T = unknown>(
  botToken: BotCredential,
  method: string,
  body?: Record<string, unknown>,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<T> {
  const { token, apiRoot } = credentialParts(botToken);

  let response: Response | null = null;
  let raw: string;
  try {
    response = await fetch(`${apiRoot}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    raw = await response.text();
  } catch (err) {
    throw lostOn(method, response, err);
  }

  let parsed: TelegramEnvelope<T> = null;
  try {
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    /* non-JSON body handled below */
  }

  // Telegram reports failures inside the body as well as via HTTP status.
  if (!response.ok || !parsed?.ok) {
    const errorCode: number | null = parsed?.error_code ?? null;
    const retryAfter: number | null = parsed?.parameters?.retry_after ?? null;
    const description = redactToken(String(parsed?.description ?? raw ?? 'unknown error')).slice(0, 500);
    const retryable =
      response.status === 429 ||
      response.status >= 500 ||
      errorCode === 429 ||
      (errorCode ?? 0) >= 500;

    throw new TelegramApiError(
      `Telegram ${method} failed [${response.status}]: ${description}`,
      response.status,
      errorCode,
      retryAfter,
      retryable,
    );
  }

  return parsed.result as T;
}

export type TelegramBotIdentity = {
  id: number;
  username: string | null;
  firstName: string | null;
};

export async function getMe(botToken: BotCredential): Promise<TelegramBotIdentity> {
  const me = await callTelegram<{ id: number; username?: string; first_name?: string }>(botToken, 'getMe');
  return { id: me.id, username: me.username ?? null, firstName: me.first_name ?? null };
}

export async function setWebhook(
  botToken: BotCredential,
  url: string,
  secretToken: string | null,
  allowedUpdates: string[] | null = ['message', 'edited_message', 'callback_query'],
): Promise<void> {
  // Providers without a secret-token mechanism (Bale) reject unknown fields,
  // so optional parameters are omitted rather than sent as null.
  await callTelegram(botToken, 'setWebhook', {
    url,
    ...(secretToken ? { secret_token: secretToken } : {}),
    ...(allowedUpdates ? { allowed_updates: allowedUpdates } : {}),
    drop_pending_updates: false,
  });
}

export async function deleteWebhook(botToken: BotCredential): Promise<void> {
  await callTelegram(botToken, 'deleteWebhook', { drop_pending_updates: false });
}

export type TelegramWebhookInfo = {
  url: string;
  pending_update_count: number;
  last_error_date?: number;
  last_error_message?: string;
  ip_address?: string;
};

export async function getWebhookInfo(botToken: BotCredential): Promise<TelegramWebhookInfo> {
  return callTelegram<TelegramWebhookInfo>(botToken, 'getWebhookInfo');
}

/** What the Bot API takes in one message and in one caption. Counted in UTF-16 units, never fewer than it counts. */
const TEXT_LIMIT = 4096;
const CAPTION_LIMIT = 1024;
const units = (character: string) => character.length;

/** A text longer than one message goes out as several, the keyboard under the last. */
export async function sendMessage(
  botToken: BotCredential,
  input: {
    chatId: number | string;
    text: string;
    replyToMessageId?: number;
    /** Telegram formatting mode. Only pass it for text we generated ourselves: it is never cut, which could break its markup. */
    parseMode?: 'HTML' | 'MarkdownV2';
    /** Inline / reply keyboard payload, already shaped for the Bot API. */
    replyMarkup?: Record<string, unknown>;
    onPart?: OnPart;
  },
): Promise<{ message_id: number }> {
  const sent = await sendInOrder(messagesOf(botToken, input), input.onPart);
  return sent[sent.length - 1];
}

/** The messages one text needs, the keyboard under the last. */
function messagesOf(botToken: BotCredential, input: Parameters<typeof sendMessage>[1]): ReplyMessage<{ message_id: number }>[] {
  const parts = input.parseMode || input.text.length <= TEXT_LIMIT
    ? [{ text: input.text, left: '' }]
    : splitText(input.text, TEXT_LIMIT, units);
  return parts.map(({ text, left }, index) => ({
    left,
    send: () =>
      callTelegram(botToken, 'sendMessage', {
        chat_id: input.chatId,
        text,
        reply_to_message_id: index === 0 ? input.replyToMessageId : undefined,
        parse_mode: input.parseMode,
        reply_markup: left ? undefined : input.replyMarkup,
        disable_web_page_preview: true,
      }),
  }));
}

/**
 * Shows the native "typing…" bubble. Best-effort only: a failure here must
 * never block the actual reply, so callers should ignore rejections.
 */
export async function sendChatAction(
  botToken: BotCredential,
  chatId: number | string,
  action: 'typing' | 'upload_photo' | 'upload_document' = 'typing',
): Promise<void> {
  await callTelegram(botToken, 'sendChatAction', { chat_id: chatId, action });
}


export async function getFile(botToken: BotCredential, fileId: string): Promise<{ file_path: string; file_size?: number }> {
  return callTelegram(botToken, 'getFile', { file_id: fileId });
}

/** Largest available size of the user's current profile photo, if any. */
export async function getUserProfilePhotoFileId(
  botToken: BotCredential,
  userId: string | number,
): Promise<string | null> {
  const photos = await callTelegram<{ total_count: number; photos: Array<Array<{ file_id: string }>> }>(
    botToken,
    'getUserProfilePhotos',
    { user_id: userId, limit: 1 },
  );
  const sizes = photos?.photos?.[0];
  if (!Array.isArray(sizes) || sizes.length === 0) return null;
  return sizes[sizes.length - 1]?.file_id ?? null;
}


export async function downloadFile(
  botToken: BotCredential,
  filePath: string,
  maxBytes: number,
): Promise<Uint8Array> {
  const { token, apiRoot } = credentialParts(botToken);
  try {
    // `apiRoot` is the configured Bot API host (possibly a self-hosted Bot
    // API server on a private address), so no public-address policy applies
    // here; the body is streamed with a hard byte cap instead of being
    // buffered whole before the size check.
    const { bytes } = await fetchBytesBounded(`${apiRoot}/file/bot${token}/${filePath}`, {
      maxBytes,
      maxRedirects: 3,
      validate: () => undefined,
    });
    return bytes;
  } catch (err) {
    const mapped = mediaDownloadError(err, 'Telegram');
    if (mapped instanceof TelegramApiError && mapped.httpStatus === 413) {
      throw new TelegramApiError('Telegram file exceeds allowed size', 413, null, null, false);
    }
    throw mapped;
  }
}

// ── Bot branding / commands (APPLY ON DEMAND ONLY) ────────────────────

export type TelegramCommand = { command: string; description: string };

export async function setMyName(botToken: BotCredential, name: string): Promise<void> {
  await callTelegram(botToken, 'setMyName', { name: name.slice(0, 64) });
}

export async function setMyShortDescription(botToken: BotCredential, shortDescription: string): Promise<void> {
  await callTelegram(botToken, 'setMyShortDescription', {
    short_description: shortDescription.slice(0, 120),
  });
}

export async function setMyDescription(botToken: BotCredential, description: string): Promise<void> {
  await callTelegram(botToken, 'setMyDescription', { description: description.slice(0, 512) });
}

export async function setMyCommands(botToken: BotCredential, commands: TelegramCommand[]): Promise<void> {
  await callTelegram(botToken, 'setMyCommands', {
    commands: commands.slice(0, 20).map((c) => ({
      command: c.command.replace(/^\//, '').slice(0, 32),
      description: c.description.slice(0, 256),
    })),
  });
}

// ── Outbound media ────────────────────────────────────────────────────

/** Maps an attachment kind to the Telegram send method + payload field. */
const MEDIA_METHODS: Record<string, { method: string; field: string }> = {
  photo: { method: 'sendPhoto', field: 'photo' },
  image: { method: 'sendPhoto', field: 'photo' },
  video: { method: 'sendVideo', field: 'video' },
  audio: { method: 'sendAudio', field: 'audio' },
  voice: { method: 'sendVoice', field: 'voice' },
  document: { method: 'sendDocument', field: 'document' },
};

export function telegramMediaMethod(kind: string | null | undefined) {
  return MEDIA_METHODS[String(kind ?? '').toLowerCase()] ?? MEDIA_METHODS.document;
}

/**
 * Sends a media attachment by PUBLIC URL. The URL is fetched by Telegram, so
 * it must never carry credentials — Core passes a signed, expiring storage
 * URL, never a raw service key.
 */
export async function sendMedia(
  botToken: BotCredential,
  input: { chatId: number | string; kind: string; url: string; caption?: string | null; onPart?: OnPart },
): Promise<{ message_id: number }> {
  const { method, field } = telegramMediaMethod(input.kind);
  return sendCaptioned(botToken, input, (caption) =>
    callTelegram(botToken, method, { chat_id: input.chatId, [field]: input.url, caption }),
  );
}

/** The file with what fits in its caption; the rest of the text follows it. Answers the file's own id. */
async function sendCaptioned(
  botToken: BotCredential,
  input: { chatId: number | string; caption?: string | null; onPart?: OnPart },
  sendFile: (caption: string | undefined) => Promise<{ message_id: number }>,
): Promise<{ message_id: number }> {
  const [first] = splitText(input.caption ?? '', CAPTION_LIMIT, units);
  const left = first?.left ?? '';
  const [file] = await sendInOrder(
    [
      { left, send: () => sendFile(first?.text) },
      ...(left ? messagesOf(botToken, { chatId: input.chatId, text: left }) : []),
    ],
    input.onPart,
  );
  return file;
}

/**
 * Sends a media attachment by UPLOADING THE BYTES (multipart/form-data).
 *
 * Preferred over `sendMedia()` for the Telegram Bot API dialect: it does not
 * require our storage/API host to be publicly reachable by Telegram's
 * fetchers (self-hosted deployments behind private DNS, fresh TLS, or
 * IP allow-lists otherwise fail with "failed to get HTTP URL content").
 */
export async function sendMediaBytes(
  botToken: BotCredential,
  input: {
    chatId: number | string;
    kind: string;
    bytes: Uint8Array;
    fileName?: string | null;
    mimeType?: string | null;
    caption?: string | null;
    onPart?: OnPart;
  },
  timeoutMs = 60_000,
): Promise<{ message_id: number }> {
  return sendCaptioned(botToken, input, async (caption) => {
    try {
      return await uploadFile(botToken, { ...input, caption }, timeoutMs);
    } catch (err) {
      // What it does not take as a picture (over 10 MB, a very long screenshot) it takes as a file.
      const refused = err instanceof TelegramApiError && [400, 413].includes(err.httpStatus);
      if (!refused || telegramMediaMethod(input.kind).method !== 'sendPhoto') throw err;
      return uploadFile(botToken, { ...input, kind: 'document', caption }, timeoutMs);
    }
  });
}

async function uploadFile(
  botToken: BotCredential,
  input: Parameters<typeof sendMediaBytes>[1],
  timeoutMs: number,
): Promise<{ message_id: number }> {
  const { token, apiRoot } = credentialParts(botToken);
  const { method, field } = telegramMediaMethod(input.kind);

  const form = new FormData();
  form.append('chat_id', String(input.chatId));
  if (input.caption) form.append('caption', input.caption);
  const bytes = input.bytes;
  const buf = bytes instanceof Uint8Array
    ? bytes.slice().buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    : bytes;
  form.append(
    field,
    new Blob([buf as ArrayBuffer], { type: input.mimeType || 'application/octet-stream' }),
    input.fileName || 'file',
  );

  let response: Response | null = null;
  let payload: TelegramEnvelope<{ message_id: number }>;
  try {
    response = await fetch(`${apiRoot}/bot${token}/${method}`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const raw = await response.text();
    try {
      payload = raw ? JSON.parse(raw) : null;
    } catch {
      payload = null; // told by the status below
    }
  } catch (err) {
    throw lostOn(`${method} upload`, response, err);
  }

  if (!response.ok || !payload?.ok) {
    const description = redactToken(String(payload?.description ?? response.statusText));
    const retryAfter = payload?.parameters?.retry_after ?? null;
    throw new TelegramApiError(
      `Telegram ${method} upload failed [${response.status}]: ${description}`,
      response.status,
      payload?.error_code ?? null,
      retryAfter,
      response.status === 429 || response.status >= 500,
    );
  }
  return payload.result;
}

// ── Inline menu interactions ──────────────────────────────────────────

/**
 * Acknowledges a callback query. Telegram shows a spinner on the button
 * until this returns, so it is always called — even for unknown payloads.
 */
export async function answerCallbackQuery(
  botToken: BotCredential,
  callbackQueryId: string,
  text?: string,
): Promise<void> {
  await callTelegram(botToken, 'answerCallbackQuery', {
    callback_query_id: callbackQueryId,
    text: text ? text.slice(0, 200) : undefined,
  });
}

/**
 * Rewrites the message the button belongs to. Used for menu navigation so a
 * single chat bubble morphs instead of flooding the chat with new messages.
 */
export async function editMessageText(
  botToken: BotCredential,
  input: {
    chatId: number | string;
    messageId: number;
    text: string;
    parseMode?: 'HTML' | 'MarkdownV2';
    replyMarkup?: Record<string, unknown>;
  },
): Promise<void> {
  await callTelegram(botToken, 'editMessageText', {
    chat_id: input.chatId,
    message_id: input.messageId,
    text: input.text,
    parse_mode: input.parseMode,
    reply_markup: input.replyMarkup,
    disable_web_page_preview: true,
  }).catch((err: unknown) => {
    // The message shows this already: done a moment ago, or a button tapped twice.
    if (err instanceof LostAnswerError || /message is not modified/i.test((err as Error)?.message ?? '')) return;
    throw err;
  });
}
