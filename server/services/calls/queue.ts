/**
 * Phase 8C — Call queue service.
 *
 * State machine:
 *   queued → offered → accepted     (operator picked up)
 *   queued → cancelled              (visitor or admin cancelled)
 *   queued → expired                (passed expires_at without offer)
 *   offered → accepted | cancelled | expired
 *
 * Realtime: every transition tells the operators' panels that the line
 * changed (callCenter/realtime.ts), and the call center's desk reads it
 * again. The visitor's side polls its own entry.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { loadEffectiveCallChannels, loadCallControlPlane } from './controlPlane.js';
import { recordConversationEvent } from '../conversationEvents.js';
import { cancelRing } from '../push/callRing.js';
import { CALL_CENTER_ENTRY_SOURCES } from '../../../shared/callCenter/entrySources.js';
import { publishQueueEvent } from '../callCenter/realtime.js';

export type QueueChannel = 'audio' | 'video';
export type QueueState =
  | 'queued'
  | 'offered'
  | 'accepted'
  | 'cancelled'
  | 'expired'
  | 'missed'
  | 'callback_requested';

export interface QueueEntry {
  id: string;
  workspace_id: string;
  channel: QueueChannel;
  state: QueueState;
  visitor_session_id: string | null;
  contact_id: string | null;
  conversation_id: string | null;
  call_session_id: string | null;
  requested_by: string;
  priority: number;
  position_hint: number | null;
  offered_to_user_id: string | null;
  offered_at: string | null;
  accepted_at: string | null;
  ended_at: string | null;
  ended_reason: string | null;
  expires_at: string;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  // Phase 8D additions
  missed_offer_count: number;
  last_offer_expires_at: string | null;
  offer_timeout_seconds: number;
  sla_breached: boolean;
  callback_request_id: string | null;
}

export interface EnqueueInput {
  workspaceId: string;
  channel: QueueChannel;
  visitorSessionId?: string | null;
  contactId?: string | null;
  conversationId?: string | null;
  requestedBy?: 'visitor' | 'operator';
  priority?: number;
  metadata?: Record<string, unknown>;
}

/** Best-effort timeline write so call lifecycle shows up in conversation history. */
async function writeTimelineEvent(
  config: ServerConfig,
  entry: Pick<QueueEntry, 'workspace_id' | 'conversation_id' | 'channel'>,
  eventType: string,
  payload: Record<string, unknown> = {},
): Promise<void> {
  if (!entry.conversation_id) return;
  try {
    await recordConversationEvent(config, {
      workspaceId: entry.workspace_id,
      conversationId: entry.conversation_id,
      eventType,
      actorType: 'system',
      payload: { channel: entry.channel, ...payload },
    });
  } catch {/* never throw from queue path */}
}

/** Enqueue a visitor call request. Honors the channel gate. */
export async function enqueueCall(
  config: ServerConfig,
  input: EnqueueInput,
): Promise<QueueEntry> {
  const channels = await loadEffectiveCallChannels(config, input.workspaceId);
  if (!channels.queue_enabled) {
    throw new Error('queue_disabled');
  }
  if (input.channel === 'audio' && !channels.visitor_initiated_audio) {
    throw new Error('voice_disabled');
  }
  if (input.channel === 'video' && !channels.visitor_initiated_video) {
    throw new Error('video_disabled');
  }

  const sb = getServiceClient(config);
  // Reuse an active entry for the same visitor+channel if present.
  const activeEntry = async (): Promise<QueueEntry | null> => {
    if (!input.visitorSessionId) return null;
    const { data: existing } = await sb
      .from('call_queue_entries')
      .select('*')
      .eq('workspace_id', input.workspaceId)
      .eq('visitor_session_id', input.visitorSessionId)
      .eq('channel', input.channel)
      .in('state', ['queued', 'offered'])
      .maybeSingle();
    return (existing as QueueEntry | null) ?? null;
  };
  const existing = await activeEntry();
  if (existing) return existing;

  const { data, error } = await sb
    .from('call_queue_entries')
    .insert({
      workspace_id: input.workspaceId,
      channel: input.channel,
      state: 'queued',
      visitor_session_id: input.visitorSessionId ?? null,
      contact_id: input.contactId ?? null,
      conversation_id: input.conversationId ?? null,
      requested_by: input.requestedBy ?? 'visitor',
      priority: input.priority ?? 0,
      metadata: input.metadata ?? {},
    })
    .select('*')
    .single();
  if (error?.code === '23505') {
    // Asked twice at once: the other request made the entry in between.
    const made = await activeEntry();
    if (made) return made;
  }
  if (error || !data) throw new Error(error?.message || 'enqueue_failed');

  await publishQueueEvent(config, input.workspaceId, 'queue_changed', { entry_id: data.id });
  await writeTimelineEvent(config, data as QueueEntry, 'call_queued', { entry_id: data.id });
  return data as QueueEntry;
}

