/**
 * How long a call in progress waits for a colleague after it was handed over
 * (routing.ts: a transfer, an assignment, an operator who lost their place).
 * Its place in the line is an entry with `accepted_at`, which every other step
 * of the line leaves alone. Here, on each pass of the queue ticker:
 *
 *   1. Offered to one colleague who did not take it in COLLEAGUE_OFFER_MS (or
 *      who refused it, at once): it is everyone's who can take it.
 *   2. Everyone's, and nobody took it in TEAM_OFFER_MS: the operator who was
 *      on it keeps it when they are still in the room; otherwise it ends. The
 *      minutes the visitor talked count, and their widget reads it as a missed
 *      call (`isUnansweredHandOver`, callWidget.ts), which offers a callback.
 *
 * A room that cannot be read, or another member who is in it, leaves the call
 * for a later pass. Every write goes from what was read, so a colleague who
 * answers in between keeps the call.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { CALL_CENTER_ENTRY_SOURCES } from '../../../shared/callCenter/entrySources.js';
import { cancelRing, ringOperators } from '../push/callRing.js';
import { LIVE_CALL_STATES, closeQueueEntryOfEndedCall, isTerminalCallState, syncAgentActiveCallCount } from '../calls/callStateGuards.js';
import { memberParticipantIdentity, parseParticipantIdentity } from '../calls/operatorIdentity.js';
import { resolveCallProvider } from '../calls/providerResolver.js';
import type { CallProviderId } from '../calls/providers/types.js';
import { releaseScreenShare } from '../calls/screenShare.js';
import { publishQueueEvent } from './realtime.js';

/** One colleague's time to take a call handed to them. */
export const COLLEAGUE_OFFER_MS = 45_000;
/** Everyone's time after that. */
export const TEAM_OFFER_MS = 60_000;
/** A pass is late by one interval of the ticker at most: that much is not added to everyone's time. */
const PASS_MS = 10_000;
const BATCH = 100;
const UNANSWERED = 'transfer_unanswered';
const LIVE = LIVE_CALL_STATES as unknown as string[];

interface HandedOverEntry {
  id: string;
  workspace_id: string;
  call_session_id: string | null;
  assigned_agent_id: string | null;
  channel: string | null;
  last_routing_at: string;
}
interface HandedOverCall {
  id: string;
  state: string | null;
  provider: string | null;
  provider_room_id: string | null;
  assigned_agent_id: string | null;
  transfer_from_agent_id: string | null;
  connected_at: string | null;
  metadata: Record<string, unknown> | null;
}
const ENTRY_COLS = 'id, workspace_id, call_session_id, assigned_agent_id, channel, last_routing_at';

/** A call that ended because no colleague took it after it was handed over: missed, for its visitor. */
export function isUnansweredHandOver(call: { state?: unknown; metadata?: unknown }): boolean {
  return call.state === 'ended'
    && (call.metadata as { call_center_reason?: unknown } | null | undefined)?.call_center_reason === UNANSWERED;
}

async function tell(config: ServerConfig, entry: HandedOverEntry, payload: Record<string, unknown>): Promise<void> {
  await getServiceClient(config).from('call_events').insert({
    call_session_id: entry.call_session_id, event_type: 'call_routed', actor_type: 'internal', actor_id: null, payload,
  });
  await publishQueueEvent(config, entry.workspace_id, 'call_routed', { call_id: entry.call_session_id });
}

/**
 * The colleague's offer is over: the call is everyone's from [since] on. False
 * when it changed hands meanwhile, or, with [offeredBefore], when their time
 * started again (they are answering it).
 */
