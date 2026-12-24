/**
 * Meta WhatsApp Cloud API client.
 *
 * Exposes EXACTLY the same surface as the Telegram Bot API client so the
 * Channels Worker can drive either provider through one dispatcher
 * (`worker/channels/botApi.ts`) with no protocol branching in the handlers.
 *
 * - The credential is a JSON envelope `{ phone_number_id, access_token,
 *   business_account_id }`, decrypted by the worker and NEVER logged or
 *   forwarded to Core.
 * - Errors are normalized onto `TelegramApiError` so retry/permanence
 *   classification stays identical across providers.
 */

import { TelegramApiError, mediaDownloadError, type BotCredential } from '../telegram/client.js';
import { callGraph, isAccountSubscribed, readMetaCredential, subscribeAccount, type GraphCaller } from '../meta/graph.js';
import { sendInOrder, splitText } from '../replyParts.js';
import { assertPublicHttpUrl, fetchBytesBounded } from '../../../shared/net/boundedFetch.js';
import { pluginErrorKeyOf } from '../../../shared/plugins/errorCodes.js';

type WhatsAppCredential = GraphCaller & {
  phoneNumberId: string;
  /** Missing on numbers connected before it was asked for. */
  businessAccountId: string | null;
};

function parseCredential(credential: BotCredential): WhatsAppCredential {
  const { caller, accountId, id } = readMetaCredential(credential, 'whatsapp', 'phone_number_id');
  return { ...caller, phoneNumberId: accountId, businessAccountId: id('business_account_id') };
}

// ── identity ──────────────────────────────────────────────────────────

/** What the platform reads of a phone number. */
type PhoneNumber = {
  display_phone_number?: string;
  verified_name?: string;
  code_verification_status?: string;
  platform_type?: string;
};

async function readNumber(cred: WhatsAppCredential): Promise<PhoneNumber> {
  const fields = 'display_phone_number,verified_name,code_verification_status,platform_type';
  return (await callGraph<PhoneNumber | null>(cred, 'GET', `${cred.phoneNumberId}?fields=${fields}`)) ?? {};
}

export async function getMe(credential: BotCredential) {
  const cred = parseCredential(credential);
  const number = await readNumber(cred);
  return {
    id: cred.phoneNumberId,
    username: number.display_phone_number ?? null,
    firstName: number.verified_name ?? null,
  };
}

// ── set-up: registration and subscription ─────────────────────────────

/** `platform_type` of a number the Cloud API does not serve: nothing goes in or out. */
const NOT_ON_CLOUD_API = ['NOT_APPLICABLE', 'ON_PREMISE'];

/**
 * The two steps between a valid credential and a number that works: the number
 * is registered with the Cloud API, and its Business account is subscribed to
 * the owner's app. Safe to repeat. Throws when the number cannot be used;
 * `warning` names a step that stays open.
 */
export async function finishSetup(
  credential: BotCredential,
  options: { registrationPin: string | null },
): Promise<{ warning: string | null }> {
  const cred = parseCredential(credential);
  const number = await readNumber(cred);
  if (NOT_ON_CLOUD_API.includes(number.platform_type ?? '')) {
    // Meta registers a confirmed number only, whatever the PIN.
    if (number.code_verification_status === 'NOT_VERIFIED') {
      throw refusal('number_not_verified', 'the phone number is not verified at Meta');
    }
    if (!options.registrationPin) {
      throw refusal('number_not_registered', 'the phone number is not registered with the Cloud API');
    }
    await register(cred, options.registrationPin);
  }
  return {
    warning: cred.businessAccountId ? await subscribeAccount(cred, `${cred.businessAccountId}/subscribed_apps`) : null,
  };
}

/** The same two facts, only read; null where Meta does not say. */
export async function inspectSetup(
  credential: BotCredential,
): Promise<{ registered: boolean | null; subscribed: boolean | null }> {
  const cred = parseCredential(credential);
  const { platform_type: platform } = await readNumber(cred);
  return {
    registered: platform ? !NOT_ON_CLOUD_API.includes(platform) : null,
    subscribed: cred.businessAccountId ? await isAccountSubscribed(cred, cred.businessAccountId) : null,
  };
}

/** Refusals of `/register` that have words of their own; any other is `registration_failed`. */
const REGISTRATION_REFUSALS = [
  'registration_pin_invalid',
  'registration_rate_limited',
  'number_not_verified',
  'permission_missing',
];

async function register(cred: WhatsAppCredential, pin: string): Promise<void> {
  try {
    await callGraph(cred, 'POST', `${cred.phoneNumberId}/register`, { messaging_product: 'whatsapp', pin });
  } catch (err) {
    if (!(err instanceof TelegramApiError) || err.retryable) throw err;
    const key = pluginErrorKeyOf(err.reason);
    throw refusal(
      key && REGISTRATION_REFUSALS.includes(key) ? key : 'registration_failed',
      err.message.split(pin).join('[PIN]'),
    );
  }
}