/** Mark an entry as offered to a specific operator. */
export async function offerEntry(
  config: ServerConfig,
  entryId: string,
  operatorUserId: string,
): Promise<QueueEntry> {
  const sb = getServiceClient(config);
  const cp = await loadCallControlPlane(config);
  const timeoutSec = Math.max(5, cp.queue_offer_timeout_seconds || 25);
  const expiresIso = new Date(Date.now() + timeoutSec * 1000).toISOString();
  const { data, error } = await sb
    .from('call_queue_entries')
    .update({
      state: 'offered',
      offered_to_user_id: operatorUserId,
      offered_at: new Date().toISOString(),
      last_offer_expires_at: expiresIso,
      offer_timeout_seconds: timeoutSec,
    })
    .eq('id', entryId)
    .eq('state', 'queued')
    .select('*')
    .single();
  if (error || !data) throw new Error(error?.message || 'offer_failed');
  await publishQueueEvent(config, data.workspace_id, 'queue_changed', { entry_id: entryId });
  await writeTimelineEvent(config, data as QueueEntry, 'call_offered', {
    entry_id: entryId,
    operator_id: operatorUserId,
  });
  return data as QueueEntry;
}

/** Mark accepted (operator picked up). Optionally link the call session. */
export async function acceptEntry(
  config: ServerConfig,
  workspaceId: string,
  entryId: string,
  callSessionId: string | null,
): Promise<QueueEntry> {
  const sb = getServiceClient(config);
  // The linked call must be this workspace's too (audit 2026-11-04, calls-7).
  if (callSessionId) {
    const { data: call } = await sb
      .from('call_sessions')
      .select('id')
      .eq('id', callSessionId)
      .eq('workspace_id', workspaceId)
      .maybeSingle();
    if (!call) throw new Error('call_session_not_found');
  }
  const { data, error } = await sb
    .from('call_queue_entries')
    .update({
      state: 'accepted',
      accepted_at: new Date().toISOString(),
      call_session_id: callSessionId,
    })
    .eq('id', entryId)
    .eq('workspace_id', workspaceId)
    .in('state', ['queued', 'offered'])
    .select('*')
    .single();
  if (error || !data) throw new Error(error?.message || 'accept_failed');
  await publishQueueEvent(config, data.workspace_id, 'queue_changed', { entry_id: entryId });
  await writeTimelineEvent(config, data as QueueEntry, 'call_accepted', {
    entry_id: entryId,
    call_session_id: callSessionId,
  });
  return data as QueueEntry;
}