async function offerToEveryone(
  config: ServerConfig, entry: HandedOverEntry,
  args: { since: number; reason: 'transfer_unanswered' | 'transfer_refused'; offeredBefore?: string },
): Promise<boolean> {
  const { reason } = args;
  const sb = getServiceClient(config);
  const colleague = entry.assigned_agent_id as string;
  const write = sb.from('call_queue_entries')
    .update({ state: 'queued', assigned_agent_id: null, offered_to_user_id: null, offered_at: null, last_routing_at: new Date(args.since).toISOString() })
    .eq('id', entry.id).eq('state', 'offered').eq('assigned_agent_id', colleague);
  const { data: freed, error } = await (args.offeredBefore ? write.lt('last_routing_at', args.offeredBefore) : write)
    .select('id').maybeSingle();
  if (error) throw error;
  if (!freed) return false;
  const { data: call, error: callError } = await sb.from('call_sessions')
    .update({ assigned_agent_id: null })
    .eq('id', entry.call_session_id).eq('workspace_id', entry.workspace_id)
    .eq('assigned_agent_id', colleague).in('state', LIVE)
    .select('transfer_from_agent_id').maybeSingle();
  if (callError || !call) {
    // Someone else has it by now, or it is over: the line says what it said.
    await sb.from('call_queue_entries')
      .update({ state: 'offered', assigned_agent_id: colleague, offered_to_user_id: colleague, last_routing_at: entry.last_routing_at })
      .eq('id', entry.id).eq('state', 'queued').is('assigned_agent_id', null);
    if (callError) throw callError;
    return false;
  }
  await syncAgentActiveCallCount(config, entry.workspace_id, colleague);
  await tell(config, entry, { agent_id: null, previous_agent_id: colleague, reason });
  const callSessionId = entry.call_session_id as string;
  await releaseScreenShare(config, callSessionId, 'handed_over');
  void cancelRing(config, {
    workspaceId: entry.workspace_id, callSessionId, onlyUserId: colleague, reason: reason === 'transfer_refused' ? 'declined' : 'timeout',
  });
  void ringOperators(config, {
    workspaceId: entry.workspace_id,
    callSessionId,
    agentId: null,
    exceptUserIds: [colleague, (call as { transfer_from_agent_id: string | null }).transfer_from_agent_id].filter((id): id is string => !!id),
    channel: entry.channel === 'video' ? 'video' : 'audio',
  });
  return true;
}

/**
 * The colleague a call in progress is offered to does not take it. Answers
 * since when it is everyone's (the row's `last_routing_at`: their own desk
 * leaves that offer out), or null when it is not theirs to refuse (any more).
 */
export async function refuseHandOver(
  config: ServerConfig, args: { workspaceId: string; callSessionId: string; userId: string },
): Promise<string | null> {
  const { data, error } = await getServiceClient(config).from('call_queue_entries')
    .select(ENTRY_COLS)
    .eq('workspace_id', args.workspaceId).eq('call_session_id', args.callSessionId)
    .in('entry_source', CALL_CENTER_ENTRY_SOURCES as string[])
    .eq('state', 'offered').eq('assigned_agent_id', args.userId)
    .not('accepted_at', 'is', null)
    .maybeSingle();
  if (error) throw error;
  const since = Date.now();
  return data && await offerToEveryone(config, data as HandedOverEntry, { since, reason: 'transfer_refused' })
    ? new Date(since).toISOString() : null;
}

