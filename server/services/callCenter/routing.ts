/**
 * Call Center routing + assignment + transfer service.
 * Standalone Call Center only — does not touch chat-call flow.
 *
 * Routing reads canonical workspace_departments + workspace_department_members.
 * Channel eligibility uses cc_voice_enabled / cc_video_enabled / cc_callback_enabled,
 * of a department that is itself switched on (enabled).
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { publishQueueEvent } from './realtime.js';
import { ringOperators } from '../push/callRing.js';
import {
  CALL_CENTER_ENTRY_SOURCES,
  WIDGET_ONLY_ENTRY_SOURCE,
} from '../../../shared/callCenter/entrySources.js';
import {
  assertDepartmentInWorkspace,
  assertAssignableAgent,
  DepartmentException,
} from './departments.js';
import { answeringOperators } from './operators.js';
import {
  LIVE_CALL_STATES,
  UNANSWERED_CALL_STATES,
  isTerminalCallState,
  isUnansweredCall,
  syncAgentActiveCallCount,
} from '../calls/callStateGuards.js';
import { loadCallControlPlane } from '../calls/controlPlane.js';
import { releaseScreenShare } from '../calls/screenShare.js';

export type RoutingMode = 'broadcast' | 'round_robin' | 'least_busy';
type Channel = 'audio' | 'video' | 'callback';

export class RoutingException extends Error {
  constructor(public readonly code: string, public readonly httpStatus = 400) {
    super(code);
    this.name = 'RoutingException';
  }
}

function asRouting(e: unknown): never {
  if (e instanceof RoutingException) throw e;
  if (e instanceof DepartmentException) {
    throw new RoutingException(e.code, e.httpStatus);
  }
  throw e;
}

/**
 * The department columns routing actually reads. Typed rather than `any` so a
 * renamed column fails the build instead of silently disabling a channel.
 */
interface DepartmentRow {
  id: string;
  name?: string | null;
  enabled?: boolean | null;
  sort_order?: number | null;
  cc_voice_enabled?: boolean | null;
  cc_video_enabled?: boolean | null;
  cc_callback_enabled?: boolean | null;
  cc_routing_mode?: RoutingMode | null;
  cc_fallback_department_id?: string | null;
  cc_routing_state?: RoutingState | null;
}

interface RoutingState {
  last_round_robin_user_id?: string | null;
  last_round_robin_at?: string | null;
}

interface DepartmentMemberRow {
  user_id: string;
  call_center_priority?: number | null;
  call_center_enabled?: boolean | null;
  call_center_max_concurrent_calls?: number | null;
}

interface CallSessionRow {
  id: string;
  workspace_id?: string | null;
  department_id?: string | null;
  call_type?: Channel | null;
  assigned_agent_id?: string | null;
  transfer_from_agent_id?: string | null;
  state?: string | null;
  connected_at?: string | null;
}

interface QueueEntryRow {
  id: string;
  routing_attempts?: number | null;
  metadata?: Record<string, unknown> | null;
}

/** A queue entry whose call rings for one operator. */
interface RoutedEntryRow {
  id: string;
  workspace_id: string;
  call_session_id: string | null;
  assigned_agent_id: string;
  channel: string | null;
}

/** A department switched off in Team & Departments keeps its cc_* flags but takes nothing. */
function channelEnabled(dept: DepartmentRow | null, channel: Channel): boolean {
  if (!dept || dept.enabled === false) return false;
  if (channel === 'audio') return !!dept.cc_voice_enabled;
  if (channel === 'video') return !!dept.cc_video_enabled;
  if (channel === 'callback') return !!dept.cc_callback_enabled;
  return false;
}

const DEPT_COLS =
  'id, name, enabled, sort_order, cc_voice_enabled, cc_video_enabled, cc_callback_enabled, cc_routing_mode, cc_fallback_department_id, cc_routing_state';

async function getDept(
  config: ServerConfig, workspaceId: string, departmentId: string,
): Promise<DepartmentRow | null> {
  const sb = getServiceClient(config);
  const { data } = await sb
    .from('workspace_departments')
    .select(DEPT_COLS)
    .eq('workspace_id', workspaceId)
    .eq('id', departmentId)
    .maybeSingle();
  return (data as DepartmentRow | null) ?? null;
}

/**
 * Whether a visitor's call or callback may go to this department: null when
 * the workspace has no such department, false when it is switched off or does
 * not take the channel.
 */
