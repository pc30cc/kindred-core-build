/**
 * CONNECTING X ON ITS OWN SIGN-IN PAGE, through the workspace's own X app.
 *
 *   start     what the sign-in needs later is kept encrypted in the
 *             installation's own `plugin_secrets` slot: who started it, the
 *             PKCE verifier, the app's keys, fifteen minutes to finish. X's
 *             page gets a `state` that names the installation and carries 32
 *             random bytes.
 *   callback  X's code works once and for 30 seconds, so it is turned into
 *             tokens right here, before anybody has signed in to the panel,
 *             and the tokens go into the same slot.
 *   complete  the panel takes them out, once, as the member who started.
 *             The app's keys stay until the account is connected: X shows a
 *             Client Secret only once, and a refused connect is tried again.
 *
 * The callback is public, and a state alone proves only that SOMEONE started
 * a sign-in: a member could send the consent link to another person and get
 * that person's messages into their own workspace (as for the mailboxes,
 * ../mailOAuthState.ts). So the browser that comes back from X is given a
 * receipt nobody else sees, and without it nothing can be completed.
 *
 * Every step changes the slot only if nobody else has since it was read
 * (plugins/secrets.ts), which is what makes "once" true.
 */
import type { ServerConfig } from '../../../config.js';
import { botProvider } from '../../../../shared/channels/botProviders.js';
import { parseXCredential, serializeXCredential } from '../../../../shared/channels/xCredential.js';
import { resolvePublicApiOrigin } from '../../billing/callbackUrl.js';
import { randomToken, safeEqual, sha256Hex } from '../../invitations/tokens.js';
import {
  readPluginSecret,
  readSecretVersion,
  replaceSecretVersion,
  secretSlot,
  storePluginSecret,
  takeSecretVersion,
  type SecretSlot,
} from '../../plugins/secrets.js';
import { ensureInstalled, getInstallation, getInstallationById } from '../../plugins/state.js';
import { XTokenError, exchangeXCode, grantsDirectMessages, xAuthorizeUrl, type XApp, type XTokens } from './oauth.js';

const PLUGIN_ID = 'x';
const CALLBACK_PATH = '/api/plugins/x/oauth/callback';
const SIGN_IN_TTL_MS = 15 * 60_000;
const slots = botProvider(PLUGIN_ID).secretKeys;

/** Codes of shared/plugins/errorCodes.ts. */
export type XSignInProblem =
  | 'x_sign_in_expired'
  | 'x_access_denied'
  | 'x_app_rejected'
  | 'x_dm_permission_missing'
  | 'provider_unreachable';

/** A sign-in under way, as the slot holds it. */
type OpenSignIn = {
  /** The random half of `state`. */
  token: string;
  workspaceId: string;
  startedBy: string;
  verifier: string;
  redirectUri: string;
  app: XApp;
  expiresAt: number;
  /** Hash of the code X sent back: it must never be sent to X twice. */
  codeHash?: string;
  /** What the browser that came back from X was given, and the credential that waits for it. */
  receipt?: string;
  credential?: string;
};

type Found = { slot: SecretSlot; version: string; open: OpenSignIn };

/** The exact address X must send the browser back to, as the owner enters it in their app; null when this server does not know its own. */
async function callbackUrl(config: ServerConfig): Promise<string | null> {
  try {
    return `${await resolvePublicApiOrigin(config.supabaseUrl, config.supabaseServiceRoleKey)}${CALLBACK_PATH}`;
  } catch {
    return null;
  }
}

async function readOpen(slot: SecretSlot): Promise<Found | null> {
  const secret = await readSecretVersion(slot);
  return secret ? { slot, version: secret.version, open: JSON.parse(secret.value) as OpenSignIn } : null;
}

/** The installation a state names and its random half; nothing for what is no state of ours. */
const stateParts = (state: string) => /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.([A-Za-z0-9_-]{43})$/.exec(state)?.slice(1) ?? [];

/** The sign-in this state belongs to, expired or not; null for any other state. */
async function findByState(config: ServerConfig, state: string): Promise<Found | null> {
  const [installationId, token] = stateParts(state);
  if (!installationId) return null;
  const found = await readOpen(secretSlot(config, installationId, slots.signIn));
  return found && safeEqual(found.open.token, token) ? found : null;
}

/** The app of the connection in place; else of a sign-in that was not finished, so its keys need not be entered again. */
async function storedApp(config: ServerConfig, installationId: string): Promise<XApp | null> {
  const live = await readPluginSecret(config, installationId, slots.live);
  const credential = live ? parseXCredential(live) : null;
  if (credential?.kind === 'oauth2') return { clientId: credential.clientId, clientSecret: credential.clientSecret };
  return (await readOpen(secretSlot(config, installationId, slots.signIn)))?.open.app ?? null;
}

/** What the panel shows beside the sign-in: the address to enter at X, and which app is stored. Never a secret. */
export async function xSignInView(
  config: ServerConfig,
  installationId: string,
): Promise<{ callbackUrl: string | null; clientId: string | null }> {
  const app = await storedApp(config, installationId).catch(() => null);
  return { callbackUrl: await callbackUrl(config), clientId: app?.clientId ?? null };
}

export type XSignInStart =
  | { ok: true; url: string }
  /** No app was given and none is stored; or the server does not know its public address. */
  | { ok: false; reason: 'invalid_credentials' | 'service_not_ready' };