/** Nobody took it: back to the operator who is still on it, or the end. False when it is left as it is. */
async function closeOffer(config: ServerConfig, entry: HandedOverEntry, now: number): Promise<boolean> {
  const sb = getServiceClient(config);
  const { data, error } = await sb.from('call_sessions')
    .select('id, state, provider, provider_room_id, assigned_agent_id, transfer_from_agent_id, connected_at, metadata')
    .eq('id', entry.call_session_id).eq('workspace_id', entry.workspace_id).maybeSingle();
  if (error) throw error;
  const call = data as HandedOverCall | null;
  // Over, or a colleague is answering it at this moment.
  if (!call || isTerminalCallState(call.state) || call.assigned_agent_id) return false;

  const provider = resolveCallProvider(call.provider as CallProviderId);
  const inRoom = call.provider_room_id ? await provider.listRoomIdentities?.(config, call.provider_room_id) : [];
  if (!inRoom) return false;
  const first = call.transfer_from_agent_id;
  const isFirst = (identity: string) => !!first && (parseParticipantIdentity(identity).uuid === first
    || (['operator', 'admin'] as const).some((type) => identity === memberParticipantIdentity(config, call.id, type, first)));
  const update = (patch: Record<string, unknown>) => sb.from('call_sessions').update(patch)
    .eq('id', call.id).eq('workspace_id', entry.workspace_id).is('assigned_agent_id', null).in('state', LIVE)
    .select('id').maybeSingle();

  if (first && inRoom.some(isFirst)) {
    const { data: kept, error: keptError } = await update({ assigned_agent_id: first, transfer_from_agent_id: null });
    if (keptError) throw keptError;
    if (!kept) return false;
    await sb.from('call_queue_entries')
      .update({ state: 'accepted', assigned_agent_id: first, offered_to_user_id: first })
      .eq('id', entry.id).in('state', ['queued', 'offered']);
    await syncAgentActiveCallCount(config, entry.workspace_id, first);
    await tell(config, entry, { agent_id: first, previous_agent_id: null, reason: UNANSWERED });
    await releaseScreenShare(config, call.id, 'handed_over');
    void cancelRing(config, { workspaceId: entry.workspace_id, callSessionId: call.id, exceptUserId: first, reason: 'timeout' });
    return true;
  }
  const isMember = (identity: string) => {
    const { type, uuid, ref } = parseParticipantIdentity(identity);
    return type !== 'visitor' && !!(uuid || ref);
  };
  if (inRoom.some(isMember)) return false;

  const duration = call.connected_at ? Math.max(0, Math.round((now - Date.parse(call.connected_at)) / 1000)) : 0;
  const { data: ended, error: endError } = await update({
    state: 'ended',
    ended_at: new Date(now).toISOString(),
    duration_seconds: duration,
    ended_by: 'system',
    end_reason: 'system_ended',
    metadata: { ...(call.metadata || {}), call_center_reason: UNANSWERED },
  });
  if (endError) throw endError;
  if (!ended) return false;
  await sb.from('call_events').insert({
    call_session_id: call.id, event_type: 'call_ended', actor_type: 'internal', actor_id: null,
    payload: { reason: UNANSWERED, duration_seconds: duration },
  });
  await closeQueueEntryOfEndedCall(config, entry.workspace_id, call.id);
  await publishQueueEvent(config, entry.workspace_id, 'call_ended', { call_id: call.id });
  void cancelRing(config, { workspaceId: entry.workspace_id, callSessionId: call.id, reason: 'timeout' });
  if (call.provider_room_id) {
    try { await provider.closeRoom(config, call.provider_room_id); } catch {/* an empty room closes itself */}
  }
  return true;
}

/** One pass of the queue ticker; the number of calls it moved on. */
export async function moveOnHandedOverCalls(config: ServerConfig, now: number = Date.now()): Promise<number> {
  const before = (toOne: boolean) => new Date(now - (toOne ? COLLEAGUE_OFFER_MS : TEAM_OFFER_MS)).toISOString();
  const waiting = async (toOne: boolean): Promise<HandedOverEntry[]> => {
    const query = getServiceClient(config).from('call_queue_entries')
      .select(ENTRY_COLS)
      .in('entry_source', CALL_CENTER_ENTRY_SOURCES as string[])
      .not('accepted_at', 'is', null)
      .not('call_session_id', 'is', null)
      .eq('state', toOne ? 'offered' : 'queued')
      .lt('last_routing_at', before(toOne))
      .order('last_routing_at', { ascending: true })
      .limit(BATCH);
    const { data, error } = await (toOne ? query.not('assigned_agent_id', 'is', null) : query.is('assigned_agent_id', null));
    if (error) throw error;
    return (data ?? []) as HandedOverEntry[];
  };
  let moved = 0;
  const each = async (entries: HandedOverEntry[], step: (entry: HandedOverEntry) => Promise<boolean>) => {
    for (const entry of entries) {
      try {
        if (await step(entry)) moved += 1;
      } catch (err) {
        console.warn('[call-routing] a call handed over left for a later pass:', err instanceof Error ? err.message : err);
      }
    }
  };
  // Everyone's first: a call whose colleague's time is up now still has everyone's.
  await each(await waiting(false), (entry) => closeOffer(config, entry, now));
  await each(await waiting(true), (entry) => offerToEveryone(config, entry, {
    since: Math.max(Date.parse(entry.last_routing_at) + COLLEAGUE_OFFER_MS, now - PASS_MS),
    reason: 'transfer_unanswered',
    offeredBefore: before(true),
  }));
  return moved;
}