export async function departmentTakesChannel(
  config: ServerConfig, workspaceId: string, departmentId: string, channel: Channel,
): Promise<boolean | null> {
  const dept = await getDept(config, workspaceId, departmentId);
  return dept && channelEnabled(dept, channel);
}

/** A call whose caller is still there to be answered. */
const STILL_ON_THE_LINE = new Set(['queued', 'pending', 'ringing', 'connecting', 'active']);

async function getStandaloneCallCenterSession(
  config: ServerConfig, workspaceId: string, callId: string,
) {
  const sb = getServiceClient(config);
  const { data } = await sb
    .from('call_sessions')
    .select('*')
    .eq('id', callId)
    .eq('workspace_id', workspaceId)
    .in('entry_source', CALL_CENTER_ENTRY_SOURCES)
    .maybeSingle();
  return data;
}

interface AgentRow {
  user_id: string;
  priority: number;
  enabled: boolean;
  max_concurrent_calls: number | null;
}
interface PresenceRow {
  user_id: string;
  status: string;
  active_call_count: number;
  last_seen_at: string | null;
}

/**
 * Resolve eligible agents for a department: its enabled members (canonical
 * workspace_department_members) who can answer a call (operators.ts), or
 * every such member of the workspace when there is no department. Members
 * that cannot be read leave the call unassigned, in the queue.
 */
async function operatorsOrNone(config: ServerConfig, workspaceId: string, userIds?: string[]) {
  try {
    return await answeringOperators(config, workspaceId, userIds);
  } catch (e) {
    console.warn('[call-routing] members unreadable:', e instanceof Error ? e.message : (e as { message?: string } | null)?.message ?? e);
    return [];
  }
}

async function fetchEligibleAgents(
  config: ServerConfig,
  workspaceId: string,
  departmentId: string | null,
): Promise<{ agents: AgentRow[]; presence: Map<string, PresenceRow> }> {
  const sb = getServiceClient(config);
  let agents: AgentRow[] = [];
  if (departmentId) {
    const { data } = await sb
      .from('workspace_department_members')
      .select('user_id, call_center_priority, call_center_enabled, call_center_max_concurrent_calls')
      .eq('workspace_id', workspaceId)
      .eq('department_id', departmentId)
      .eq('call_center_enabled', true);
    const rows = (data || []) as DepartmentMemberRow[];
    const answering = new Set((await operatorsOrNone(config, workspaceId, rows.map((r) => r.user_id))).map((m) => m.user_id));
    agents = rows
      .filter((r) => answering.has(r.user_id))
      .map((r) => ({
        user_id: r.user_id,
        priority: r.call_center_priority ?? 100,
        enabled: r.call_center_enabled !== false,
        max_concurrent_calls: r.call_center_max_concurrent_calls,
      }));
  } else {
    // No department — fall back to any presence-active operator-roled member.
    agents = (await operatorsOrNone(config, workspaceId)).map((m) => ({
      user_id: m.user_id, priority: 100, enabled: true, max_concurrent_calls: null,
    }));
  }

  const ids = agents.map((a) => a.user_id);
  const presence = new Map<string, PresenceRow>();
  if (ids.length) {
    const { data: pres } = await sb
      .from('call_center_agent_presence')
      .select('user_id, status, active_call_count, last_seen_at')
      .eq('workspace_id', workspaceId)
      .in('user_id', ids);
    for (const p of (pres || []) as PresenceRow[]) presence.set(p.user_id, p);
  }
  return { agents, presence };
}

function isAvailable(p: PresenceRow | undefined, agent: AgentRow): boolean {
  if (!p) return false;
  if (p.status !== 'available') return false;
  if (agent.max_concurrent_calls != null && p.active_call_count >= agent.max_concurrent_calls) {
    return false;
  }
  return true;
}

/**
 * Whose turn it is: the first available operator after the last one picked,
 * in the rotation of every eligible operator (highest priority first), so
 * someone who went away since keeps their place and the turn goes on from
 * there. The start of the rotation when nobody was picked yet.
 */
function nextInRotation(agents: AgentRow[], canTake: (a: AgentRow) => boolean, lastUserId: string | null): string | null {
  const rotation = [...agents].sort((a, b) =>
    (a.priority !== b.priority ? b.priority - a.priority : a.user_id.localeCompare(b.user_id)));
  // An operator who left the workspace since: the turn goes to the next id.
  const at = rotation.findIndex((a) => a.user_id === lastUserId);
  const start = !lastUserId ? 0
    : at >= 0 ? at + 1
      : Math.max(0, rotation.findIndex((a) => a.user_id.localeCompare(lastUserId) > 0));
  for (let i = 0; i < rotation.length; i++) {
    const agent = rotation[(start + i) % rotation.length];
    if (canTake(agent)) return agent.user_id;
  }
  return null;
}