/** Cancel an entry (visitor hangup or admin/operator dismissal). */
export async function cancelEntry(
  config: ServerConfig,
  entryId: string,
  reason: string,
  /**
   * The workspace the entry must belong to (audit 2026-11-04, calls-7).
   * Every caller should pass it; the visitor's cancel route (widget.ts)
   * looks the entry up in its workspace first.
   */
  scope: { workspaceId?: string } = {},
): Promise<QueueEntry | null> {
  const sb = getServiceClient(config);
  let q = sb
    .from('call_queue_entries')
    .update({
      state: 'cancelled',
      ended_at: new Date().toISOString(),
      ended_reason: reason,
    })
    .eq('id', entryId)
    .in('state', ['queued', 'offered']);
  if (scope.workspaceId) q = q.eq('workspace_id', scope.workspaceId);
  const { data, error } = await q
    .select('*')
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  await publishQueueEvent(config, data.workspace_id, 'queue_changed', { entry_id: entryId });
  await writeTimelineEvent(config, data as QueueEntry, 'call_cancelled', {
    entry_id: entryId,
    reason,
  });
  return data as QueueEntry;
}

/** Expire any entries past their deadline (called from a ticker). */
export async function expireStaleEntries(
  config: ServerConfig,
): Promise<number> {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('call_queue_entries')
    .update({
      state: 'expired',
      ended_at: new Date().toISOString(),
      ended_reason: 'timeout',
    })
    .lt('expires_at', new Date().toISOString())
    .in('state', ['queued', 'offered'])
    .select('id, workspace_id, conversation_id, channel, call_session_id');
  if (error || !data) return 0;
  for (const row of data) {
    // The call waiting behind the entry is missed with it (calls-2).
    await missCallOfEntry(config, row as Pick<QueueEntry, 'workspace_id' | 'call_session_id'>, 'queue_timeout');
    await publishQueueEvent(config, row.workspace_id, 'queue_changed', { entry_id: row.id });
    await writeTimelineEvent(
      config,
      row as Pick<QueueEntry, 'workspace_id' | 'conversation_id' | 'channel'>,
      'call_expired',
      { entry_id: row.id },
    );
  }
  return data.length;
}

/**
 * A queue entry went out of the line without an answer (expired, missed):
 * the call waiting behind it is `missed` too, in the same step (audit
 * 2026-11-04, calls-2). Before, the call stayed `pending` for ever: it
 * counted in the plan's max_concurrent_calls (which counts pending calls)
 * until every new call was refused, the widget resumed the visitor into it,
 * and the Overview's "missed today" read 0. Only a call nobody answered
 * moves (`pending`, `ringing`); its phones stop ringing. Best-effort.
 */
async function missCallOfEntry(
  config: ServerConfig,
  entry: Pick<QueueEntry, 'workspace_id' | 'call_session_id'>,
  reason: string,
): Promise<void> {
  if (!entry.call_session_id) return;
  try {
    const moved = await missUnansweredCalls(config, {
      workspaceId: entry.workspace_id,
      callIds: [entry.call_session_id],
      reason,
    });
    if (moved.length) {
      void cancelRing(config, { workspaceId: entry.workspace_id, callSessionId: entry.call_session_id, reason: 'cancelled' });
    }
  } catch {/* never throw from the queue path */}
}

/**
 * Moves calls nobody answered (`pending` or `ringing`) to `missed`, from
 * those states only, and tells the call widget and the console. Returns the
 * ids it moved. Used by the queue (above) and by the stale-call sweep.
 */
