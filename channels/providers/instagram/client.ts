/**
 * Instagram Messaging (Meta Messenger Platform) client.
 *
 * Exposes EXACTLY the same surface as the Telegram Bot API client so the
 * Channels Worker can drive Telegram, Bale, WhatsApp and Instagram through
 * one dispatcher (`worker/channels/botApi.ts`) with no protocol branching in
 * the job handlers.
 *
 * - The credential is a JSON envelope
 *   `{ ig_account_id, access_token, page_id? }`, decrypted by the worker and
 *   NEVER logged or forwarded to Core.
 * - Two kinds of token work, each on its own edges (see `sendingAccount`): a
 *   Page token on the Page's, a user or system-user token on the Instagram
 *   account's. A token of Instagram Login (`IG…`) belongs to another API.
 * - Errors are normalized onto `TelegramApiError` so retry/permanence
 *   classification stays identical across providers.
 */

import { createHash } from 'node:crypto';
import { TelegramApiError, mediaDownloadError, type BotCredential } from '../telegram/client.js';
import { isAnsweredNo } from '../apiError.js';
import { callGraph, isAccountSubscribed, readMetaCredential, subscribeAccount, type GraphCaller } from '../meta/graph.js';
import { sendInOrder, splitText, type OnPart } from '../replyParts.js';
import { buttonTitle } from '../../../shared/channels/buttonTitle.js';
import {
  BoundedFetchError,
  assertPublicHttpUrl,
  fetchBytesBounded,
  hostMatches,
} from '../../../shared/net/boundedFetch.js';

type InstagramCredential = GraphCaller & {
  /** Instagram professional account id (IG user id) that owns the inbox. */
  igAccountId: string;
  /** Linked Facebook Page id, when the operator supplied it. */
  pageId: string | null;
};

function parseCredential(credential: BotCredential): InstagramCredential {
  const { caller, accountId, id } = readMetaCredential(credential, 'instagram', 'ig_account_id');
  if (caller.accessToken.startsWith('IG')) {
    throw refusal('instagram_login_token', 'the token was made with Instagram Login, not for the Graph API');
  }
  return { ...caller, igAccountId: accountId, pageId: id('page_id') };
}

function refusal(reason: string, message: string): TelegramApiError {
  return new TelegramApiError(`Instagram: ${message}`, 400, null, null, false, reason);
}

// ── identity ──────────────────────────────────────────────────────────

export async function getMe(credential: BotCredential) {
  const cred = parseCredential(credential);
  const profile = await callGraph<{ username?: string; name?: string } | null>(
    cred,
    'GET',
    `${cred.igAccountId}?fields=username,name`,
  );
  return {
    id: cred.igAccountId,
    username: profile?.username ?? null,
    firstName: profile?.name ?? null,
  };
}

/** What a token is does not change while it lives; asked once an hour. */
const ACCOUNT_TTL_MS = 60 * 60_000;
const ACCOUNT_CACHE_MAX = 500;
const sendingAccounts = new Map<string, { id: string; at: number }>();

/**
 * The account to send from and to subscribe: the Page for a Page token, the
 * Instagram account for any other. Only a Page has the field
 * `instagram_business_account`.
 */
async function sendingAccount(cred: InstagramCredential): Promise<string> {
  const key = createHash('sha256').update(`${cred.igAccountId}:${cred.accessToken}`).digest('hex');
  const known = sendingAccounts.get(key);
  if (known && Date.now() - known.at < ACCOUNT_TTL_MS) return known.id;

  const me = await callGraph<{ id?: string; instagram_business_account?: { id?: string } } | null>(
    cred,
    'GET',
    'me?fields=id,name,instagram_business_account',
  ).catch((err: unknown) => {
    // A person or a system user has no such field (Meta's 100). A missing
    // permission is told better by the call this one prepares.
    if (err instanceof TelegramApiError && !err.retryable && err.errorCode !== 190) return null;
    throw err;
  });
  const linked = me?.instagram_business_account?.id;
  if (linked && linked !== cred.igAccountId) {
    throw refusal('invalid_credentials', 'the token is of a Page that is linked to another Instagram account');
  }
  const id = me?.id && (linked || me.id === cred.pageId) ? me.id : cred.igAccountId;

  if (sendingAccounts.size >= ACCOUNT_CACHE_MAX) sendingAccounts.delete(sendingAccounts.keys().next().value!);
  sendingAccounts.set(key, { id, at: Date.now() });
  return id;
}

// ── set-up: the account's subscription to the owner's app ─────────────

export async function finishSetup(credential: BotCredential): Promise<{ warning: string | null }> {
  const cred = parseCredential(credential);
  const account = await sendingAccount(cred);
  const fields = 'messages,messaging_postbacks';
  return { warning: await subscribeAccount(cred, `${account}/subscribed_apps?subscribed_fields=${fields}`) };
}