/**
 * The key of a queue entry's metadata that names the operator the workspace's
 * own rotation (a call without a department) picked for it. The newest entry
 * that has one is the rotation's memory, as `cc_routing_state` is a
 * department's; who answered in the end does not move the rotation.
 */
const ROUND_ROBIN_PICK = 'round_robin_pick';

async function lastWorkspacePick(config: ServerConfig, workspaceId: string): Promise<string | null> {
  const { data, error } = await getServiceClient(config)
    .from('call_queue_entries')
    .select('metadata')
    .eq('workspace_id', workspaceId)
    .eq('routing_mode', 'round_robin')
    .not(`metadata->>${ROUND_ROBIN_PICK}`, 'is', null)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) console.warn('[call-routing] last pick unreadable:', error.message);
  const pick = (data as { metadata?: Record<string, unknown> | null } | null)?.metadata?.[ROUND_ROBIN_PICK];
  return typeof pick === 'string' ? pick : null;
}

/**
 * The operator a call goes to by the mode, or null for everyone (broadcast,
 * or nobody available). [exceptUserIds] are never picked: the operator on the
 * call and the one handing it over.
 */
export async function pickAgentForDepartment(
  config: ServerConfig,
  args: { workspaceId: string; departmentId: string | null; mode: RoutingMode; exceptUserIds?: readonly string[] },
): Promise<string | null> {
  const { workspaceId, departmentId, mode } = args;
  const { agents, presence } = await fetchEligibleAgents(config, workspaceId, departmentId);
  const canTake = (a: AgentRow) => !args.exceptUserIds?.includes(a.user_id) && isAvailable(presence.get(a.user_id), a);
  const available = agents.filter(canTake);
  if (!available.length) return null;
  if (mode === 'broadcast') return null;

  if (mode === 'least_busy') {
    available.sort((a, b) => {
      const pa = presence.get(a.user_id)!;
      const pb = presence.get(b.user_id)!;
      if (pa.active_call_count !== pb.active_call_count) {
        return pa.active_call_count - pb.active_call_count;
      }
      if (a.priority !== b.priority) return b.priority - a.priority;
      const ta = pa.last_seen_at ? Date.parse(pa.last_seen_at) : 0;
      const tb = pb.last_seen_at ? Date.parse(pb.last_seen_at) : 0;
      return tb - ta;
    });
    return available[0].user_id;
  }

  if (mode === 'round_robin') {
    if (!departmentId) return nextInRotation(agents, canTake, await lastWorkspacePick(config, workspaceId));
    const sb = getServiceClient(config);
    const { data: dept } = await sb
      .from('workspace_departments')
      .select('cc_routing_state')
      .eq('workspace_id', workspaceId)
      .eq('id', departmentId)
      .maybeSingle();
    const state: RoutingState = { ...((dept?.cc_routing_state as RoutingState | null) || {}) };
    const next = nextInRotation(agents, canTake, state.last_round_robin_user_id || null);
    state.last_round_robin_user_id = next;
    state.last_round_robin_at = new Date().toISOString();
    await sb
      .from('workspace_departments')
      .update({ cc_routing_state: state })
      .eq('workspace_id', workspaceId)
      .eq('id', departmentId);
    return next;
  }
  return null;
}

/** How long a call handed over stays in the line: longer than any visitor waits for a colleague. */
const HANDED_OVER_LINE_MS = 60 * 60_000;

/**
 * A call's queue entry after it was given to [agentId] (null: to everyone).
 * With [handedOver], the call is in progress and changes hands: it is in the
 * line again for whoever it went to, so their desk shows it and they can
 * answer it. `accepted_at`, when it was first answered, is kept: it tells a
 * call handed over from a new one (the queue ticker neither offers it to
 * someone else nor counts it as missed), and no offer time runs on it.
 */