export async function missUnansweredCalls(
  config: ServerConfig,
  args: {
    workspaceId?: string;
    callIds?: string[];
    createdBefore?: string;
    entrySources?: readonly string[];
    /** Only while the call is still this operator's to answer (null: everyone's). */
    ringsFor?: string | null;
    reason: string;
  },
): Promise<Array<{ id: string; workspace_id: string }>> {
  const sb = getServiceClient(config);
  const nowIso = new Date().toISOString();
  let q = sb
    .from('call_sessions')
    .update({
      state: 'missed',
      ended_at: nowIso,
      ended_by: 'system',
      end_reason: 'system_ended',
    })
    .in('state', ['pending', 'ringing'])
    .is('connected_at', null)
    .neq('entry_source', 'team_call');
  if (args.entrySources) q = q.in('entry_source', args.entrySources as string[]);
  if (args.workspaceId) q = q.eq('workspace_id', args.workspaceId);
  if (args.callIds) q = q.in('id', args.callIds);
  if (args.createdBefore) q = q.lt('created_at', args.createdBefore);
  if (args.ringsFor !== undefined) q = args.ringsFor === null ? q.is('assigned_agent_id', null) : q.eq('assigned_agent_id', args.ringsFor);
  const { data, error } = await q.select('id, workspace_id');
  if (error || !data) return [];
  const rows = data as Array<{ id: string; workspace_id: string }>;
  for (const row of rows) {
    try {
      await sb.from('call_events').insert({
        call_session_id: row.id,
        event_type: 'call_missed',
        actor_type: 'internal',
        actor_id: null,
        payload: { reason: args.reason },
      });
    } catch {/* best-effort */}
    await publishQueueEvent(config, row.workspace_id, 'call_missed', { call_id: row.id });
  }
  return rows;
}

/** A call still `pending` after this long was abandoned (its queue entry lives 15 minutes). */
export const STALE_PENDING_CALL_MS = 60 * 60_000;

/**
 * The sweep for call-centre calls left `pending` with no queue entry to miss
 * them: one from before calls-2's fix, or one whose entry was never written.
 * A call-centre call (the widget's) is `pending` only while it waits in the
 * line (an accept makes it `active`), so one nobody answered within
 * STALE_PENDING_CALL_MS was abandoned and is missed. Chat calls are left
 * alone (without the webhook a chat call in progress can read `pending`),
 * and colleague calls have their own ticker.
 */
export async function sweepStalePendingCalls(config: ServerConfig, now: number = Date.now()): Promise<number> {
  const createdBefore = new Date(now - STALE_PENDING_CALL_MS).toISOString();
  // The ids first (a bounded read), then the compare-and-set by id: an
  // UPDATE takes no LIMIT.
  const { data, error } = await getServiceClient(config)
    .from('call_sessions')
    .select('id')
    .in('state', ['pending', 'ringing'])
    .is('connected_at', null)
    .in('entry_source', CALL_CENTER_ENTRY_SOURCES as string[])
    .lt('created_at', createdBefore)
    .limit(200);
  if (error || !data || data.length === 0) return 0;
  const rows = await missUnansweredCalls(config, {
    callIds: (data as Array<{ id: string }>).map((r) => r.id),
    entrySources: CALL_CENTER_ENTRY_SOURCES,
    createdBefore,
    reason: 'stale_pending',
  });
  return rows.length;
}

/** The visitor's page asking for its call's status is noted at most this often. */
const VISITOR_SEEN_EVERY_MS = 30_000;
/** A waiting visitor whose page asked nothing for this long has left (a tab in the background asks once a minute). */
export const VISITOR_LEFT_MS = 150_000;
/** An operator who is answering a call has this long to be in it (the accept makes its room and token). */
const BEING_ANSWERED_MS = 30_000;
const LEFT_CALLS_BATCH = 100;

/** The visitor waiting in this place of the line is there now. Best-effort: never holds up their answer. */
export async function noteVisitorSeen(
  config: ServerConfig,
  entry: { id: string; visitor_seen_at: string | null },
  now: number = Date.now(),
): Promise<void> {
  if (entry.visitor_seen_at && now - Date.parse(entry.visitor_seen_at) < VISITOR_SEEN_EVERY_MS) return;
  try {
    const { error } = await getServiceClient(config)
      .from('call_queue_entries')
      .update({ visitor_seen_at: new Date(now).toISOString() })
      .eq('id', entry.id)
      .in('state', ['queued', 'offered']);
    if (error) console.warn('[callQueue] a waiting visitor was not noted:', error.message);
  } catch (err) {
    console.warn('[callQueue] a waiting visitor was not noted:', err instanceof Error ? err.message : err);
  }
}

