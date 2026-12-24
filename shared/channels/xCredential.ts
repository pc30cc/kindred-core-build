/**
 * THE CREDENTIAL OF AN X (TWITTER) ACCOUNT, as it lies encrypted in
 * `plugin_secrets`. Core writes it once the owner has signed in on X's own
 * page, the Channels Worker renews and uses it: both read its shape here.
 *
 *  - `oauth2`: the workspace's own X app and the token pair X gave for the
 *    account. The access token lives two hours, and every renewal replaces the
 *    refresh token as well.
 *  - `oauth1`: the four fixed keys of a connection made before that sign-in
 *    existed. Nothing writes them any more, and X stops taking them on
 *    31 March 2027.
 *
 * PURE module (no I/O).
 */

export type XOAuth2Credential = {
  kind: 'oauth2';
  clientId: string;
  clientSecret: string;
  accessToken: string;
  refreshToken: string;
  /** When the access token ends (epoch milliseconds). */
  expiresAt: number;
  /** Somebody is renewing the pair, and has until then (worker/channels/xAccessToken.ts). */
  renewingUntil?: number;
};

export type XOAuth1Credential = {
  kind: 'oauth1';
  apiKey: string;
  apiSecret: string;
  accessToken: string;
  accessTokenSecret: string;
};

export type XCredential = XOAuth2Credential | XOAuth1Credential;

/** The JSON envelope the secret holds. */
export function serializeXCredential(credential: XOAuth2Credential): string {
  return JSON.stringify({
    client_id: credential.clientId,
    client_secret: credential.clientSecret,
    access_token: credential.accessToken,
    refresh_token: credential.refreshToken,
    expires_at: credential.expiresAt,
    ...(credential.renewingUntil ? { renewing_until: credential.renewingUntil } : {}),
  });
}

/** Throws, without naming a value, when the envelope is not one of the two kinds. */
export function parseXCredential(raw: string): XCredential {
  let parsed: Record<string, unknown> | null;
  try {
    parsed = JSON.parse(raw) as Record<string, unknown> | null;
  } catch {
    throw new Error('X credential is not a valid JSON envelope');
  }
  const text = (key: string) => String(parsed?.[key] ?? '').trim();
  const accessToken = text('access_token');

  const [clientId, clientSecret, refreshToken] = [text('client_id'), text('client_secret'), text('refresh_token')];
  if (clientId && clientSecret && accessToken && refreshToken) {
    const renewingUntil = Number(parsed?.renewing_until) || 0;
    return {
      kind: 'oauth2',
      clientId,
      clientSecret,
      accessToken,
      refreshToken,
      expiresAt: Number(parsed?.expires_at) || 0,
      ...(renewingUntil ? { renewingUntil } : {}),
    };
  }

  const [apiKey, apiSecret, accessTokenSecret] = [text('api_key'), text('api_secret'), text('access_token_secret')];
  if (apiKey && apiSecret && accessToken && accessTokenSecret) {
    return { kind: 'oauth1', apiKey, apiSecret, accessToken, accessTokenSecret };
  }

  throw new Error('X credential is missing a part of its app or of its tokens');
}

/**
 * Takes X's tokens, keys and codes out of a text before it is logged or kept:
 * any run of forty or more letters, digits, dashes and underscores. Ids of
 * conversations (two user ids with a dash) are shorter.
 */
export function redactXToken(text: string): string {
  return text.replace(/[A-Za-z0-9_-]{40,}/g, '[REDACTED_ACCESS_TOKEN]');
}