export async function inspectSetup(
  credential: BotCredential,
): Promise<{ registered: boolean | null; subscribed: boolean | null }> {
  const cred = parseCredential(credential);
  return { registered: null, subscribed: await isAccountSubscribed(cred, await sendingAccount(cred)) };
}

// ── webhook lifecycle (owned by the Meta app dashboard) ───────────────

export async function setWebhook(): Promise<void> {
  /* not applicable — subscribed once per Meta app */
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

/**
 * Translates a Bot-API keyboard into Instagram quick replies.
 *
 * Instagram has no inline keyboard: quick replies are chips above the input
 * that disappear once tapped, and Meta caps them at 13 per message with a
 * 20-character title.
 */
export function quickRepliesFromReplyMarkup(
  replyMarkup: Record<string, unknown> | undefined,
): Array<Record<string, unknown>> | null {
  if (!replyMarkup) return null;
  const rows: unknown[] = Array.isArray(replyMarkup.inline_keyboard)
    ? replyMarkup.inline_keyboard
    : Array.isArray(replyMarkup.keyboard)
      ? replyMarkup.keyboard
      : [];

  const chips = rows
    .flat()
    .map((entry) => {
      const button = entry as KeyboardButtonLike | null | undefined;
      const label = String(button?.text ?? '').trim();
      if (!label) return null;
      return {
        content_type: 'text',
        title: buttonTitle(label),
        payload: String(button?.callback_data ?? label).slice(0, 1000),
      };
    })
    .filter(Boolean) as Array<Record<string, unknown>>;

  return chips.length ? chips.slice(0, 13) : null;
}

/** Meta counts the bytes of a message: a Persian letter is two of its 1,000. */
const TEXT_LIMIT_BYTES = 1000;
const textParts = (text: string) => splitText(text, TEXT_LIMIT_BYTES, (character) => Buffer.byteLength(character));

/** One message to one customer. Answers Meta's id of it (`mid`). */
async function send(
  cred: InstagramCredential,
  recipientId: string,
  message: Record<string, unknown>,
): Promise<{ message_id: number | string }> {
  const result = await callGraph<{ message_id?: string } | null>(cred, 'POST', `${await sendingAccount(cred)}/messages`, {
    recipient: { id: recipientId },
    message,
  });
  return { message_id: result?.message_id ?? 0 };
}

export async function sendMessage(
  credential: BotCredential,
  input: {
    chatId: number | string;
    text: string;
    replyToMessageId?: number;
    parseMode?: 'HTML' | 'MarkdownV2';
    replyMarkup?: Record<string, unknown>;
    onPart?: OnPart;
  },
): Promise<{ message_id: number | string }> {
  const cred = parseCredential(credential);
  const quickReplies = quickRepliesFromReplyMarkup(input.replyMarkup);
  const parts = textParts(input.text);
  if (!parts.length) parts.push({ text: '…', left: '' });
  // Quick replies vanish with the next message, so they go with the last one.
  const sent = await sendInOrder(
    parts.map(({ text, left }) => ({
      left,
      send: () => send(cred, String(input.chatId), quickReplies && !left ? { text, quick_replies: quickReplies } : { text }),
    })),
    input.onPart,
  );
  return sent[sent.length - 1];
}

/** Messenger Platform typing indicator. */
export async function sendChatAction(credential: BotCredential, chatId: number | string): Promise<void> {
  const cred = parseCredential(credential);
  await callGraph(cred, 'POST', `${await sendingAccount(cred)}/messages`, {
    recipient: { id: String(chatId) },
    sender_action: 'typing_on',
  });
}

/** Instagram cannot edit a delivered message. */
export async function editMessageText(): Promise<void> {
  throw new TelegramApiError('Instagram cannot edit a delivered message', 400, null, null, false);
}

/** Quick replies need no acknowledgement round trip. */
export async function answerCallbackQuery(): Promise<void> {
  /* not applicable */
}

// ── media ─────────────────────────────────────────────────────────────

/**
 * Where an inbound Instagram media URL may point.
 *
 * The URL comes straight out of the webhook body, so it is attacker-supplied
 * until proven otherwise. Only Meta's own media CDNs are fetched, and the
 * access token is attached ONLY for the Graph API host — CDN URLs are
 * pre-signed and never need it, and sending it anywhere else would hand the
 * page token to whoever controls that host.
 */
export const INSTAGRAM_MEDIA_CDN_HOSTS = [
  '*.fbcdn.net',
  '*.cdninstagram.com',
  'lookaside.fbsbx.com',
  'lookaside.instagram.com',
] as const;
const INSTAGRAM_GRAPH_HOSTS = ['graph.facebook.com', 'graph.instagram.com'] as const;
const INSTAGRAM_MEDIA_MAX_REDIRECTS = 3;

function graphHosts(cred: InstagramCredential): string[] {
  const hosts: string[] = [...INSTAGRAM_GRAPH_HOSTS];
  try {
    hosts.push(new URL(cred.apiRoot).hostname.toLowerCase());
  } catch {
    /* default Graph hosts only */
  }
  return hosts;
}

/** True when `url` is an https URL on a Meta Graph or Meta media CDN host. */
export function isAllowedInstagramMediaUrl(url: string | URL, extraGraphHosts: string[] = []): boolean {
  let u: URL;
  try {
    u = url instanceof URL ? url : new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return false;
  return hostMatches(u.hostname, [...INSTAGRAM_GRAPH_HOSTS, ...extraGraphHosts, ...INSTAGRAM_MEDIA_CDN_HOSTS]);
}

/**
 * Instagram inbound attachments arrive as absolute CDN URLs, so the mapper
 * stores the URL itself as the `file_id` and there is nothing to resolve.
 */
export async function getFile(
  _credential: BotCredential,
  fileId: string,
): Promise<{ file_path: string; file_size?: number }> {
  if (!/^https:\/\//i.test(fileId)) {
    throw new TelegramApiError('Instagram media reference is not a URL', 400, null, null, false);
  }
  if (!isAllowedInstagramMediaUrl(fileId)) {
    throw new TelegramApiError('Instagram media URL is not on a Meta media host', 400, null, null, false);
  }
  return { file_path: fileId };
}

export async function downloadFile(
  credential: BotCredential,
  filePath: string,
  maxBytes: number,
): Promise<Uint8Array> {
  const cred = parseCredential(credential);
  if (!/^https:\/\//i.test(filePath)) {
    throw new TelegramApiError('Instagram media URL is not https', 400, null, null, false);
  }
  const tokenHosts = graphHosts(cred);
  try {
    const { bytes } = await fetchBytesBounded(filePath, {
      maxBytes,
      maxRedirects: INSTAGRAM_MEDIA_MAX_REDIRECTS,
      // Every hop (initial URL and each redirect) must stay on Meta hosts.
      validate: async (url) => {
        if (!isAllowedInstagramMediaUrl(url, tokenHosts)) throw new BoundedFetchError('host_not_allowed');
        await assertPublicHttpUrl(url);
      },
      headers: (url) =>
        hostMatches(url.hostname, tokenHosts) ? { Authorization: `Bearer ${cred.accessToken}` } : undefined,
    });
    return bytes;
  } catch (err) {
    throw mediaDownloadError(err, 'Instagram');
  }
}

const MEDIA_TYPES: Record<string, string> = {
  photo: 'image',
  image: 'image',
  video: 'video',
  audio: 'audio',
  voice: 'audio',
  document: 'file',
};

export async function sendMedia(
  credential: BotCredential,
  input: { chatId: number | string; kind: string; url: string; caption?: string | null; onPart?: OnPart },
): Promise<{ message_id: number | string }> {
  const cred = parseCredential(credential);
  const type = MEDIA_TYPES[String(input.kind ?? '').toLowerCase()] ?? 'file';
  // Instagram carries no media caption: it follows as text.
  const caption = (input.caption ?? '').trim();
  const [media] = await sendInOrder(
    [
      { message: { attachment: { type, payload: { url: input.url, is_reusable: false } } }, left: caption },
      ...textParts(caption).map(({ text, left }) => ({ message: { text }, left })),
    ].map(({ message, left }) => ({ left, send: () => send(cred, String(input.chatId), message) })),
    input.onPart,
  );
  return media;
}

// ── profile (managed inside the Instagram app) ────────────────────────

export async function setMyName(): Promise<void> {
  /* not applicable */
}

export async function setMyShortDescription(): Promise<void> {
  /* not applicable */
}

export async function setMyDescription(): Promise<void> {
  /* not applicable */
}

export async function setMyCommands(): Promise<void> {
  /* not applicable */
}

/**
 * A customer's name, username and picture (an address that works for a few
 * days). Meta tells them of those who have written to the account; what it
 * keeps back is no error here (null): the message is already in. A lookup that
 * was not answered is thrown: it says nothing of the person.
 */
export async function getUserProfile(
  credential: BotCredential,
  userId: string | number,
): Promise<{ name: string | null; username: string | null; photo: string | null } | null> {
  // The id comes from a webhook and becomes part of a path called with the token.
  if (!/^\d{1,32}$/.test(String(userId))) return null;
  try {
    const profile = await callGraph<{ name?: unknown; username?: unknown; profile_pic?: unknown } | null>(
      parseCredential(credential), 'GET', `${userId}?fields=name,username,profile_pic`,
    );
    const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value : null);
    const photo = text(profile?.profile_pic);
    return {
      name: text(profile?.name),
      username: text(profile?.username),
      photo: photo && /^https:\/\//i.test(photo) ? photo : null,
    };
  } catch (err) {
    if (isAnsweredNo(err)) return null;
    throw err;
  }
}
