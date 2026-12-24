/**
 * The single-use `state` of a mailbox OAuth connect (Gmail, Yahoo Mail),
 * bound to the member who started it.
 *
 * The provider's redirect lands on one fixed, unauthenticated callback, so a
 * state alone proved only that SOMEONE started a connect for a workspace. An
 * attacker could start one in their own workspace and send a victim the
 * consent link ("connect our shared inbox"): the victim's consent connected
 * the victim's mailbox (read, modify, send) to the attacker's workspace.
 *
 * Now the callback exchanges nothing. It hands the code and state to the web
 * panel, which finishes the connect with the signed-in member's own session
 * (POST /api/plugins/{gmail,yahoo}/oauth/complete); the state is consumed
 * only by the member who started it (`initiated_by`), and the code is worth
 * nothing without the platform's client secret.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';

export type MailOAuthProvider = 'gmail' | 'yahoo';

/**
 * The page that finishes the connect: the mailbox itself, or the plugin's own
 * page when it was started there. It travels inside `state`, behind the token
 * (which is base64url, so it never holds a dot): both providers send `state`
 * back untouched, on a refusal too, and there is no column for it.
 */
export type MailOAuthReturn = 'email' | 'plugins';
const RETURN_TO_PLUGINS = '.plugins';

/** The `state` parameter of the consent link. */
export function mailOAuthStateParam(token: string, returnTo: MailOAuthReturn): string {
  return returnTo === 'plugins' ? `${token}${RETURN_TO_PLUGINS}` : token;
}

export function parseMailOAuthState(state: string): { token: string; returnTo: MailOAuthReturn } {
  return state.endsWith(RETURN_TO_PLUGINS)
    ? { token: state.slice(0, -RETURN_TO_PLUGINS.length), returnTo: 'plugins' }
    : { token: state, returnTo: 'email' };
}

export interface MailOAuthStateRow {
  token: string;
  workspace_id: string;
  installation_id: string;
  initiated_by: string | null;
  consumed_at: string | null;
  expires_at: string;
}

/** The state, used up or too old as it may be: it still says where the connect was started. */
export async function findMailOAuthState(
  config: ServerConfig,
  provider: MailOAuthProvider,
  /** As the provider sent it back (mailOAuthStateParam). */
  state: string,
): Promise<MailOAuthStateRow | null> {
  const { token } = parseMailOAuthState(state);
  if (!token) return null;
  const { data, error } = await getServiceClient(config)
    .from('channel_oauth_states')
    .select('token, workspace_id, installation_id, initiated_by, consumed_at, expires_at')
    .eq('token', token)
    .eq('provider', provider)
    .maybeSingle();
  return error ? null : (data as MailOAuthStateRow | null);
}

export const isUsableMailOAuthState = (row: MailOAuthStateRow | null): boolean =>
  !!row && !row.consumed_at && new Date(row.expires_at).getTime() >= Date.now();

/** The state, while it is still usable (not consumed, not expired); else null. */
export async function readMailOAuthState(
  config: ServerConfig,
  provider: MailOAuthProvider,
  state: string,
): Promise<MailOAuthStateRow | null> {
  const row = await findMailOAuthState(config, provider, state);
  return isUsableMailOAuthState(row) ? row : null;
}

/**
 * Consumes the state for the member who started it. Null when the state is
 * unusable, belongs to another member, or another request consumed it first.
 */
export async function consumeMailOAuthState(
  config: ServerConfig,
  provider: MailOAuthProvider,
  state: string,
  userId: string,
): Promise<MailOAuthStateRow | null> {
  const row = await readMailOAuthState(config, provider, state);
  if (!row || !userId || row.initiated_by !== userId) return null;
  // Mark used before anything else, so a retried or duplicated completion
  // can never replay the same code twice.
  const { error, count } = await getServiceClient(config)
    .from('channel_oauth_states')
    .update({ consumed_at: new Date().toISOString() }, { count: 'exact' })
    .eq('token', row.token)
    .eq('provider', provider)
    .eq('initiated_by', userId)
    .is('consumed_at', null);
  if (error || !count) return null;
  return row;
}
