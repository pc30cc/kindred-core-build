/**
 * X (formerly Twitter) Direct Messages client, API v2.
 *
 * Exposes the same surface as the Telegram Bot API client so the Channels
 * Worker can drive Telegram, Bale, WhatsApp, Instagram and X through one
 * dispatcher (`worker/channels/botApi.ts`) with no protocol branching in the
 * job handlers.
 *
 * A request is made as the connected account, with either kind of credential
 * (shared/channels/xCredential.ts): the OAuth 2.0 token of a sign-in on X's
 * own page, or the four OAuth 1.0a keys of an older connection, which X stops
 * taking on 31 March 2027. The worker decrypts it, keeps the token fresh
 * (worker/channels/xAccessToken.ts), and never logs it or sends it to Core.
 *
 * These are X's ordinary Direct Messages. The end-to-end encrypted ones
 * (X Chat) have endpoints of their own and never appear here. Messages are
 * read by polling (`pollDmEvents`, driven by the job `x_poll_dm_events`), so
 * there is no webhook to register.
 */

import { createHmac, randomBytes } from 'node:crypto';
import { isAnsweredNo, transportFailure } from '../apiError.js';
import { TelegramApiError, mediaDownloadError, type BotCredential } from '../telegram/client.js';
import { sendInOrder, splitText, type OnPart, type ReplyMessage } from '../replyParts.js';
import { isNewerXEvent, xEventIdAt, type XDmEvent } from '../../../shared/channels/xDmEvent.js';
import {
  parseXCredential,
  redactXToken,
  type XCredential,
  type XOAuth1Credential,
} from '../../../shared/channels/xCredential.js';
import { assertPublicHttpUrl, fetchBytesBounded } from '../../../shared/net/boundedFetch.js';

const API_ROOT = 'https://api.x.com/2';
const DEFAULT_TIMEOUT_MS = 20_000;
/** An upload of up to 5 MB over the public internet. */
const UPLOAD_TIMEOUT_MS = 60_000;

/** Characters X takes in one direct message. */
const TEXT_LIMIT = 10_000;

function credentialOf(raw: string): XCredential {
  try {
    return parseXCredential(raw);
  } catch (err) {
    throw new TelegramApiError((err as Error).message, 400, null, null, false);
  }
}

/**
 * The account a credential names itself: an OAuth 1.0a user token starts with
 * the id of the user it was issued for (`<user id>-<secret part>`). Null for a
 * token of the sign-in page, which says nothing of the kind.
 */
export function xAccountId(credential: BotCredential): string | null {
  const stored = parseXCredential(typeof credential === 'string' ? credential : credential.token);
  return stored.kind === 'oauth1' ? /^(\d+)-/.exec(stored.accessToken)?.[1] ?? null : null;
}

// ── OAuth 1.0a signing (pure, exported for tests) ───────────────────────

/** RFC 3986 percent-encoding — stricter than `encodeURIComponent`. */
export function percentEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!*'()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * Builds the OAuth 1.0a `Authorization` header for one request.
 *
 * Only a form body would be part of the signature. What is sent here is JSON
 * or multipart, which is not.
 */
export function buildOAuth1Header(
  cred: XOAuth1Credential,
  method: 'GET' | 'POST',
  url: string,
  queryParams: Record<string, string> = {},
): string {
  const oauthParams: Record<string, string> = {
    oauth_consumer_key: cred.apiKey,
    oauth_nonce: randomBytes(16).toString('hex'),
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: String(Math.floor(Date.now() / 1000)),
    oauth_token: cred.accessToken,
    oauth_version: '1.0',
  };

  const allParams: Record<string, string> = { ...oauthParams, ...queryParams };
  const paramString = Object.keys(allParams)
    .sort()
    .map((key) => `${percentEncode(key)}=${percentEncode(allParams[key])}`)
    .join('&');

  const baseUrl = url.split('?')[0];
  const baseString = `${method}&${percentEncode(baseUrl)}&${percentEncode(paramString)}`;
  const signingKey = `${percentEncode(cred.apiSecret)}&${percentEncode(cred.accessTokenSecret)}`;
  const signature = createHmac('sha1', signingKey).update(baseString).digest('base64');

  const headerParams = { ...oauthParams, oauth_signature: signature };
  const header = Object.keys(headerParams)
    .sort()
    .map((key) => `${percentEncode(key)}="${percentEncode(headerParams[key])}"`)
    .join(', ');
  return `OAuth ${header}`;
}