/** Starts a sign-in (the one before it, if any, ends) and answers where to send the browser. */
export async function startXSignIn(
  config: ServerConfig,
  input: { workspaceId: string; userId: string; app: XApp | null },
): Promise<XSignInStart> {
  const redirectUri = await callbackUrl(config);
  if (!redirectUri) return { ok: false, reason: 'service_not_ready' };

  const existing = await getInstallation(config, input.workspaceId, PLUGIN_ID);
  const app = input.app ?? (existing ? await storedApp(config, existing.id) : null);
  if (!app) return { ok: false, reason: 'invalid_credentials' };

  const installation = await ensureInstalled(config, input.workspaceId, PLUGIN_ID, input.userId);
  const open: OpenSignIn = {
    token: randomToken(32),
    workspaceId: input.workspaceId,
    startedBy: input.userId,
    verifier: randomToken(32),
    redirectUri,
    app,
    expiresAt: Date.now() + SIGN_IN_TTL_MS,
  };
  await storePluginSecret(config, installation.id, slots.signIn, JSON.stringify(open));
  return {
    ok: true,
    url: xAuthorizeUrl({ clientId: app.clientId, redirectUri, state: `${installation.id}.${open.token}`, verifier: open.verifier }),
  };
}

export interface XCallbackOutcome {
  /** Where the sign-in was started; null when the state names no workspace. */
  workspaceId: string | null;
  /** What the panel completes the sign-in with; null when there is nothing to complete. */
  receipt: string | null;
  /** Why there is nothing to complete. */
  problem: XSignInProblem | null;
}

/** X has sent the browser back, with a code or with a refusal. */
export async function receiveXCallback(
  config: ServerConfig,
  query: { state: string; code: string; error: string },
): Promise<XCallbackOutcome> {
  const found = await findByState(config, query.state);
  if (!found) {
    // A newer one has ended it. It still names the workspace whose page says so.
    const [installationId] = stateParts(query.state);
    const installation = installationId ? await getInstallationById(config, installationId).catch(() => null) : null;
    return { workspaceId: installation?.workspace_id ?? null, receipt: null, problem: 'x_sign_in_expired' };
  }
  const { slot, version, open } = found;
  const refused = (problem: XSignInProblem): XCallbackOutcome => ({ workspaceId: open.workspaceId, receipt: null, problem });

  if (query.error) return refused(query.error === 'access_denied' ? 'x_access_denied' : 'x_app_rejected');
  if (!query.code || open.expiresAt <= Date.now()) return refused('x_sign_in_expired');

  const codeHash = sha256Hex(query.code);
  if (open.codeHash) {
    // The same request again (a reload) gets the same answer. Any other code
    // does not: whoever knows only the state must not learn the receipt.
    return open.receipt && safeEqual(open.codeHash, codeHash)
      ? { workspaceId: open.workspaceId, receipt: open.receipt, problem: null }
      : refused('x_sign_in_expired');
  }
  // Marked before X is asked, so no second request sends this code.
  const marked = await replaceSecretVersion(slot, version, JSON.stringify({ ...open, codeHash }));
  if (!marked) return refused('x_sign_in_expired');

  let tokens: XTokens;
  try {
    tokens = await exchangeXCode(open.app, { code: query.code, verifier: open.verifier, redirectUri: open.redirectUri });
  } catch (err) {
    if (!(err instanceof XTokenError)) throw err;
    console.error(`[x] sign-in refused: ${err.message}`);
    // Keys X does not accept are not offered again as "the stored app".
    if (err.code === 'x_app_rejected') await takeSecretVersion(slot, marked);
    return refused(err.code as XSignInProblem);
  }
  if (!grantsDirectMessages(tokens)) return refused('x_dm_permission_missing');

  const receipt = randomToken(32);
  const credential = serializeXCredential({
    kind: 'oauth2',
    clientId: open.app.clientId,
    clientSecret: open.app.clientSecret,
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    expiresAt: tokens.expiresAt,
  });
  const kept = await replaceSecretVersion(slot, marked, JSON.stringify({ ...open, codeHash, receipt, credential }));
  return kept ? { workspaceId: open.workspaceId, receipt, problem: null } : refused('x_sign_in_expired');
}

export interface FinishedXSignIn {
  workspaceId: string;
  /** What the channel is connected with (shared/channels/xCredential.ts). */
  credential: string;
  /** Uses the sign-in up. True for one caller only. */
  take(): Promise<boolean>;
}

/** A sign-in that is over: the app's keys, and a token no state can name. */
const usedUp = ({ workspaceId, startedBy, redirectUri, app }: OpenSignIn): OpenSignIn => ({
  token: '', workspaceId, startedBy, verifier: '', redirectUri, app, expiresAt: 0,
});

/**
 * The sign-in `userId` may complete: their own, not expired, back from X, and
 * asked for by the browser that came back. Null otherwise, and then nothing is
 * used up: somebody else asking takes nothing away from its owner.
 */
export async function finishedXSignIn(
  config: ServerConfig,
  input: { state: string; receipt: string; userId: string },
): Promise<FinishedXSignIn | null> {
  const found = await findByState(config, input.state);
  if (!found) return null;
  const { slot, version, open } = found;
  if (open.startedBy !== input.userId || open.expiresAt <= Date.now()) return null;
  if (!open.credential || !open.receipt || !safeEqual(open.receipt, input.receipt)) return null;
  return {
    workspaceId: open.workspaceId,
    credential: open.credential,
    take: async () => !!(await replaceSecretVersion(slot, version, JSON.stringify(usedUp(open)))),
  };
}