/**
 * A call-centre call whose visitor closed the page while it waited is missed:
 * the page asks for the call's status as long as it is open (another page of
 * the site goes on asking). Only a call that waits for its first answer and
 * has a note of its visitor; one that an operator is answering at this moment
 * (the claim of the accept: the call is theirs and not yet its entry, or its
 * time to answer has just started again) is left alone. Returns how many.
 */
export async function missLeftCalls(config: ServerConfig, now: number = Date.now()): Promise<number> {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('call_queue_entries')
    .select('id, workspace_id, conversation_id, channel, call_session_id, assigned_agent_id, last_routing_at')
    .in('entry_source', CALL_CENTER_ENTRY_SOURCES as string[])
    .in('state', ['queued', 'offered'])
    .is('accepted_at', null)
    .not('call_session_id', 'is', null)
    .lt('visitor_seen_at', new Date(now - VISITOR_LEFT_MS).toISOString())
    .limit(LEFT_CALLS_BATCH);
  if (error || !data) return 0;
  let missed = 0;
  for (const entry of data as Array<Pick<QueueEntry, 'id' | 'workspace_id' | 'conversation_id' | 'channel' | 'call_session_id'>
    & { assigned_agent_id: string | null; last_routing_at: string | null }>) {
    const callId = entry.call_session_id as string;
    if (entry.last_routing_at && now - Date.parse(entry.last_routing_at) < BEING_ANSWERED_MS) continue;
    // The call first: an answer in between keeps it, and its place with it.
    const moved = await missUnansweredCalls(config, {
      workspaceId: entry.workspace_id,
      callIds: [callId],
      ringsFor: entry.assigned_agent_id,
      reason: 'visitor_left',
    });
    if (!moved.length) continue;
    missed += 1;
    void cancelRing(config, { workspaceId: entry.workspace_id, callSessionId: callId, reason: 'cancelled' });
    await sb
      .from('call_queue_entries')
      .update({ state: 'missed', ended_at: new Date(now).toISOString(), ended_reason: 'visitor_left' })
      .eq('id', entry.id)
      .in('state', ['queued', 'offered']);
    await publishQueueEvent(config, entry.workspace_id, 'queue_changed', { entry_id: entry.id });
    await writeTimelineEvent(config, entry, 'call_missed', { entry_id: entry.id, reason: 'visitor_left' });
  }
  return missed;
}

/**
 * Phase 8D — return an offered entry to queue if its offer timeout passed.
 * Bumps `missed_offer_count`. If the count reaches the SLA ceiling we mark
 * the whole entry as `missed` so it stops cycling. A call in progress that
 * was handed over (`accepted_at` kept) has no offer time: it was answered.
 */