// ── requests ──────────────────────────────────────────────────────────

/** X's error body (RFC 7807), and one entry of `errors`, as far as they are read here. */
type XProblem = { type?: unknown; title?: unknown; detail?: unknown; message?: unknown; retry_after?: unknown };
type XAnswer<D> = { data?: D; meta?: { next_token?: unknown; result_count?: unknown }; includes?: XIncludes; errors?: XProblem[] };

type XUserRaw = { id?: unknown; name?: string; username?: string };
type XVariantRaw = { bit_rate?: unknown; content_type?: unknown; url?: unknown };
type XMediaRaw = { media_key?: unknown; type?: unknown; url?: unknown; preview_image_url?: unknown; variants?: XVariantRaw[] };
type XIncludes = { users?: XUserRaw[]; media?: XMediaRaw[] };
type XDmEventRaw = {
  id?: unknown;
  text?: unknown;
  event_type?: unknown;
  created_at?: string;
  dm_conversation_id?: unknown;
  sender_id?: unknown;
  attachments?: { media_keys?: unknown };
};

type XRequest = {
  method: 'GET' | 'POST';
  /** Below /2/. */
  path: string;
  query?: Record<string, string>;
  json?: Record<string, unknown>;
  form?: FormData;
};

/** 403s that are about the app or its access, and so about every message; any other is about this one. */
const ACCESS_PROBLEMS = ['missing-scopes', 'client-forbidden', 'unsupported-authentication', 'oauth1-permissions'];

/** The code the panel explains (shared/plugins/errorCodes.ts), where the HTTP status alone says too little. */
function reasonOf(status: number, problem: string, cred: XCredential): string | null {
  // Only asked once the token has been renewed: X refuses the access itself.
  if (status === 401 && cred.kind === 'oauth2') return 'x_access_withdrawn';
  if (status === 402 || problem === 'credits-depleted' || problem === 'usage-capped') return 'x_credits_exhausted';
  if (ACCESS_PROBLEMS.includes(problem)) return 'x_dm_permission_missing';
  if (problem === 'dm-safety-limited' || problem === 'dm-rate-limited') return 'rate_limited';
  if (problem === 'dm-safety-rejected' || problem === 'dm-bad-url') return 'x_message_refused';
  if (problem.startsWith('dm-')) return 'x_recipient_refused';
  return null;
}

/** When X's temporary hold on an account says nothing of its length. */
const SAFETY_HOLD_SECONDS = 15 * 60;

/** Seconds until X takes the next request, from whichever of its three signs is there. */
function retryAfterOf(response: Response, body: XProblem | null): number | null {
  const wait = Number(response.headers.get('retry-after')) || Number(body?.retry_after);
  if (wait > 0) return Math.ceil(wait);
  const reset = Number(response.headers.get('x-rate-limit-reset'));
  return reset > 0 ? Math.max(1, Math.ceil(reset - Date.now() / 1000)) : null;
}

function failureOf(path: string, response: Response, body: (XProblem & XAnswer<unknown>) | null, raw: string, cred: XCredential): TelegramApiError {
  const { status } = response;
  const first = body?.errors?.[0];
  const problem = String(body?.type ?? first?.type ?? '').split('/').pop() ?? '';
  const words = body?.detail ?? first?.detail ?? first?.message ?? body?.title ?? first?.title ?? raw;
  const reason = reasonOf(status, problem, cred);
  const limited = reason === 'rate_limited' || (status === 429 && !reason);
  return new TelegramApiError(
    `X ${path} failed [${status}]: ${redactXToken(String(words)).slice(0, 500)}`,
    status,
    null,
    limited ? (retryAfterOf(response, body) ?? (reason ? SAFETY_HOLD_SECONDS : null)) : null,
    limited || status >= 500,
    reason,
  );
}

