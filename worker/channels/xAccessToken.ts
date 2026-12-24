/**
 * X'S ACCESS TOKEN, KEPT FRESH.
 *
 * It lives two hours, and X ends the refresh token too each time it is used:
 * two renewals at once would leave one side with a dead pair, and the account
 * would have to sign in again. So a renewal is announced on the secret's own
 * row first (`renewingUntil`), and that write succeeds for one only, across
 * jobs and processes; the others wait for its result and read it from there.
 *
 * Every write goes over exactly the version that was read (plugins/secrets.ts):
 * a sign-in or a disconnect in the meantime wins, and is read instead.
 */
import { TelegramApiError } from '../../channels/providers/telegram/client.js';
import { XTokenError, renewXTokens, type XTokens } from '../../server/services/channels/x/oauth.js';
import { readSecretVersion, replaceSecretVersion, type SecretSlot } from '../../server/services/plugins/secrets.js';
import { parseXCredential, serializeXCredential, type XOAuth2Credential } from '../../shared/channels/xCredential.js';

/** Before the token ends, so none ends on its way to X. */
const RENEW_BEFORE_MS = 5 * 60_000;
/** How long a renewal may take before somebody else takes it over; X's token endpoint is given 20 s. */
const RENEWAL_MS = 30_000;
const LOOK_AGAIN_MS = 500;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** X's own refusal ends the access until somebody signs in again; an outage is waited out. */
function failureOf(err: unknown): unknown {
  if (!(err instanceof XTokenError)) return err;
  const withdrawn = err.code === 'x_access_withdrawn';
  return new TelegramApiError(err.message, withdrawn ? 401 : 0, null, null, !withdrawn, err.code);
}

/** Keeps the new pair. X has ended the old one already, so a database hiccup must not lose it. */
async function keep(slot: SecretSlot, version: string, credential: XOAuth2Credential): Promise<boolean> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return (await replaceSecretVersion(slot, version, serializeXCredential(credential))) !== null;
    } catch (err) {
      if (attempt === 4) throw err;
      await pause(LOOK_AGAIN_MS * attempt);
    }
  }
}

/**
 * The credential to use now, as the slot holds it. `refused` is one X did not
 * take although its time was not over: its token is not used again.
 */
export async function freshXCredential(slot: SecretSlot, refused?: string): Promise<string> {
  const refusedToken = refused ? parseXCredential(refused).accessToken : null;
  for (;;) {
    const secret = await readSecretVersion(slot);
    if (!secret) throw Object.assign(new Error('credential missing'), { permanent: true, notSentBecause: 'not_connected' });
    const credential = parseXCredential(secret.value);
    if (credential.kind === 'oauth1') return secret.value;

    const now = Date.now();
    const left = credential.accessToken === refusedToken ? 0 : credential.expiresAt - now;
    const renewing = (credential.renewingUntil ?? 0) > now;
    if (left > RENEW_BEFORE_MS || (renewing && left > RENEWAL_MS)) return secret.value;
    if (renewing) {
      await pause(LOOK_AGAIN_MS);
      continue;
    }

    const { renewingUntil: _over, ...settled } = credential;
    const mine = await replaceSecretVersion(slot, secret.version, serializeXCredential({ ...settled, renewingUntil: now + RENEWAL_MS }));
    if (!mine) continue;

    let tokens: XTokens;
    try {
      tokens = await renewXTokens(settled, settled.refreshToken);
    } catch (err) {
      await replaceSecretVersion(slot, mine, serializeXCredential(settled)).catch(() => null);
      throw failureOf(err);
    }
    const next: XOAuth2Credential = {
      ...settled,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken ?? settled.refreshToken,
      expiresAt: tokens.expiresAt,
    };
    if (await keep(slot, mine, next)) return serializeXCredential(next);
    // Signed in again, or disconnected, while X answered: what is there now counts.
  }
}
