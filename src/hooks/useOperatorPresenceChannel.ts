/**
 * INTERNAL LIVE PRESENCE — subscribes the operator panel to the operator-only
 * presence channel `ws:{workspaceId}:operators` for as long as the panel is
 * MOUNTED. Tab visibility is explicitly NOT a factor: switching tabs or
 * minimizing the browser keeps the subscription (and therefore the operator's
 * internal presence) alive. Only unmount/pagehide leaves the channel.
 *
 * Channel membership IS the internal connection signal: the backend reads it
 * through the Centrifugo presence API, so no periodic PostgreSQL write is
 * needed. It feeds `active`/`away`/`disconnected` for teammates ONLY —
 * customer-facing availability is computed from manual status + personal
 * schedule and never from this subscription.
 *
 * The channel also tells the panel what changed in the call center
 * (server/services/callCenter/realtime.ts): refreshCallCenter.
 *
 * When the resolved provider is not Centrifugo (polling / disabled /
 * Supabase, which does not advertise presence), this hook is a no-op and the
 * server keeps using the `operator_presence_live` database fallback fed by
 * `useOperatorHeartbeat`.
 */
import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { refreshCallCenter } from '@/features/calls/callCenterLive';
import { keepSubscribed } from '@/realtime/keepSubscribed';

export function useOperatorPresenceChannel(workspaceId: string | undefined) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!workspaceId) return;
    let leaveChannel: (() => void) | null = null;

    // Presence membership is the operator's ONLY realtime liveness signal, so
    // a subscribe that failed must not pin an open panel to "offline" for its
    // whole session: keepSubscribed and the Centrifugo adapter try again until
    // the channel is held, and join it again whenever it is lost.
    const join = () => {
      leaveChannel ??= keepSubscribed(workspaceId, `ws:${workspaceId}:operators`, {
        onEvent: (payload) => refreshCallCenter(qc, workspaceId, payload),
      }, { vendors: ['centrifugo'] });
    };

    const leave = () => {
      leaveChannel?.();
      leaveChannel = null;
    };

    // A page brought back from the browser's back/forward cache left the
    // channel on pagehide. Visibility never makes it leave.
    const onVisibility = () => {
      if (document.visibilityState === 'visible') join();
    };

    join();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pageshow', join);
    window.addEventListener('pagehide', leave);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pageshow', join);
      window.removeEventListener('pagehide', leave);
      leave();
    };
  }, [workspaceId, qc]);
}
