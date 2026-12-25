/**
 * Realtime after a member's rights changed.
 *
 * The token routes check rights when a token is minted; an open connection
 * keeps what it has until its token runs out. So once a change is committed
 * (suspended, removed, a role without an Inbox, a paused seat, a blocked or
 * deleted account, sessions revoked) the person's connections are closed.
 * Their clients connect again with new tokens, which are given by today's
 * rights: whoever may still read a channel is back within seconds.
 *
 * Best effort and never awaited by an answer: the change itself has already
 * happened, and a connection that could not be closed ends with its token.
 */
import type { ServerConfig } from '../../config.js';
import { resolveCentrifugoApiEndpoints } from './apiEndpoints.js';

/** 4000-4499: Centrifugo's range for "connect again" (4500 and up would end the client). */
const RIGHTS_CHANGED = { code: 4100, reason: 'rights changed' };
/** The nodes of one cluster share a broker, so one that answers reaches all; the rest are its stand-ins. */
const MAX_ENDPOINTS = 3;

/**
 * Closes every realtime connection of a member, those of a Super Admin who
 * looks at their panel ("Login as user", routes/realtime.ts) included. True
 * when Centrifugo took it. Never throws.
 */
export async function disconnectMember(config: ServerConfig, userId: string): Promise<boolean> {
  if (!userId) return false;
  const names = [`op_${userId}`, `view_${userId}`];
  try {
    for (const endpoint of (await resolveCentrifugoApiEndpoints(config, { earlierSockets: true })).slice(0, MAX_ENDPOINTS)) {
      const results = await Promise.all(names.map((name) => endpoint.driver.disconnect(name, RIGHTS_CHANGED)));
      const refused = results.find((result) => !result.ok);
      if (!refused) return true;
      console.warn('[realtime] closing a member\'s connections failed:', endpoint.id, refused.error);
    }
  } catch (err) {
    console.warn('[realtime] closing a member\'s connections failed:', err instanceof Error ? err.message : err);
  }
  return false;
}