function refusal(reason: string, message: string): TelegramApiError {
  return new TelegramApiError(`WhatsApp: ${message}`, 400, null, null, false, reason);
}

// ── webhook lifecycle (owned by the Meta app dashboard) ───────────────
//
// Cloud API webhooks are configured ONCE per Meta app, not per bot, so there
// is no programmatic equivalent of `setWebhook`. These are intentional no-ops
// and the descriptor flag `supportsWebhookRegistration: false` keeps the
// connect flow from asserting a URL the platform cannot set.

export async function setWebhook(): Promise<void> {
  /* not applicable */
}

export async function deleteWebhook(): Promise<void> {
  /* not applicable */
}

export async function getWebhookInfo() {
  return { url: '', pending_update_count: 0 };
}

// ── messaging ─────────────────────────────────────────────────────────

/** One button of a Bot-API inline or reply keyboard, as far as it is read here. */
type KeyboardButtonLike = { text?: unknown; callback_data?: unknown };

/** Cloud API's own limits, in characters. */
const TEXT_LIMIT = 4096;
const CAPTION_LIMIT = 1024;
const INTERACTIVE_BODY_LIMIT = 1024;
const characters = (character: string) => character.length;

/** One message to one customer. Answers Meta's id of it (`wamid…`). */
async function send(
  cred: WhatsAppCredential,
  chatId: number | string,
  message: Record<string, unknown>,
): Promise<{ message_id: number | string }> {
  const customer = String(chatId);
  const result = await callGraph<{ messages?: Array<{ id?: string }> } | null>(cred, 'POST', `${cred.phoneNumberId}/messages`, {
    messaging_product: 'whatsapp',
    // A customer who wrote under a username has no number we may know, only an
    // id Meta gives this business; it is addressed in a field of its own.
    ...(/^\d+$/.test(customer) ? { to: customer } : { recipient: customer }),
    ...message,
  });
  return { message_id: result?.messages?.[0]?.id ?? 0 };
}

const textMessage = (body: string): Record<string, unknown> => ({ type: 'text', text: { body, preview_url: false } });

/**
 * Translates a Bot-API keyboard into a WhatsApp interactive payload.
 *
 * ≤3 actions become reply buttons; more become a single-section list, which
 * is the only way Cloud API can present a larger menu.
 */
export function interactiveFromReplyMarkup(
  text: string,
  replyMarkup: Record<string, unknown> | undefined,
): Record<string, unknown> | null {
  if (!replyMarkup) return null;
  const rows: unknown[] = Array.isArray(replyMarkup.inline_keyboard)
    ? replyMarkup.inline_keyboard
    : Array.isArray(replyMarkup.keyboard)
      ? replyMarkup.keyboard
      : [];

  const buttons = rows
    .flat()
    .map((entry) => {
      const button = entry as KeyboardButtonLike | null | undefined;
      const label = String(button?.text ?? '').trim();
      if (!label) return null;
      const id = String(button?.callback_data ?? label).slice(0, 200);
      return { id, label: label.slice(0, 20), description: String(button?.text ?? '').slice(0, 72) };
    })
    .filter(Boolean) as Array<{ id: string; label: string; description: string }>;

  if (buttons.length === 0) return null;

  const body = { text };

  if (buttons.length <= 3) {
    return {
      type: 'button',
      body,
      action: {
        buttons: buttons.map((b) => ({ type: 'reply', reply: { id: b.id, title: b.label } })),
      },
    };
  }

  return {
    type: 'list',
    body,
    action: {
      button: 'Menu',
      sections: [
        {
          title: 'Menu',
          rows: buttons.slice(0, 10).map((b) => ({
            id: b.id,
            title: b.label,
            description: b.description === b.label ? undefined : b.description,
          })),
        },
      ],
    },
  };
}

/**
 * The messages one reply needs. Buttons hang on a body of 1,024 characters at
 * most, so a longer text goes out before it and only its end carries them.
 */
function messagesOf(text: string, replyMarkup: Record<string, unknown> | undefined): Array<Record<string, unknown>> {
  const parts = splitText(text, TEXT_LIMIT, characters);
  const last = parts.pop() ?? '…';
  const end = splitText(last, INTERACTIVE_BODY_LIMIT, characters).pop() ?? last;
  const interactive = interactiveFromReplyMarkup(end, replyMarkup);
  if (!interactive) return [...parts, last].map(textMessage);
  const before = last.slice(0, last.length - end.length).trimEnd();
  return [...parts, ...(before ? [before] : [])].map(textMessage).concat({ type: 'interactive', interactive });
}

export async function sendMessage(
  credential: BotCredential,
  input: {
    chatId: number | string;
    text: string;
    replyToMessageId?: number;
    parseMode?: 'HTML' | 'MarkdownV2';
    replyMarkup?: Record<string, unknown>;
  },
): Promise<{ message_id: number | string }> {
  const cred = parseCredential(credential);
  const sent = await sendInOrder(
    messagesOf(input.text, input.replyMarkup).map((message) => () => send(cred, input.chatId, message)),
  );
  return sent[sent.length - 1];
}

