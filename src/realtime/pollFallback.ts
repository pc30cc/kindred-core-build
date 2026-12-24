/**
 * Reads again on a timer while no pushes reach this tab: the platform is on
 * polling, or the socket is down. A hidden tab waits until it is looked at.
 * Give it every status of the subscription, and stop it with it.
 */
import { POLLING_REASON } from './providers/polling';
import type { RealtimeHandlers } from './types';

export interface PollFallback {
  onStatus: NonNullable<RealtimeHandlers['onStatus']>;
  stop(): void;
}

export function pollWithoutPushes(everyMs: number, read: () => void): PollFallback {
  let timer: ReturnType<typeof setInterval> | null = null;
  const stop = () => {
    if (timer) clearInterval(timer);
    timer = null;
  };
  return {
    onStatus(status, info) {
      if (status === 'open' && info?.reason !== POLLING_REASON) stop();
      else timer ??= setInterval(() => { if (document.visibilityState === 'visible') read(); }, everyMs);
    },
    stop,
  };
}
