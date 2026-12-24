/**
 * Call centre events for the operators' panels: a call, a callback, the line
 * or an operator's status changed. The desk then reads it again at once,
 * instead of at its next poll; the polls go on (an event is best-effort).
 *
 * They travel on the operators' channel (`ws:<ws>:operators`), the one every
 * open panel has joined whatever the member's role
 * (src/hooks/useOperatorPresenceChannel.ts). So an event says what changed
 * and names ids only: who called, and who took it, is read over REST with
 * the reader's own rights (two members may be hidden from each other).
 */
import type { ServerConfig } from '../../config.js';
import { resolvePublisher } from '../realtime/resolvePublisher.js';
import { buildOperatorPresenceChannelName } from '../realtime/types.js';

export type CallCenterEventType =
  | 'call_requested'
  | 'call_queued'
  | 'call_ringing'
  | 'call_accepted'
  | 'call_rejected'
  | 'call_cancelled'
  | 'call_missed'
  | 'call_started'
  | 'call_ended'
  | 'callback_requested'
  | 'callback_changed'
  | 'queue_changed'
  | 'agent_status_changed'
  | 'call_assigned'
  | 'call_routed'
  | 'call_transferred'
  | 'call_transfer_failed'
  | 'agent_presence_updated';

/** All an event may name. */
const EVENT_IDS = ['call_id', 'callback_id', 'entry_id'] as const;

export async function publishQueueEvent(
  config: ServerConfig,
  workspaceId: string,
  type: CallCenterEventType,
  payload: Record<string, unknown>,
) {
  try {
    const ids = Object.fromEntries(EVENT_IDS.filter((k) => payload[k] != null).map((k) => [k, payload[k]]));
    const pub = await resolvePublisher(config, workspaceId);
    await pub.publish(buildOperatorPresenceChannelName(workspaceId), {
      type: 'event',
      payload: { kind: 'call_center', event: type, workspace_id: workspaceId, ...ids },
    });
  } catch {/* polling fallback */}
}