function authorizationOf(cred: XCredential, method: 'GET' | 'POST', url: string, query?: Record<string, string>): string {
  return cred.kind === 'oauth2' ? `Bearer ${cred.accessToken}` : buildOAuth1Header(cred, method, url, query);
}

async function requestOnce<D>(cred: XCredential, request: XRequest): Promise<XAnswer<D>> {
  const url = `${API_ROOT}/${request.path}`;
  let response: Response | null = null;
  let raw: string;
  try {
    response = await fetch(request.query ? `${url}?${new URLSearchParams(request.query)}` : url, {
      method: request.method,
      headers: {
        Authorization: authorizationOf(cred, request.method, url, request.query),
        ...(request.json ? { 'Content-Type': 'application/json' } : {}),
      },
      body: request.json ? JSON.stringify(request.json) : request.form,
      signal: AbortSignal.timeout(request.form ? UPLOAD_TIMEOUT_MS : DEFAULT_TIMEOUT_MS),
    });
    raw = await response.text();
  } catch (err) {
    throw transportFailure(`X transport failure on ${request.path}: ${redactXToken(String((err as Error).message))}`, response);
  }

  let body: (XProblem & XAnswer<D>) | null = null;
  try {
    body = raw ? JSON.parse(raw) : null;
  } catch {
    /* what is not JSON is refused below */
  }
  // `errors` beside an answer are about parts of it (a sender who is gone, a
  // file that cannot be shown): the rest is good.
  if (!response.ok || !body || (body.errors && body.data === undefined && !body.meta?.result_count)) {
    throw failureOf(request.path, response, body, raw, cred);
  }
  return body;
}

/** One request to X; made again, once, with the next token when X refuses this one. */
async function callX<D>(credential: BotCredential, request: XRequest): Promise<XAnswer<D>> {
  const { token, renew } = typeof credential === 'string' ? { token: credential, renew: undefined } : credential;
  const cred = credentialOf(token);
  try {
    return await requestOnce<D>(cred, request);
  } catch (err) {
    if (!renew || cred.kind !== 'oauth2' || !(err instanceof TelegramApiError) || err.httpStatus !== 401) throw err;
    const next = await renew(token);
    if (next === token) throw err;
    return requestOnce<D>(credentialOf(next), request);
  }
}

// ── identity ──────────────────────────────────────────────────────────

export async function getMe(credential: BotCredential) {
  const { data } = await callX<{ id?: unknown; username?: string; name?: string }>(credential, {
    method: 'GET',
    path: 'users/me',
    query: { 'user.fields': 'username,name' },
  });
  return { id: String(data?.id ?? ''), username: data?.username ?? null, firstName: data?.name ?? null };
}

// ── webhook lifecycle (nothing to register, see pollDmEvents) ─────────

export async function setWebhook(): Promise<void> {
  /* not applicable */
}

export async function deleteWebhook(): Promise<void> {
  /* not applicable */
}

export async function getWebhookInfo() {
  return { url: '', pending_update_count: 0 };
}

// ── inbound polling ──────────────────────────────────────────────────

/**
 * X bills every message it answers with, and once a UTC day the same ones
 * again, so a look asks for few: ten in a conversation, and one when nobody
 * has written for an hour. Only when all of them are new does it go on, with
 * a few times as many as it has found: as far as X's 15 requests in 15
 * minutes allow, with one to spare.
 */
const USUAL_PAGE = 10;
const LARGEST_PAGE = 100;
/** Of a loop begun before `since` was kept: as many as its looks have always asked for. */
const PAGE_WITHOUT_SINCE = 50;
const QUIET_AFTER_MS = 60 * 60_000;
const MAX_PAGES = 14;