async function updateEntryOfCall(
  config: ServerConfig,
  args: { workspaceId: string; callSessionId: string; agentId: string | null; handedOver: boolean },
  patch: Record<string, unknown>,
): Promise<void> {
  const now = new Date();
  const write = (row: Record<string, unknown>) => getServiceClient(config)
    .from('call_queue_entries')
    .update({ ...patch, assigned_agent_id: args.agentId, last_routing_at: now.toISOString(), ...row })
    .eq('call_session_id', args.callSessionId)
    .eq('workspace_id', args.workspaceId);
  if (args.handedOver) {
    const { error } = await write({
      state: args.agentId ? 'offered' : 'queued',
      offered_to_user_id: args.agentId,
      offered_at: args.agentId ? now.toISOString() : null,
      last_offer_expires_at: null,
      expires_at: new Date(now.getTime() + HANDED_OVER_LINE_MS).toISOString(),
    });
    if (!error) return;
    // A visitor has one place in the line per channel: theirs is a newer
    // call's. The hand-over itself stands, and the phones ring for it.
    console.warn('[call-routing] a call handed over is not in the line:', error.message);
  }
  await write({});
}

/** A call an operator already answered, changing hands (null: to everyone, whoever had it). */
function changesHands(call: CallSessionRow, previousAgentId: string | null, agentId: string | null): boolean {
  return !isUnansweredCall(call) && !isTerminalCallState(call.state) && (agentId === null || previousAgentId !== agentId);
}

/**
 * Who is on a call in progress: the operator it is assigned to or, when it was
 * handed over and nobody has answered it since, the one who was on it before
 * (`transfer_from_agent_id`): they are in the room until a colleague comes.
 * Null for a call nobody has answered yet. Who moved the call, a lead or a
 * colleague passing it on, is in its `call_events`.
 */
export async function operatorOnCall(
  config: ServerConfig, workspaceId: string,
  call: Pick<CallSessionRow, 'id' | 'state' | 'connected_at' | 'assigned_agent_id' | 'transfer_from_agent_id'>,
): Promise<string | null> {
  if (isUnansweredCall(call)) return null;
  const assigned = call.assigned_agent_id || null;
  const before = call.transfer_from_agent_id || null;
  if (!assigned || !before) return assigned ?? before;
  const { data, error } = await getServiceClient(config)
    .from('call_queue_entries')
    .select('state, accepted_at, offered_to_user_id')
    .eq('call_session_id', call.id)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (error) throw error;
  // Answered once, but not by the one it is assigned to now: it is in the line
  // for them, or, when it could not be (updateEntryOfCall), its entry still
  // names whoever answered it last (an accept writes both).
  const entry = data as { state?: string | null; accepted_at?: string | null; offered_to_user_id?: string | null } | null;
  const answeredByThem = entry?.state === 'accepted' && (entry.offered_to_user_id ?? assigned) === assigned;
  return entry?.accepted_at && !answeredByThem ? before : assigned;
}

export async function assignCallToAgent(
  config: ServerConfig,
  args: {
    workspaceId: string;
    callSessionId: string;
    agentId: string | null;
    reason?: string;
    actorId: string;
  },
) {
  const sb = getServiceClient(config);
  const call = await getStandaloneCallCenterSession(config, args.workspaceId, args.callSessionId);
  if (!call) throw new RoutingException('call_not_found', 404);
  const previousAgentId = (call.assigned_agent_id as string | null) || null;
  if (args.agentId) {
    try {
      await assertAssignableAgent(config, {
        workspaceId: args.workspaceId,
        agentId: args.agentId,
      });
    } catch (e) { asRouting(e); }
  }
  const onCall = changesHands(call, previousAgentId, args.agentId)
    ? await operatorOnCall(config, args.workspaceId, call)
    : null;
  const { error } = await sb
    .from('call_sessions')
    .update({ assigned_agent_id: args.agentId, ...(onCall ? { transfer_from_agent_id: onCall } : {}) })
    .eq('id', args.callSessionId)
    .eq('workspace_id', args.workspaceId);
  if (error) throw error;
  await updateEntryOfCall(config, {
    workspaceId: args.workspaceId,
    callSessionId: args.callSessionId,
    agentId: args.agentId,
    handedOver: !!args.agentId && changesHands(call, previousAgentId, args.agentId),
  }, {});
  // A held call that changed hands moves in both operators' counts, and shows
  // nobody's screen any more.
  if (previousAgentId !== args.agentId) {
    await releaseScreenShare(config, args.callSessionId, 'handed_over');
    await syncAgentActiveCallCount(config, args.workspaceId, previousAgentId);
    await syncAgentActiveCallCount(config, args.workspaceId, args.agentId);
  }
  await sb.from('call_events').insert({
    call_session_id: args.callSessionId,
    event_type: 'call_assigned',
    actor_type: 'operator',
    actor_id: args.actorId,
    payload: { agent_id: args.agentId, reason: args.reason || null },
  });
  await publishQueueEvent(config, args.workspaceId, 'call_assigned', { call_id: args.callSessionId });
  // The agent it was handed to hears about it the way a routed call tells
  // them — their phone rings — unless they handed it to themselves, or the
  // caller is no longer on the line.
  if (args.agentId && args.agentId !== args.actorId && STILL_ON_THE_LINE.has(String(call.state ?? ''))) {
    void ringOperators(config, {
      workspaceId: args.workspaceId,
      callSessionId: args.callSessionId,
      agentId: args.agentId,
      channel: call.call_type === 'video' ? 'video' : 'audio',
    });
  }
  return { call_id: args.callSessionId, assigned_agent_id: args.agentId };
}

