/**
 * Polling adapter — graceful no-op transport.
 *
 * When realtime is disabled, the negotiation endpoint is unreachable, or
 * the chosen primary transport fails to connect, the resolver returns
 * this adapter. It satisfies the `ClientRealtimeProvider` contract with
 * no-op subscriptions. Queries with their own refetch interval go on as
 * before; the Inbox's lists and its open thread have none and are read again
 * on a timer while no push channel is open (../keepSubscribed.ts).
 */

import type {
  ClientRealtimeProvider,
  RealtimeHandlers,
  RealtimeSubscription,
} from '../types';

export class PollingClientProvider implements ClientRealtimeProvider {
  readonly vendor = 'polling' as const;

  constructor(readonly unsettled?: ClientRealtimeProvider['unsettled']) {}

  async subscribe(_channel: string, handlers: RealtimeHandlers): Promise<RealtimeSubscription> {
    // Surface an advisory "open" status so UI can render a polling badge if it wants.
    handlers.onStatus?.('open', { reason: 'polling_fallback' });
    return {
      unsubscribe: () => {
        handlers.onStatus?.('closed', { reason: 'polling_fallback' });
      },
    };
  }
}
