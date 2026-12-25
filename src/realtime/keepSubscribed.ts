/**
 * Listen to a realtime channel for as long as the caller is there.
 *
 * `resolveClientRealtimeProvider()` answers once, for the moment it is asked.
 * A panel stays open for hours: its first negotiation can fail while the
 * backend restarts, and the server can change the transport later. This keeps
 * one subscription through all of that:
 *
 *   - a negotiation that could not be had is asked for again, 2 to 60 seconds
 *     apart, and the subscriber hears 'error' meanwhile, so what it missed is
 *     read again on the 'open' that follows;
 *   - when the server changes the transport (renegotiateClientRealtime) the
 *     subscription moves to it;
 *   - an adapter that does not rejoin a channel by itself (Supabase) is
 *     subscribed again after it reports the channel lost. Centrifugo owns its
 *     retries;
 *   - a refusal (403) is final until the server changes the transport;
 *   - what has no refetch interval of its own is read on a timer while no push
 *     channel is open (`whileNotLive`), and not a moment longer.
 *
 * Returns the way out, which also stops anything still on its way.
 */
import { resolveClientRealtimeProvider } from '@/realtime';
import { onClientRealtimeRenegotiate } from './resolveClientRealtimeProvider';
import { rtDebug, rtWarn } from './debug';
import type { RealtimeHandlers, RealtimeSubscription, RealtimeVendor } from './types';

const RETRY_MIN_MS = 2_000;
const RETRY_MAX_MS = 60_000;

export interface KeepSubscribedOptions {
  /** Transports worth listening on; on any other nothing is subscribed. */
  vendors?: RealtimeVendor[];
  /** Read again on this interval while the tab is visible and no push arrives. */
  whileNotLive?: { everyMs: number; read: () => void };
}

export function keepSubscribed(
  workspaceId: string,
  channel: string,
  handlers: RealtimeHandlers,
  opts: KeepSubscribedOptions = {},
): () => void {
  let stopped = false;
  let current: { vendor: RealtimeVendor; sub: RealtimeSubscription | null } | null = null;
  let attempt = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let pushed = false;
  /** Bumped by every join: what an older one still brings is not listened to. */
  let run = 0;

  const report: NonNullable<RealtimeHandlers['onStatus']> = (status, info) => {
    pushed = status === 'open' && info?.reason !== 'polling_fallback';
    handlers.onStatus?.(status, info);
  };

  const release = () => {
    const sub = current?.sub;
    current = null;
    try { sub?.unsubscribe(); } catch { /* noop */ }
  };

  const joinLater = () => {
    if (stopped || retryTimer) return;
    const delay = Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** Math.min(attempt, 5));
    attempt += 1;
    retryTimer = setTimeout(() => { retryTimer = null; void join(); }, delay);
  };

  const join = async (): Promise<void> => {
    const mine = ++run;
    const live = () => !stopped && mine === run;
    let before: typeof current = null;
    try {
      const provider = await resolveClientRealtimeProvider(workspaceId);
      if (!live()) return;
      if (provider.unsettled) {
        // Nothing is known about the transport: what is subscribed stays.
        if (!current) report('error', { reason: provider.unsettled });
        if (provider.unsettled === 'unreachable') joinLater();
        return;
      }
      before = current;
      if (before && before.vendor !== provider.vendor) report('closed', { reason: 'transport_changed' });
      if (opts.vendors && !opts.vendors.includes(provider.vendor)) { release(); return; }

      rtDebug('subscription', 'subscribing', { vendor: provider.vendor, channel });
      const mineNow: NonNullable<typeof current> = { vendor: provider.vendor, sub: null };
      current = mineNow;
      let lostOnTheWay = false;
      const rejoinsByItself = provider.vendor === 'centrifugo';
      // A kind of news nobody asked for stays unasked for.
      const heard = <P,>(tell: ((payload: P) => void) | undefined) =>
        tell && ((payload: P) => { if (current === mineNow) tell(payload); });
      const sub = await provider.subscribe(channel, {
        onMessage: heard(handlers.onMessage),
        onTyping: heard(handlers.onTyping),
        onSeen: heard(handlers.onSeen),
        onEvent: heard(handlers.onEvent),
        onStatus: (status, info) => {
          if (stopped || current !== mineNow) return;
          if (status === 'open') { attempt = 0; lostOnTheWay = false; }
          report(status, info);
          if (rejoinsByItself || info?.reason === 'refused') return;
          if (status !== 'error' && status !== 'closed') return;
          // Its handle never hears the channel again: dropped, and joined
          // anew. One that has not answered yet is dropped when it does.
          if (!mineNow.sub) { lostOnTheWay = true; return; }
          release();
          joinLater();
        },
      });
      // The new subscription stands before the old one is given up, so a
      // shared connection is not closed and opened again in between.
      try { before?.sub?.unsubscribe(); } catch { /* noop */ }
      if (stopped || current !== mineNow) { sub.unsubscribe(); return; }
      mineNow.sub = sub;
      if (lostOnTheWay) { release(); joinLater(); }
    } catch (err) {
      try { before?.sub?.unsubscribe(); } catch { /* noop */ }
      if (!live()) return;
      rtWarn('subscription', 'subscribe failed; will retry', { channel, error: (err as Error | undefined)?.message });
      release();
      report('error', { reason: 'subscribe_failed' });
      joinLater();
    }
  };

  const off = onClientRealtimeRenegotiate(workspaceId, () => {
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    attempt = 0;
    void join();
  });
  void join();

  const { whileNotLive } = opts;
  const reading = whileNotLive && setInterval(() => {
    if (!pushed && document.visibilityState === 'visible') whileNotLive.read();
  }, whileNotLive.everyMs);

  return () => {
    stopped = true;
    off();
    if (reading) clearInterval(reading);
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    release();
  };
}