const isQuiet = (since: string | null) => since !== null && isNewerXEvent(xEventIdAt(Date.now() - QUIET_AFTER_MS), since);
const pageAfter = (found: number) => Math.min(Math.max(found * 3, USUAL_PAGE), LARGEST_PAGE);

/**
 * A video's best file that stays small enough to keep: up to about a megabit
 * a second, else the smallest there is. X's `url` is empty for videos.
 */
const VIDEO_BIT_RATE = 1_000_000;

function videoUrlOf(media: XMediaRaw): string | null {
  const files = (media.variants ?? [])
    .filter((variant) => variant.content_type === 'video/mp4' && variant.url)
    .sort((a, b) => Number(b.bit_rate ?? 0) - Number(a.bit_rate ?? 0));
  const file = files.find((variant) => Number(variant.bit_rate ?? 0) <= VIDEO_BIT_RATE) ?? files[files.length - 1];
  return file ? String(file.url) : null;
}

function attachmentOf(media: XMediaRaw | undefined): XDmEvent['mediaUrls'][number] | null {
  if (!media) return null;
  const direct = media.url ? String(media.url) : null;
  if (media.type === 'photo') return direct ? { kind: 'photo', url: direct } : null;
  if (media.type !== 'video' && media.type !== 'animated_gif') return direct ? { kind: 'audio', url: direct } : null;
  const video = videoUrlOf(media) ?? direct;
  if (video) return { kind: 'video', url: video };
  // No file of the video itself: at least the picture it starts with.
  return media.preview_image_url ? { kind: 'photo', url: String(media.preview_image_url) } : null;
}

function dmEventsOf({ data, includes }: XAnswer<XDmEventRaw[]>): XDmEvent[] {
  const users = new Map((includes?.users ?? []).map((user) => [String(user.id), user] as const));
  const media = new Map((includes?.media ?? []).map((item) => [String(item.media_key), item] as const));
  return (Array.isArray(data) ? data : [])
    .filter((event) => event?.event_type === 'MessageCreate' && /^\d+$/.test(String(event.id)))
    .map((event) => {
      const senderId = String(event.sender_id ?? '');
      const keys: unknown[] = Array.isArray(event.attachments?.media_keys) ? event.attachments.media_keys : [];
      return {
        id: String(event.id),
        text: event.text ? String(event.text) : null,
        eventType: 'MessageCreate',
        createdAt: event.created_at ?? null,
        dmConversationId: String(event.dm_conversation_id ?? ''),
        senderId,
        senderName: users.get(senderId)?.name ?? null,
        senderUsername: users.get(senderId)?.username ?? null,
        mediaUrls: keys.map((key) => attachmentOf(media.get(String(key)))).filter((item) => item !== null),
      };
    });
}

/**
 * What one look came to. `pages`: the requests it took, without the small one
 * a quiet account is asked with, for which X's limit has room. `complete`:
 * false where X had still older ones to give.
 */
export type XDmReading = { events: XDmEvent[]; pages: number; complete: boolean };

/**
 * The direct messages newer than the event `since`, oldest first, across all
 * of the account's conversations, its own among them. X answers newest first
 * and takes no "newer than". Without `since`: the latest fifty.
 */
export async function pollDmEvents(credential: BotCredential, since: string | null): Promise<XDmReading> {
  const quiet = isQuiet(since);
  const firstPage = quiet ? 1 : since === null ? PAGE_WITHOUT_SINCE : USUAL_PAGE;
  let found: XDmEvent[] = [];
  let nextToken: string | null = null;
  let pages = quiet ? -1 : 0;
  let oneSize = false;
  do {
    pages += 1;
    const size = oneSize ? LARGEST_PAGE : nextToken ? pageAfter(found.length) : firstPage;
    let answer: XAnswer<XDmEventRaw[]>;
    try {
      answer = await dmEventsPage(credential, size, nextToken);
    } catch (err) {
      // X does not say whether a page may be larger than the one before it.
      // Should it refuse that: from the start once more, all in one size.
      if (!nextToken || oneSize || !(err instanceof TelegramApiError) || err.httpStatus !== 400) throw err;
      oneSize = true;
      found = [];
      answer = await dmEventsPage(credential, LARGEST_PAGE, null);
      pages += 1;
    }
    const events = dmEventsOf(answer);
    const fresh = since ? events.filter((event) => isNewerXEvent(event.id, since)) : events;
    found.push(...fresh);
    const mayHaveMore = since !== null && fresh.length > 0 && fresh.length === events.length;
    nextToken = mayHaveMore && answer.meta?.next_token ? String(answer.meta.next_token) : null;
  } while (nextToken && pages < MAX_PAGES);
  return {
    events: found.sort((a, b) => (isNewerXEvent(a.id, b.id) ? 1 : -1)),
    pages: Math.max(pages, 1),
    complete: !nextToken,
  };
}

