/**
 * Meta's Graph API, as the WhatsApp Cloud API and Instagram Messaging clients
 * share it: one version, one transport, one reading of its errors.
 *
 * Runs in the Channels Worker only. The access token travels in the
 * Authorization header, never in a URL, and is redacted from every error.
 */

import { transportFailure } from '../apiError.js';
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

  let response: Response | null = null;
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
    // A question whose answer was lost has done nothing yet: only a POST can be done by then.
    const done = method === 'POST' ? response : null;
    throw transportFailure(`${label} transport failure on ${path}: ${redactToken(String((err as Error).message))}`, done);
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
