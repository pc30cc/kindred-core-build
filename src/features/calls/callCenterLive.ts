/**
 * The call center's live lists follow the server's events
 * (server/services/callCenter/realtime.ts): what the desk re-reads on a timer
 * is read at once when something of it changed, so a new call rings without
 * waiting for the next poll. The timers go on, for an event that was lost
 * and for a panel without a socket.
 */
import type { QueryClient } from '@tanstack/react-query';
import type { OperatorEventPayload } from '@/realtime/types';
import { invalidateThrottled } from '@/realtime/invalidationThrottle';

const CALLS = ['overview', 'queue', 'call'];
const CALLBACKS = ['overview', 'callbacks'];
const OPERATORS = ['presence', 'agent-status'];

/** Only lists on screen are read; the log and the recordings, which no timer re-reads either, are left alone. */
export function refreshCallCenter(qc: QueryClient, workspaceId: string, payload: OperatorEventPayload): void {
  if (payload?.kind !== 'call_center') return;
  const lists = payload.callback_id ? CALLBACKS
    : payload.event === 'agent_status_changed' ? OPERATORS
      : CALLS;
  for (const list of lists) invalidateThrottled(qc, ['call-center', list, workspaceId]);
}
