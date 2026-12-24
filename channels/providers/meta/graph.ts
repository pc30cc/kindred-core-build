/**
 * Meta's Graph API, as the WhatsApp Cloud API and Instagram Messaging clients
 * share it: one version, one transport, one reading of its errors.
 *
 * Runs in the Channels Worker only. The access token travels in the
 * Authorization header, never in a URL, and is redacted from every error.
 */

import { TelegramApiError, type BotCredential } from '../telegram/client.js';
import { botProvider } from '../../../shared/channels/botProviders.js';
import { redactToken } from '../../../shared/channels/redact.js';
import { pluginErrorKeyOf } from '../../../shared/plugins/errorCodes.js';

/**
 * The version every call names. Meta keeps one for about two years (v21.0 ends
 * on 2027-01-21) and then answers it with a later one, unasked.
 */
export const META_GRAPH_VERSION = 'v27.0';

const TIMEOUT_MS = 20_000;

/** Too many calls, or too many messages to one person: the same call works later. */
const THROTTLED = new Set([4, 17, 32, 613, 80007, 130429, 131048, 131056]);

/** Whose call it is, and with what. */
export type GraphCaller = {
  provider: 'whatsapp' | 'instagram';
  accessToken: string;
  apiRoot: string;
};

/**
 * Reads the JSON envelope a Meta credential is stored as. `id` answers digits
 * only: every id becomes part of a path that is called with the token, where
 * anything else could steer the call to another edge.
 */
export function readMetaCredential(
  credential: BotCredential,
  provider: GraphCaller['provider'],
  accountField: string,
): { caller: GraphCaller; accountId: string; id: (field: string) => string | null } {
  const descriptor = botProvider(provider);
  const refuse = (what: string) =>
    new TelegramApiError(`${descriptor.label} credential ${what}`, 400, null, null, false, 'invalid_credentials');

  let envelope: Record<string, unknown> | null;
  try {
    envelope = JSON.parse(typeof credential === 'string' ? credential : credential.token);
  } catch {
    throw refuse('is not a valid JSON envelope');
  }
  const text = (field: string) => String(envelope?.[field] ?? '').trim();
  const id = (field: string) => (/^\d{1,32}$/.test(text(field)) ? text(field) : null);

  const accountId = id(accountField);
  const accessToken = text('access_token');
  if (!accountId || !accessToken) throw refuse(`is missing ${accountField} or access_token`);

  const apiRoot = (typeof credential === 'string' ? null : credential.apiRoot) || descriptor.apiRoot;
  return { caller: { provider, accessToken, apiRoot: apiRoot.replace(/\/+$/, '') }, accountId, id };
}

type GraphError = { code?: unknown; error_subcode?: unknown; message?: unknown };

export async function callGraph<T = unknown>(
  caller: GraphCaller,
  method: 'GET' | 'POST',
  path: string,
  body?: Record<string, unknown>,
): Promise<T> {
  const { label } = botProvider(caller.provider);

  let response: Response;
  let raw: string;
  try {
    response = await fetch(`${caller.apiRoot}/${META_GRAPH_VERSION}/${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${caller.accessToken}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    raw = await response.text();
  } catch (err) {
    throw new TelegramApiError(
      `${label} transport failure on ${path}: ${redactToken(String((err as Error).message))}`,
      0,
      null,
      null,
      true,
    );
  }

  let parsed: { error?: GraphError } | null = null;
  try {
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    /* told by the status below */
  }
  if (response.ok && !parsed?.error) return parsed as T;

  const error = parsed?.error ?? {};
  const code = typeof error.code === 'number' ? error.code : null;
  // 10, 200 and 551 stand for many refusals. Where a sub-code we know says
  // which one (outside the 24 hours, this person cannot be reached), it counts.
  const subcode = typeof error.error_subcode === 'number' ? error.error_subcode : null;
  const told = pluginErrorKeyOf(`${caller.provider}_${subcode}`) ? subcode : code;
  throw new TelegramApiError(
    `${label} ${path} failed [${response.status}]: ${redactToken(String(error.message ?? raw)).slice(0, 500)}`,
    response.status,
    code,
    null,
    response.status === 429 || response.status >= 500 || THROTTLED.has(code ?? 0),
    told === null ? null : `${caller.provider}_${told}`,
  );
}

// ── the account's subscription to the owner's app ─────────────────────

/**
 * Subscribes an account (WhatsApp Business account, Page, Instagram account)
 * to the app the token belongs to. Until that is done a confirmed callback
 * still receives nothing. Safe to repeat. A refusal leaves a connection that
 * can send, so it is answered as a warning, not thrown.
 */
export async function subscribeAccount(caller: GraphCaller, path: string): Promise<string | null> {
  try {
    await callGraph(caller, 'POST', path);
    return null;
  } catch (err) {
    console.warn(`[channels-worker] ${path} was refused:`, (err as Error).message);
    return 'account_not_subscribed';
  }
}

/** Whether an app is subscribed to the account; null when Meta did not say. */
export async function isAccountSubscribed(caller: GraphCaller, accountId: string): Promise<boolean | null> {
  const answer = await callGraph<{ data?: unknown } | null>(caller, 'GET', `${accountId}/subscribed_apps`).catch(() => null);
  return Array.isArray(answer?.data) ? answer.data.length > 0 : null;
}

// ── long texts ────────────────────────────────────────────────────────

/**
 * Cuts a text into messages the provider takes, in order: between paragraphs
 * where it can, else between lines, else between words, and inside a word only
 * when there is nothing else. `sizeOf` counts one character the way the limit
 * is counted. The last part is always the end of the text as it stands.
 */
export function splitText(text: string, limit: number, sizeOf: (character: string) => number): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest) {
    let end = 0;
    let size = 0;
    for (const character of rest) {
      size += sizeOf(character);
      if (size > limit) break;
      end += character.length;
    }
    if (end < rest.length) end = lastBoundary(rest, end);
    parts.push(rest.slice(0, end).trimEnd());
    rest = rest.slice(end).trimStart();
  }
  return parts;
}

/** The best place to cut at or before `end` that leaves the part at least half full. */
function lastBoundary(text: string, end: number): number {
  for (const boundary of ['\n\n', '\n', ' ']) {
    const at = text.lastIndexOf(boundary, end);
    if (at >= end / 2) return at;
  }
  return end;
}

/** Pauses before one message of a reply is tried again. */
const RETRY_AFTER_MS = [1_000, 3_000];

/**
 * Sends the messages of one reply, one after the other. A retried job starts
 * with the first of them again, so once one is out the others are tried again
 * here, and one that will not go fails for good: nobody reads the same part
 * twice.
 */
export async function sendInOrder<T>(sends: ReadonlyArray<() => Promise<T>>): Promise<T[]> {
  const sent: T[] = [];
  for (const send of sends) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        sent.push(await send());
        break;
      } catch (err) {
        if (!sent.length || !(err instanceof TelegramApiError)) throw err;
        if (!err.retryable || attempt >= RETRY_AFTER_MS.length) {
          const which = `message ${sent.length + 1} of ${sends.length}`;
          throw new TelegramApiError(`${which}: ${err.message}`, err.httpStatus, err.errorCode, null, false, err.reason);
        }
        await new Promise((resolve) => setTimeout(resolve, RETRY_AFTER_MS[attempt]));
      }
    }
  }
  return sent;
}
