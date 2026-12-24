/**
 * X'S OAUTH 2.0: the address of its consent page, and the token endpoint that
 * turns the page's one-time code into a token pair, and a refresh token into
 * the next pair.
 *
 * Core asks for the first pair while the browser is on its way back from X
 * (./signIn.ts); the Channels Worker asks for every later one
 * (worker/channels/xAccessToken.ts). The app is a "confidential client": it
 * proves itself with HTTP Basic, by the workspace's own Client ID and Client
 * Secret. Nothing that was sent is ever quoted in an error.
 */
import { createHash } from 'node:crypto';
import { redactXToken } from '../../../../shared/channels/xCredential.js';
import { readCapped } from '../../../../shared/net/boundedFetch.js';

const AUTHORIZE_URL = 'https://x.com/i/oauth2/authorize';
const TOKEN_URL = 'https://api.x.com/2/oauth2/token';
/** Long enough not to give up on a renewal X has carried out: its answer is the only copy of the new pair. */
const TOKEN_TIMEOUT_MS = 20_000;
const MAX_ANSWER_BYTES = 64 * 1024;
/** What X documents; only for an answer that does not say. */
const ACCESS_TOKEN_SECONDS = 7200;

/** Without these nothing can be read or answered. */
const MESSAGE_SCOPES = ['tweet.read', 'users.read', 'dm.read', 'dm.write'] as const;
/** `media` uploads pictures (without it they go out as links); `offline.access` gives the refresh token. */
const SCOPES = [...MESSAGE_SCOPES, 'media', 'offline.access'];

/** The workspace's own app at X. */
export interface XApp {
  clientId: string;
  clientSecret: string;
}

export interface XTokens {
  accessToken: string;
  refreshToken: string | null;
  /** Epoch milliseconds. */
  expiresAt: number;
  scopes: string[];
}

export type XTokenErrorCode = 'x_app_rejected' | 'x_sign_in_expired' | 'x_access_withdrawn' | 'provider_unreachable';

export class XTokenError extends Error {
  constructor(readonly code: XTokenErrorCode, message: string) {
    super(message);
    this.name = 'XTokenError';
  }
}

/** Where to send the browser. Only the verifier's hash travels; the verifier itself goes with the code later (PKCE). */
export function xAuthorizeUrl(input: { clientId: string; redirectUri: string; state: string; verifier: string }): string {
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    scope: SCOPES.join(' '),
    state: input.state,
    code_challenge: createHash('sha256').update(input.verifier).digest('base64url'),
    code_challenge_method: 'S256',
  });
  // X writes the spaces between the scopes as %20.
  return `${AUTHORIZE_URL}?${query.toString().replace(/\+/g, '%20')}`;
}

/** Whether the owner gave everything a connection needs. An answer that names no scopes gave what was asked for. */
export function grantsDirectMessages(tokens: XTokens): boolean {
  if (!tokens.refreshToken) return false;
  return !tokens.scopes.length || MESSAGE_SCOPES.every((scope) => tokens.scopes.includes(scope));
}

type TokenAnswer = { status: number; body: Record<string, unknown> | null };

async function askTokenEndpoint(app: XApp, form: Record<string, string>): Promise<TokenAnswer> {
  let text: string;
  let status: number;
  try {
    const response = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${app.clientId}:${app.clientSecret}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: new URLSearchParams(form).toString(),
      redirect: 'error',
      signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
    });
    status = response.status;
    text = Buffer.from(await readCapped(response, MAX_ANSWER_BYTES)).toString('utf8');
  } catch (err) {
    throw new XTokenError('provider_unreachable', `X token endpoint did not answer: ${redactXToken(String((err as Error)?.message ?? err)).slice(0, 200)}`);
  }
  try {
    const body: unknown = JSON.parse(text);
    return { status, body: body && typeof body === 'object' ? (body as Record<string, unknown>) : null };
  } catch {
    return { status, body: null };
  }
}

/**
 * What X itself said against the request; null when it did not. A limit, a
 * failure on X's side or a page of somebody in between (no JSON) says nothing
 * about the app or the token.
 */
function refusalOf({ status, body }: TokenAnswer): { error: string; words: string } | null {
  if (!body || status < 400 || status >= 500 || status === 408 || status === 429) return null;
  return { error: String(body.error ?? body.title ?? ''), words: String(body.error_description ?? body.detail ?? '') };
}

function tokensOf({ status, body }: TokenAnswer): XTokens {
  const accessToken = typeof body?.access_token === 'string' ? body.access_token : '';
  if (status >= 400 || !accessToken) {
    throw new XTokenError('provider_unreachable', `X token endpoint answered [${status}] without a token`);
  }
  const seconds = Number(body?.expires_in);
  return {
    accessToken,
    refreshToken: typeof body?.refresh_token === 'string' && body.refresh_token ? body.refresh_token : null,
    expiresAt: Date.now() + (seconds > 0 ? seconds : ACCESS_TOKEN_SECONDS) * 1000,
    scopes: String(body?.scope ?? '').split(/\s+/).filter(Boolean),
  };
}

/** The first pair, for the code X's page sent back. The code works once, for 30 seconds. */
export async function exchangeXCode(app: XApp, input: { code: string; verifier: string; redirectUri: string }): Promise<XTokens> {
  const answer = await askTokenEndpoint(app, {
    grant_type: 'authorization_code',
    code: input.code,
    redirect_uri: input.redirectUri,
    code_verifier: input.verifier,
  });
  const refusal = refusalOf(answer);
  if (refusal) {
    // A code that is spent or late is answered `invalid_grant`, or
    // `invalid_request` with words about the code. The rest is the app: its
    // keys, or a callback address that is not entered there.
    const aboutTheCode =
      refusal.error === 'invalid_grant' ||
      (refusal.error === 'invalid_request' && /\bcode\b/i.test(refusal.words) && !/redirect/i.test(refusal.words));
    throw new XTokenError(
      aboutTheCode ? 'x_sign_in_expired' : 'x_app_rejected',
      `X refused the code [${answer.status}] ${redactXToken(`${refusal.error}: ${refusal.words}`).slice(0, 300)}`,
    );
  }
  return tokensOf(answer);
}

/** The next pair. The refresh token sent stops working, so the new one must be kept before it is used. */
export async function renewXTokens(app: XApp, refreshToken: string): Promise<XTokens> {
  const answer = await askTokenEndpoint(app, { grant_type: 'refresh_token', refresh_token: refreshToken });
  const refusal = refusalOf(answer);
  if (refusal) {
    throw new XTokenError(
      'x_access_withdrawn',
      `X refused the refresh token [${answer.status}] ${redactXToken(`${refusal.error}: ${refusal.words}`).slice(0, 300)}`,
    );
  }
  return tokensOf(answer);
}