/**
 * A call of an operator who lost their place (calls/memberCalls.ts), who is out
 * of its room by now: whoever may answer it hears about it.
 *   - Theirs: it is the whole team's, as a call in progress handed to
 *     everyone, or a new one in the line when nobody had answered it.
 *   - Handed over by them and not answered yet: it stays with whoever it went
 *     to, and rings again, because nobody is with the visitor now.
 *   - Anyone else's: nothing changes.
 * A colleague still on it (`operatorOnCall`) stays the one on it and is not
 * rung. It is written only while it is held as it was read, so whoever took it
 * in between keeps it.
 */
export async function releaseCallOfOperator(
  config: ServerConfig,
  args: { workspaceId: string; callSessionId: string; userId: string },
): Promise<void> {
  const { workspaceId, callSessionId, userId } = args;
  const sb = getServiceClient(config);
  const call = await getStandaloneCallCenterSession(config, workspaceId, callSessionId) as CallSessionRow | null;
  if (!call || isTerminalCallState(call.state)) return;
  const onCall = await operatorOnCall(config, workspaceId, call);
  const theirs = call.assigned_agent_id === userId;
  if (!theirs && onCall !== userId) return;
  const agentId = theirs ? null : call.assigned_agent_id || null;
  const stillOn = onCall === userId ? null : onCall;

  const write = sb
    .from('call_sessions')
    .update({ assigned_agent_id: agentId, ...(isUnansweredCall(call) ? {} : { transfer_from_agent_id: stillOn }) })
    .eq('id', callSessionId)
    .eq('workspace_id', workspaceId)
    .in('state', LIVE_CALL_STATES as unknown as string[]);
  const held = call.assigned_agent_id
    ? write.eq('assigned_agent_id', call.assigned_agent_id)
    : write.is('assigned_agent_id', null);
  const { data: released, error } = await (theirs ? held : held.eq('transfer_from_agent_id', userId))
    .select('id').maybeSingle();
  if (error) throw error;
  if (!released) return;
  await releaseScreenShare(config, callSessionId, 'handed_over');
  if (theirs) {
    await updateEntryOfCall(config, {
      workspaceId, callSessionId, agentId: null, handedOver: changesHands(call, userId, null),
    }, {});
    await syncAgentActiveCallCount(config, workspaceId, userId);
  }
  await sb.from('call_events').insert({
    call_session_id: callSessionId,
    event_type: 'call_routed',
    actor_type: 'internal',
    actor_id: null,
    payload: { agent_id: agentId, previous_agent_id: userId, reason: 'operator_gone' },
  });
  await publishQueueEvent(config, workspaceId, 'call_routed', { call_id: callSessionId });
  void ringOperators(config, {
    workspaceId,
    callSessionId,
    agentId,
    exceptUserIds: [userId, stillOn].filter((id): id is string => !!id),
    channel: call.call_type === 'video' ? 'video' : 'audio',
  });
}

/**
 * Apply routing for a queued call. Picks an agent (or leaves unassigned for
 * broadcast) and updates queue + session rows. Channel-aware: validates the
 * department has the required cc_* channel enabled and falls back per
 * cc_fallback_department_id when needed.
 */
