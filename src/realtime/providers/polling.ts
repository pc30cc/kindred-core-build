/**
 * Polling adapter — the stand-in while this tab has no live transport: the
 * platform is on polling (its setting, a lock, a failover), realtime is
 * switched off, or nothing answered when the tab asked.
 *
 * It satisfies the `ClientRealtimeProvider` contract and delivers no pushes.
 * It says so with its status (`open`, reason `POLLING_REASON`), and the Inbox
 * reads again on a timer then (pollFallback.ts). Once the server hands out a
 * live transport again, its subscriptions move to that one (`liveAgain`): a
 * tab opened meanwhile must not stay without live messages until a reload.
 */

import type {
  ClientRealtimeProvider,
  RealtimeHandlers,
  RealtimeSubscription,
} from '../types';

/** The reason an `open` carries when no pushes come with it. */
export const POLLING_REASON = 'polling_fallback';

/** Keeps `move` until the workspace's transport is live again; answers how to forget it. */
export type LiveAgain = (move: (provider: ClientRealtimeProvider) => void) => () => void;

export class PollingClientProvider implements ClientRealtimeProvider {
  readonly vendor = 'polling' as const;

  constructor(private readonly liveAgain?: LiveAgain) {}

  async subscribe(channel: string, handlers: RealtimeHandlers): Promise<RealtimeSubscription> {
    handlers.onStatus?.('open', { reason: POLLING_REASON });
    let ended = false;
    let moved = false;
    let live: RealtimeSubscription | null = null;
    const forget = this.liveAgain?.((provider) => {
      if (ended || moved) return;
      moved = true;
      // As after any lost connection: what was missed is read again on `open`.
      handlers.onStatus?.('closed', { reason: 'transport_changed' });
      void provider.subscribe(channel, handlers)
        .then((sub) => { if (ended) sub.unsubscribe(); else live = sub; })
        .catch(() => handlers.onStatus?.('error', { reason: 'transport_changed' }));
    });
    return {
      unsubscribe: () => {
        if (ended) return;
        ended = true;
        forget?.();
        if (moved) live?.unsubscribe();
        else handlers.onStatus?.('closed', { reason: POLLING_REASON });
      },
    };
  }
}
