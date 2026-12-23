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
import { loadRealtimeConfig } from './store.js';

/** 4000-4499: Centrifugo's range for "connect again" (4500 and up would end the client). */
const RIGHTS_CHANGED = { code: 4100, reason: 'rights changed' };
/** The nodes of one cluster share a broker, so one that answers reaches all; the rest are its stand-ins. */
const MAX_ENDPOINTS = 3;

/** Closes every realtime connection of a member. True when Centrifugo took it. Never throws. */
export async function disconnectMember(config: ServerConfig, userId: string): Promise<boolean> {
  if (!userId) return false;
  try {
    const cfg = await loadRealtimeConfig(config);
    if (!cfg.enabled || cfg.vendor !== 'centrifugo') return false;
    for (const endpoint of (await resolveCentrifugoApiEndpoints(config)).slice(0, MAX_ENDPOINTS)) {
      const result = await endpoint.driver.disconnect(`op_${userId}`, RIGHTS_CHANGED);
      if (result.ok) return true;
      console.warn('[realtime] closing a member\'s connections failed:', endpoint.id, result.error);
    }
  } catch (err) {
    console.warn('[realtime] closing a member\'s connections failed:', err instanceof Error ? err.message : err);
  }
  return false;
}