export async function routeIncomingCall(
  config: ServerConfig,
  args: {
    workspaceId: string;
    callSessionId: string;
    departmentId?: string | null;
    callType?: 'audio' | 'video' | null;
    actorId?: string;
    /** False: route the call (queue, console) without ringing the phones. */
    ring?: boolean;
  },
) {
  const sb = getServiceClient(config);
  const call = await getStandaloneCallCenterSession(config, args.workspaceId, args.callSessionId);
  if (!call) throw new RoutingException('call_not_found', 404);
  const channel: Channel = (args.callType as Channel) || call.call_type || 'audio';
  let departmentId: string | null = args.departmentId ?? null;
  let mode: RoutingMode = 'broadcast';
  let routingReason: string | null = null;
  const originalDepartmentId: string | null = departmentId;

  if (departmentId) {
    try { await assertDepartmentInWorkspace(config, args.workspaceId, departmentId); }
    catch (e) { asRouting(e); }
    const dept = await getDept(config, args.workspaceId, departmentId);
    if (dept && !channelEnabled(dept, channel)) {
      const fbId = dept.cc_fallback_department_id ?? null;
      if (fbId) {
        const fb = await getDept(config, args.workspaceId, fbId);
        if (fb && channelEnabled(fb, channel)) {
          departmentId = fb.id;
          mode = fb.cc_routing_mode || 'broadcast';
          routingReason = 'department_channel_disabled_fallback';
        } else {
          mode = dept.cc_routing_mode || 'broadcast';
          routingReason = 'department_channel_disabled_no_fallback';
          departmentId = null; // leave unassigned: required channel unavailable
        }
      } else {
        mode = dept.cc_routing_mode || 'broadcast';
        routingReason = 'department_channel_disabled_no_fallback';
        departmentId = null;
      }
    } else if (dept) {
      mode = dept.cc_routing_mode || 'broadcast';
    }
  } else {
    const { data: ws } = await sb
      .from('call_center_settings')
      .select('routing_mode')
      .eq('workspace_id', args.workspaceId)
      .maybeSingle();
    mode = (ws?.routing_mode as RoutingMode | null) || 'broadcast';
  }

  const agentId = routingReason && routingReason.endsWith('no_fallback')
    ? null
    : await pickAgentForDepartment(config, {
        workspaceId: args.workspaceId, departmentId, mode,
      });

  await sb
    .from('call_sessions')
    .update({ department_id: departmentId, assigned_agent_id: agentId })
    .eq('id', args.callSessionId)
    .eq('workspace_id', args.workspaceId);

  const { data: queueRow } = await sb
    .from('call_queue_entries')
    .select('id, routing_attempts, metadata')
    .eq('call_session_id', args.callSessionId)
    .eq('workspace_id', args.workspaceId)
    .maybeSingle();
  if (queueRow) {
    const nextAttempts = ((queueRow as QueueEntryRow).routing_attempts || 0) + 1;
    await sb
      .from('call_queue_entries')
      .update({
        department_id: departmentId,
        assigned_agent_id: agentId,
        routing_mode: mode,
        routing_attempts: nextAttempts,
        last_routing_at: new Date().toISOString(),
        // The workspace's rotation goes on from here (lastWorkspacePick).
        ...(mode === 'round_robin' && !departmentId && agentId
          ? { metadata: { ...((queueRow as QueueEntryRow).metadata || {}), [ROUND_ROBIN_PICK]: agentId } }
          : {}),
      })
      .eq('id', (queueRow as QueueEntryRow).id);
  }

  await sb.from('call_events').insert({
    call_session_id: args.callSessionId,
    event_type: 'call_routed',
    actor_type: 'internal',
    actor_id: args.actorId || null,
    payload: {
      department_id: departmentId,
      original_department_id: originalDepartmentId,
      fallback_department_id: routingReason === 'department_channel_disabled_fallback' ? departmentId : null,
      mode,
      channel,
      agent_id: agentId,
      reason: routingReason,
    },
  });
  await publishQueueEvent(config, args.workspaceId, 'call_routed', { call_id: args.callSessionId });

  // Ring the phones the same way the console was just told to light up: one
  // agent when the router picked one, every available agent on broadcast.
  // Fire-and-forget and silent on failure — a phone that cannot be reached
  // must never hold up, or fail, the caller's place in the queue.
  //
  // A callback request is deliberately not a ring: nobody is waiting on the
  // line, and a phone that rings for one would be lying about what answering
  // it does.
  if ((channel === 'audio' || channel === 'video') && args.ring !== false) {
    void ringOperators(config, {
      workspaceId: args.workspaceId,
      callSessionId: args.callSessionId,
      agentId,
      channel,
    });
  }

  return {
    department_id: departmentId,
    routing_mode: mode,
    assigned_agent_id: agentId,
    reason: routingReason,
  };
}

/** Unanswered picks passed on per ticker pass. */
const PASS_ON_BATCH = 100;

/**
 * A call routed to one operator (the router's pick, or a colleague's) who did
 * not answer within the queue's offer time (the control plane's
 * `queue_offer_timeout_seconds`) is everyone's from then on: it belongs to
 * nobody again and every other available operator's phone rings, as in
 * broadcast. The queue ticker runs this on each pass. The entry, then the
 * call, are each written only from what was read, so an answer in between
 * wins. Returns how many were passed on.
 */