/** Cloud API has no free-standing typing signal; deliberately a no-op. */
export async function sendChatAction(): Promise<void> {
  /* not applicable */
}

/** Cloud API cannot edit a delivered message. */
export async function editMessageText(): Promise<void> {
  throw new TelegramApiError('WhatsApp cannot edit a delivered message', 400, null, null, false);
}

/** No callback-query acknowledgement concept exists. */
export async function answerCallbackQuery(): Promise<void> {
  /* not applicable */
}

// ── media ─────────────────────────────────────────────────────────────

export async function getFile(
  credential: BotCredential,
  mediaId: string,
): Promise<{ file_path: string; file_size?: number }> {
  const cred = parseCredential(credential);
  // The media id comes from the (unsigned) webhook body and is interpolated
  // into a Graph path that is called WITH our access token — anything but a
  // plain numeric id could steer that call to another Graph edge.
  if (!/^\d{1,32}$/.test(String(mediaId ?? ''))) {
    throw new TelegramApiError('WhatsApp media id is invalid', 400, null, null, false);
  }
  const meta = await callGraph<{ url?: unknown; file_size?: unknown } | null>(cred, 'GET', mediaId);
  if (!meta?.url) {
    throw new TelegramApiError('WhatsApp media has no download URL', 404, null, null, false);
  }
  return { file_path: String(meta.url), file_size: Number(meta.file_size ?? 0) || undefined };
}

export async function downloadFile(
  credential: BotCredential,
  filePath: string,
  maxBytes: number,
): Promise<Uint8Array> {
  const cred = parseCredential(credential);
  // `file_path` is the absolute, short-lived Graph CDN URL returned by getFile.
  if (!/^https:\/\//i.test(filePath)) {
    throw new TelegramApiError('WhatsApp media URL is not https', 400, null, null, false);
  }
  let origin: string;
  try {
    origin = new URL(filePath).origin;
  } catch {
    throw new TelegramApiError('WhatsApp media URL is invalid', 400, null, null, false);
  }
  try {
    const { bytes } = await fetchBytesBounded(filePath, {
      maxBytes,
      maxRedirects: 3,
      validate: (url) => assertPublicHttpUrl(url),
      // The token authenticates the Graph-issued media URL only; it is never
      // replayed to a redirect target on another origin.
      headers: (url) => (url.origin === origin ? { Authorization: `Bearer ${cred.accessToken}` } : undefined),
    });
    return bytes;
  } catch (err) {
    throw mediaDownloadError(err, 'WhatsApp');
  }
}

const MEDIA_TYPES: Record<string, string> = {
  photo: 'image',
  image: 'image',
  video: 'video',
  audio: 'audio',
  voice: 'audio',
  document: 'document',
};

export async function sendMedia(
  credential: BotCredential,
  input: { chatId: number | string; kind: string; url: string; caption?: string | null },
): Promise<{ message_id: number | string }> {
  const cred = parseCredential(credential);
  const type = MEDIA_TYPES[String(input.kind ?? '').toLowerCase()] ?? 'document';
  const text = (input.caption ?? '').trim();
  // An audio message has no caption; what does not fit in one follows as text.
  const caption = type === 'audio' ? '' : (splitText(text, CAPTION_LIMIT, characters)[0] ?? '');
  const following = splitText(text.slice(caption.length), TEXT_LIMIT, characters).map(textMessage);

  const [media] = await sendInOrder(
    [{ type, [type]: { link: input.url, ...(caption ? { caption } : {}) } }, ...following].map(
      (message) => () => send(cred, input.chatId, message),
    ),
  );
  return media;
}

// ── business profile (WhatsApp's equivalent of bot branding) ──────────

export async function setMyName(): Promise<void> {
  // The display name is governed by Meta's verified-name review, not the API.
}

export async function setMyShortDescription(credential: BotCredential, about: string): Promise<void> {
  const cred = parseCredential(credential);
  await callGraph(cred, 'POST', `${cred.phoneNumberId}/whatsapp_business_profile`, {
    messaging_product: 'whatsapp',
    about: about.slice(0, 139),
  });
}

export async function setMyDescription(credential: BotCredential, description: string): Promise<void> {
  const cred = parseCredential(credential);
  await callGraph(cred, 'POST', `${cred.phoneNumberId}/whatsapp_business_profile`, {
    messaging_product: 'whatsapp',
    description: description.slice(0, 512),
  });
}

/** No native command menu on WhatsApp. */
export async function setMyCommands(): Promise<void> {
  /* not applicable */
}

/** Cloud API exposes no contact profile photo. */
export async function getUserProfilePhotoFileId(): Promise<string | null> {
  return null;
}