export async function reapStaleOffers(config: ServerConfig): Promise<{ requeued: number; missed: number }> {
  const sb = getServiceClient(config);
  const cp = await loadCallControlPlane(config);
  const maxMisses = 3; // small, predictable; not user-facing yet.
  const { data: stale } = await sb
    .from('call_queue_entries')
    .select('*')
    .eq('state', 'offered')
    .is('accepted_at', null)
    .lt('last_offer_expires_at', new Date().toISOString())
    .limit(100);
  let requeued = 0;
  let missed = 0;
  for (const e of (stale ?? []) as QueueEntry[]) {
    // Both writes below are for this very offer: an entry accepted, cancelled
    // or offered again since the read above stays as it is.
    const offerEnd = e.last_offer_expires_at as string;
    const nextMisses = (e.missed_offer_count || 0) + 1;
    const ageSec = (Date.now() - new Date(e.created_at).getTime()) / 1000;
    const slaBreach = ageSec >= cp.queue_max_wait_seconds;
    if (nextMisses >= maxMisses || slaBreach) {
      // Fully missed — out of the active queue.
      const { data: u } = await sb
        .from('call_queue_entries')
        .update({
          state: 'missed',
          ended_at: new Date().toISOString(),
          ended_reason: slaBreach ? 'sla_breach' : 'no_answer',
          missed_offer_count: nextMisses,
          sla_breached: slaBreach,
        })
        .eq('id', e.id)
        .eq('state', 'offered')
        .eq('last_offer_expires_at', offerEnd)
        .select('*')
        .maybeSingle();
      if (u) {
        missed++;
        await missCallOfEntry(config, e, slaBreach ? 'sla_breach' : 'no_answer');
        await publishQueueEvent(config, e.workspace_id, 'queue_changed', { entry_id: e.id });
        await writeTimelineEvent(config, u as QueueEntry, 'call_missed', { entry_id: e.id, reason: (u as QueueEntry).ended_reason });
      }
    } else {
      const { data: u } = await sb
        .from('call_queue_entries')
        .update({
          state: 'queued',
          offered_to_user_id: null,
          offered_at: null,
          last_offer_expires_at: null,
          missed_offer_count: nextMisses,
        })
        .eq('id', e.id)
        .eq('state', 'offered')
        .eq('last_offer_expires_at', offerEnd)
        .select('*')
        .maybeSingle();
      if (u) {
        requeued++;
        await publishQueueEvent(config, e.workspace_id, 'queue_changed', { entry_id: e.id });
      }
    }
  }
  return { requeued, missed };
}

/** Convenience for routing after a callback was created. */
export async function markEntryAsCallback(
  config: ServerConfig,
  entryId: string,
  callbackRequestId: string,
  /**
   * Whose entry it is: the widget token's workspace and the signed
   * visitor's sessions. An entry of another workspace, or of another
   * visitor, is never touched (audit 2026-11-04, calls-7).
   */
  scope: { workspaceId: string; visitorSessionIds: readonly string[] },
): Promise<void> {
  if (!scope.workspaceId || !scope.visitorSessionIds.length) return;
  const sb = getServiceClient(config);
  const { data } = await sb
    .from('call_queue_entries')
    .update({
      state: 'callback_requested',
      ended_at: new Date().toISOString(),
      ended_reason: 'callback_requested',
      callback_request_id: callbackRequestId,
    })
    .eq('id', entryId)
    .eq('workspace_id', scope.workspaceId)
    .in('visitor_session_id', scope.visitorSessionIds as string[])
    .in('state', ['queued', 'offered'])
    .select('*')
    .maybeSingle();
  if (data) {
    await publishQueueEvent(config, (data as QueueEntry).workspace_id, 'queue_changed', { entry_id: entryId });
    await writeTimelineEvent(config, data as QueueEntry, 'callback_requested', {
      entry_id: entryId,
      callback_request_id: callbackRequestId,
    });
  }
}

/** Read snapshot of active entries for a workspace, FIFO by created_at. */
export async function listActive(
  config: ServerConfig,
  workspaceId: string,
  channel?: QueueChannel,
): Promise<QueueEntry[]> {
  const sb = getServiceClient(config);
  let q = sb
    .from('call_queue_entries')
    .select('*')
    .eq('workspace_id', workspaceId)
    .in('state', ['queued', 'offered'])
    .order('priority', { ascending: false })
    .order('created_at', { ascending: true })
    .limit(200);
  if (channel) q = q.eq('channel', channel);
  const { data, error } = await q;
  if (error || !data) return [];
  return data as QueueEntry[];
}

/** Lookup a single entry by id (workspace-scoped for safety). */
export async function getEntry(
  config: ServerConfig,
  workspaceId: string,
  entryId: string,
): Promise<QueueEntry | null> {
  const sb = getServiceClient(config);
  const { data } = await sb
    .from('call_queue_entries')
    .select('*')
    .eq('workspace_id', workspaceId)
    .eq('id', entryId)
    .maybeSingle();
  return (data as QueueEntry | null) ?? null;
}