function dmEventsPage(credential: BotCredential, size: number, token: string | null): Promise<XAnswer<XDmEventRaw[]>> {
  return callX(credential, {
    method: 'GET',
    path: 'dm_events',
    query: {
      max_results: String(size),
      event_types: 'MessageCreate',
      'dm_event.fields': 'id,text,event_type,created_at,dm_conversation_id,sender_id,attachments',
      expansions: 'sender_id,attachments.media_keys',
      'media.fields': 'url,type,preview_image_url,variants',
      'user.fields': 'username,name',
      ...(token ? { pagination_token: token } : {}),
    },
  });
}

// ── messaging ─────────────────────────────────────────────────────────

async function sendDm(credential: BotCredential, chatId: number | string, message: Record<string, unknown>): Promise<{ message_id: number | string }> {
  const { data } = await callX<{ dm_event_id?: string }>(credential, {
    method: 'POST',
    path: `dm_conversations/${percentEncode(String(chatId))}/messages`,
    json: message,
  });
  return { message_id: data?.dm_event_id ?? 0 };
}

/** The messages one text needs. Plain text only: X's direct messages take no formatting and no buttons. */
function messagesOf(credential: BotCredential, chatId: number | string, text: string): ReplyMessage[] {
  const parts = splitText(text, TEXT_LIMIT, () => 1);
  if (!parts.length) parts.push({ text: '…', left: '' });
  return parts.map((part) => ({ left: part.left, send: () => sendDm(credential, chatId, { text: part.text }) }));
}

export async function sendMessage(
  credential: BotCredential,
  input: { chatId: number | string; text: string; onPart?: OnPart },
): Promise<{ message_id: number | string }> {
  const sent = await sendInOrder(messagesOf(credential, input.chatId, input.text), input.onPart);
  return sent[sent.length - 1];
}

/** No typing-indicator endpoint exists on the X DM API. */
export async function sendChatAction(): Promise<void> {
  /* not applicable */
}

/** X cannot edit a delivered DM. */
export async function editMessageText(): Promise<void> {
  throw new TelegramApiError('X cannot edit a delivered message', 400, null, null, false);
}

/** No quick replies on X DMs, so nothing to acknowledge. */
export async function answerCallbackQuery(): Promise<void> {
  /* not applicable */
}

// ── media ─────────────────────────────────────────────────────────────

/** Inbound X media arrives as an absolute URL. */
export async function getFile(
  _credential: BotCredential,
  fileId: string,
): Promise<{ file_path: string; file_size?: number }> {
  if (!/^https:\/\//i.test(fileId)) {
    throw new TelegramApiError('X media reference is not a URL', 400, null, null, false);
  }
  return { file_path: fileId };
}