export async function passOnUnansweredPicks(config: ServerConfig, now: number = Date.now()): Promise<number> {
  const sb = getServiceClient(config);
  const cp = await loadCallControlPlane(config);
  const pickedBefore = new Date(now - Math.max(5, cp.queue_offer_timeout_seconds || 25) * 1000).toISOString();
  const { data, error } = await sb
    .from('call_queue_entries')
    .select('id, workspace_id, call_session_id, assigned_agent_id, channel')
    .in('entry_source', CALL_CENTER_ENTRY_SOURCES as string[])
    .in('state', ['queued', 'offered'])
    .is('accepted_at', null)
    .not('assigned_agent_id', 'is', null)
    .lt('last_routing_at', pickedBefore)
    .limit(PASS_ON_BATCH);
  if (error || !data) return 0;
  let passedOn = 0;
  for (const entry of data as RoutedEntryRow[]) {
    if (!entry.call_session_id) continue;
    const { data: freed } = await sb
      .from('call_queue_entries')
      .update({ assigned_agent_id: null, last_routing_at: new Date(now).toISOString() })
      .eq('id', entry.id)
      .eq('assigned_agent_id', entry.assigned_agent_id)
      .in('state', ['queued', 'offered'])
      .is('accepted_at', null)
      .lt('last_routing_at', pickedBefore)
      .select('id')
      .maybeSingle();
    if (!freed) continue;
    const { data: call } = await sb
      .from('call_sessions')
      .update({ assigned_agent_id: null })
      .eq('id', entry.call_session_id)
      .eq('workspace_id', entry.workspace_id)
      .eq('assigned_agent_id', entry.assigned_agent_id)
      .in('state', UNANSWERED_CALL_STATES as unknown as string[])
      .select('id')
      .maybeSingle();
    if (!call) {
      // Someone is answering it: should that not go through, it rings for the
      // one it was routed to again, and the next pass sees it.
      await sb
        .from('call_queue_entries')
        .update({ assigned_agent_id: entry.assigned_agent_id })
        .eq('id', entry.id)
        .is('assigned_agent_id', null)
        .in('state', ['queued', 'offered'])
        .is('accepted_at', null);
      continue;
    }
    passedOn += 1;
    await releaseScreenShare(config, entry.call_session_id, 'handed_over');
    await sb.from('call_events').insert({
      call_session_id: entry.call_session_id,
      event_type: 'call_routed',
      actor_type: 'internal',
      actor_id: null,
      payload: { agent_id: null, previous_agent_id: entry.assigned_agent_id, reason: 'pick_unanswered' },
    });
    await publishQueueEvent(config, entry.workspace_id, 'call_routed', { call_id: entry.call_session_id });
    // Their own phone was rung when the call was routed to them.
    void ringOperators(config, {
      workspaceId: entry.workspace_id,
      callSessionId: entry.call_session_id,
      agentId: null,
      exceptUserIds: [entry.assigned_agent_id],
      channel: entry.channel === 'video' ? 'video' : 'audio',
    });
  }
  return passedOn;
}

export async function transferCall(
  config: ServerConfig,
  args: {
    workspaceId: string;
    callSessionId: string;
    fromAgentId: string;
    toAgentId?: string | null;
    toDepartmentId?: string | null;
    reason?: string | null;
    actorId: string;
  },
) {
  const sb = getServiceClient(config);
  if (!args.toAgentId && !args.toDepartmentId) {
    throw new RoutingException('transfer_target_required', 400);
  }
  const call = await getStandaloneCallCenterSession(config, args.workspaceId, args.callSessionId);
  if (!call) throw new RoutingException('call_not_found', 404);
  const previousAgentId = (call.assigned_agent_id as string | null) || null;
  if (!['active', 'ringing', 'connecting', 'pending'].includes(String(call.state ?? ''))) {
    throw new RoutingException('call_not_active', 409);
  }
  const channel: Channel = call.call_type || 'audio';
  /** Who is on the call now: they stay on it until a colleague answers. */
  const onCall = await operatorOnCall(config, args.workspaceId, call);
  /** Neither they nor whoever had it, or passes it on, get it back. */
  const notTo = [...new Set([onCall, previousAgentId ?? args.actorId])].filter((id): id is string => !!id);
  if (args.toDepartmentId) {
    try { await assertDepartmentInWorkspace(config, args.workspaceId, args.toDepartmentId); }
    catch (e) { asRouting(e); }
  }
  if (args.toAgentId) {
    try {
      await assertAssignableAgent(config, {
        workspaceId: args.workspaceId,
        agentId: args.toAgentId,
        departmentId: args.toDepartmentId || null,
      });
    } catch (e) { asRouting(e); }
  }

  await sb.from('call_events').insert({
    call_session_id: args.callSessionId,
    event_type: 'call_transfer_requested',
    actor_type: 'operator',
    actor_id: args.actorId,
    payload: {
      from_agent_id: args.fromAgentId,
      to_agent_id: args.toAgentId || null,
      to_department_id: args.toDepartmentId || null,
      reason: args.reason || null,
    },
  });

  try {
    let assignedAgentId: string | null = args.toAgentId || null;
    let departmentId: string | null =
      args.toDepartmentId || call.department_id || null;

    if (args.toDepartmentId) {
      const dept = await getDept(config, args.workspaceId, args.toDepartmentId);
      if (!dept) throw new RoutingException('department_not_found', 404);
      let mode: RoutingMode = dept.cc_routing_mode || 'broadcast';
      let targetDept = args.toDepartmentId;
      if (!channelEnabled(dept, channel) && dept.cc_fallback_department_id) {
        const fb = await getDept(config, args.workspaceId, dept.cc_fallback_department_id);
        if (fb && channelEnabled(fb, channel)) {
          targetDept = fb.id;
          mode = fb.cc_routing_mode || 'broadcast';
        }
      }
      departmentId = targetDept;
      if (!args.toAgentId) {
        assignedAgentId = await pickAgentForDepartment(config, {
          workspaceId: args.workspaceId, departmentId: targetDept, mode,
          exceptUserIds: notTo,
        });
      }
    }

    const { error: moveErr } = await sb
      .from('call_sessions')
      .update({
        assigned_agent_id: assignedAgentId,
        department_id: departmentId,
        transfer_from_agent_id: onCall ?? args.fromAgentId,
        transfer_to_agent_id: args.toAgentId || null,
        transfer_to_department_id: args.toDepartmentId || null,
        transfer_reason: args.reason || null,
      })
      .eq('id', args.callSessionId)
      .eq('workspace_id', args.workspaceId);
    if (moveErr) throw moveErr;
    // A screen shown in it, whoever's, is shown no more: it starts anew with
    // whoever is on the call then.
    await releaseScreenShare(config, args.callSessionId, 'handed_over');

    await updateEntryOfCall(config, {
      workspaceId: args.workspaceId,
      callSessionId: args.callSessionId,
      agentId: assignedAgentId,
      handedOver: changesHands(call, previousAgentId, assignedAgentId),
    }, { department_id: departmentId });

    if (previousAgentId !== assignedAgentId) {
      await syncAgentActiveCallCount(config, args.workspaceId, previousAgentId);
      await syncAgentActiveCallCount(config, args.workspaceId, assignedAgentId);
    }
    await sb.from('call_events').insert({
      call_session_id: args.callSessionId,
      event_type: 'call_transferred',
      actor_type: 'operator',
      actor_id: args.actorId,
      payload: {
        from_agent_id: args.fromAgentId,
        to_agent_id: assignedAgentId,
        to_department_id: departmentId,
      },
    });
    await publishQueueEvent(config, args.workspaceId, 'call_transferred', { call_id: args.callSessionId });
    // Rings whoever it was transferred to: an agent by name, the one the
    // department's routing just picked, or every available agent when it
    // picked nobody (broadcast, or nobody of the department is free), but the
    // one on it and the one handing it over. Answering joins the same room.
    if (assignedAgentId !== args.actorId && (channel === 'audio' || channel === 'video')) {
      void ringOperators(config, {
        workspaceId: args.workspaceId,
        callSessionId: args.callSessionId,
        agentId: assignedAgentId,
        exceptUserIds: notTo,
        channel,
      });
    }

    return {
      ok: true,
      assigned_agent_id: assignedAgentId,
      department_id: departmentId,
      // Honest disclosure: media handoff is manual.
      handoff: 'manual',
      message:
        'Transfer reassigns the call and lets the new operator join the same room. Automatic media handoff/disconnect will be added later.',
    };
  } catch (e) {
    await sb.from('call_events').insert({
      call_session_id: args.callSessionId,
      event_type: 'call_transfer_failed',
      actor_type: 'operator',
      actor_id: args.actorId,
      payload: { error: e instanceof Error ? e.message : String(e) },
    });
    if (e instanceof RoutingException) throw e;
    throw new RoutingException('transfer_failed', 500);
  }
}