/** Where X keeps a picture sent in a direct message: for the two people in it only, unlike its public CDN. */
const PRIVATE_MEDIA = /^https:\/\/ton\.(?:twitter|x)\.com\/(?:[^?#]+\/)?dm\/([\w-]+)\/([\w-]+)\/([\w.-]+)(?:[?#]|$)/i;

export async function downloadFile(credential: BotCredential, filePath: string, maxBytes: number): Promise<Uint8Array> {
  const cred = credentialOf(typeof credential === 'string' ? credential : credential.token);
  const parts = PRIVATE_MEDIA.exec(filePath);
  // OAuth 2.0 reads it through the API, the old keys at the address itself.
  const url = parts && cred.kind === 'oauth2' ? `${API_ROOT}/dm_conversations/media/${parts[1]}/${parts[2]}/${parts[3]}` : filePath;
  const { origin } = new URL(url);
  try {
    const { bytes } = await fetchBytesBounded(url, {
      maxBytes,
      maxRedirects: 3,
      validate: (hop) => assertPublicHttpUrl(hop),
      headers: (hop) => (parts && hop.origin === origin ? { Authorization: authorizationOf(cred, 'GET', url) } : undefined),
    });
    return bytes;
  } catch (err) {
    throw mediaDownloadError(err, 'X');
  }
}

/** What X takes as a picture in one upload. */
const IMAGE_MAX_BYTES = 5 * 1024 * 1024;

/** Fetches a picture and uploads it to X: the id a message attaches it by. */
async function uploadImage(credential: BotCredential, imageUrl: string): Promise<string> {
  // The URL comes from a queued job payload: every hop is checked, and the
  // download ends at the upload's own limit.
  const { bytes, contentType } = await fetchBytesBounded(imageUrl, {
    maxBytes: IMAGE_MAX_BYTES,
    maxRedirects: 3,
    validate: (url) => assertPublicHttpUrl(url, { allowHttp: true }),
  }).catch((err: unknown) => {
    throw mediaDownloadError(err, 'X');
  });
  const type = contentType?.startsWith('image/') ? contentType : 'image/jpeg';
  const form = new FormData();
  form.append('media_category', 'dm_image');
  form.append('media', new Blob([Buffer.from(bytes)], { type }), 'image');
  const { data } = await callX<{ id?: string }>(credential, { method: 'POST', path: 'media/upload', form });
  if (!data?.id) throw new TelegramApiError('X media upload returned no media id', 502, null, null, true);
  return data.id;
}

/**
 * A picture goes out as a picture. Everything else, and a picture X does not
 * take, goes as a link: an attachment is never lost without a word. Where X
 * cannot take it just now, or our own server is restarting, the picture waits
 * instead of becoming a link.
 */
export async function sendMedia(
  credential: BotCredential,
  input: { chatId: number | string; kind: string; url: string; caption?: string | null; onPart?: OnPart },
): Promise<{ message_id: number | string }> {
  const caption = input.caption?.trim() ?? '';
  const isPicture = /^(photo|image)$/i.test(input.kind) && caption.length <= TEXT_LIMIT;
  const mediaId = isPicture
    ? await uploadImage(credential, input.url).catch((err: Error) => {
        if (err instanceof TelegramApiError && err.retryable) throw err;
        console.warn('[channels-worker] x picture goes out as a link:', redactXToken(err.message));
        return null;
      })
    : null;
  if (!mediaId) return sendMessage(credential, { ...input, text: [caption, input.url].filter(Boolean).join('\n') });
  const picture = { ...(caption ? { text: caption } : {}), attachments: [{ media_id: mediaId }] };
  const [sent] = await sendInOrder([{ left: '', send: () => sendDm(credential, input.chatId, picture) }]);
  return sent;
}

// ── profile (managed inside the X app) ─────────────────────────────────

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

/** Contact avatar: the address of the user's own picture; null for a user X does not show. A lookup that failed is thrown. */
export async function getUserProfilePhotoFileId(credential: BotCredential, userId: string | number): Promise<string | null> {
  const { data } = await callX<{ profile_image_url?: unknown }>(credential, {
    method: 'GET',
    path: `users/${percentEncode(String(userId))}`,
    query: { 'user.fields': 'profile_image_url' },
  }).catch((err: unknown) => {
    if (isAnsweredNo(err)) return { data: undefined };
    throw err;
  });
  const url = data?.profile_image_url ? String(data.profile_image_url) : '';
  return /^https:\/\//i.test(url) ? url : null;
}
