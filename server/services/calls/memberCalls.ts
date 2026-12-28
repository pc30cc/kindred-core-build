/**
 * The calls of a member who lost their place in a workspace (suspended or
 * removed) or on the platform (blocked, or the account deleted).
 *
 * They are in no call any more: their colleague calls are hung up, and they
 * are taken out of the visitor calls they are in (visitorCallsOf), under
 * every identity a member can have there (operatorIdentity.ts). A join token
 * outlives the change by up to an hour, so whoever comes back with one is
 * taken out again when the webhook reports the join (takeOutIfGone).
 *
 * The visitor is not left alone: a call-centre call is the team's again
 * (callCenter/routing.ts releaseCallOfOperator), a chat's call, which nobody
 * else is offered, ends unless a colleague is in it too, and the calls they
 * offered in a chat are withdrawn.
 *
 * Best effort, never throws.
 */
import type { ServerConfig } from '../../config.js';
import { isCallCenterEntrySource } from '../../../shared/callCenter/entrySources.js';
import { keyPage, readRowsByKey } from '../../lib/pagedRows.js';
import { isGlobalAdminOrThrow } from '../../middleware/adminBypass.js';
import { getServiceClient } from '../../supabase.js';
import { blockedAccounts } from '../auth/blockedAccounts.js';
import { releaseCallOfOperator } from '../callCenter/routing.js';
import { LIVE_CALL_STATES } from './callStateGuards.js';
import { endCallSession } from './endSession.js';
import { withdrawInvitationsOfMember } from './invitations.js';
import {
  memberParticipantIdentity,
  operatorReference,
  parseParticipantIdentity,
  type MemberParticipantType,
} from './operatorIdentity.js';
import { resolveCallProvider } from './providerResolver.js';
import type { CallProviderId } from './providers/types.js';
import { releaseScreenShare } from './screenShare.js';
import { TEAM_CALL_ENTRY_SOURCE } from './teamCall.js';
import { endTeamCallsOfMember } from './teamCallLifecycle.js';

const textOf = (err: unknown): string => (err instanceof Error ? err.message : (err as { message?: string } | null)?.message ?? String(err));

/** `workspaceId` null: in every workspace (the account itself is blocked). */
export async function takeMemberOutOfCalls(config: ServerConfig, userId: string, workspaceId: string | null): Promise<void> {
  try {
    await endTeamCallsOfMember(config, userId, workspaceId);
  } catch (err) {
    console.warn('[calls] ending a member\'s colleague calls failed:', textOf(err));
  }
  // Before their calls are read: no offer becomes a call after that.
  try {
    await withdrawInvitationsOfMember(config, userId, workspaceId);
  } catch (err) {
    console.warn('[calls] withdrawing a member\'s offered calls failed:', textOf(err));
  }
  try {
    const calls = await visitorCallsOf(config, userId, workspaceId);
    await Promise.all(calls.map(async (one) => {
      await Promise.all([...one.identities].map((identity) => takeOut(config, one.call, identity)));
      await releaseScreenShare(config, one.call.id, 'left', (share) => one.identities.has(share.identity));
      try {
        await settleVisitor(config, one, userId);
      } catch (err) {
        console.warn('[calls] passing on the call of a member who is gone failed:', one.call.id, textOf(err));
      }
    }));
  } catch (err) {
    console.warn('[calls] reading a member\'s calls failed:', textOf(err));
  }
}

type RoomOfCall = { id: string; provider: string | null; provider_room_id: string | null };

async function takeOut(config: ServerConfig, call: RoomOfCall, identity: string): Promise<void> {
  if (!call.provider || !call.provider_room_id) return;
  try {
    // Nobody in the room under it is no error (livekitProvider.ts).
    await resolveCallProvider(call.provider as CallProviderId).revokeParticipant(config, call.provider_room_id, identity);
  } catch (err) {
    console.warn('[calls] taking a member out of a call failed:', call.id, textOf(err));
  }
}

const MEMBER_TYPES = ['operator', 'admin', 'internal'] as const satisfies readonly MemberParticipantType[];
/** Calls asked for at a time. */
const CALLS_CHUNK = 200;

interface LiveCall extends RoomOfCall {
  workspace_id: string;
  entry_source: string | null;
  assigned_agent_id: string | null;
  transfer_from_agent_id: string | null;
  initiated_by: string | null;
  initiated_by_type: string | null;
}

interface CallOfMember {
  call: LiveCall;
  /** What they can be in its room under: one per type, and what the webhook recorded (calls from before the opaque reference). */
  identities: Set<string>;
  /** The webhook saw them join, and not leave. */
  recordedIn: boolean;
}

/** The member who started a chat's call. */
const starterOf = (call: LiveCall): string | null => (call.initiated_by_type === 'operator' ? call.initiated_by : null);

/**
 * The running visitor calls this member is in, or may be: those the webhook
 * recorded them in and, because it may not have (yet), those that name them:
 * they answer it, started it, or were on it when it was handed over.
 */
async function visitorCallsOf(config: ServerConfig, userId: string, workspaceId: string | null): Promise<CallOfMember[]> {
  const sb = getServiceClient(config);
  const { data, error } = await readRowsByKey<LiveCall>('id', (after, size) => {
    const calls = sb.from('call_sessions')
      .select('id, workspace_id, provider, provider_room_id, entry_source, assigned_agent_id, transfer_from_agent_id, initiated_by, initiated_by_type')
      .in('state', [...LIVE_CALL_STATES]);
    return keyPage(workspaceId ? calls.eq('workspace_id', workspaceId) : calls, 'id', after, size);
  });
  if (error) throw new Error(error.message);
  const live = data.filter((call) => call.entry_source !== TEAM_CALL_ENTRY_SOURCE);

  type Joined = { call_session_id: string; provider_participant_id: string | null; left_at: string | null };
  const joined = new Map<string, Joined[]>();
  for (let at = 0; at < live.length; at += CALLS_CHUNK) {
    const { data: rows, error: readError } = await sb.from('call_participants')
      .select('call_session_id, provider_participant_id, left_at')
      .eq('participant_id', userId)
      .in('call_session_id', live.slice(at, at + CALLS_CHUNK).map((call) => call.id));
    // The calls that name them are known without it.
    if (readError) console.warn('[calls] reading the calls a member joined failed:', readError.message);
    for (const row of (rows ?? []) as Joined[]) joined.set(row.call_session_id, [...(joined.get(row.call_session_id) ?? []), row]);
  }
  return live
    .filter((call) => joined.has(call.id) || [call.assigned_agent_id, call.transfer_from_agent_id, starterOf(call)].includes(userId))
    .map((call) => {
      const rows = joined.get(call.id) ?? [];
      return {
        call,
        identities: new Set([
          ...MEMBER_TYPES.map((type) => memberParticipantIdentity(config, call.id, type, userId)),
          ...rows.flatMap((row) => row.provider_participant_id ?? []),
        ]),
        recordedIn: rows.some((row) => !row.left_at),
      };
    });
}

/** What becomes of the visitor of a call this member is out of now (see the top of this file). */
async function settleVisitor(config: ServerConfig, { call, recordedIn }: CallOfMember, userId: string): Promise<void> {
  if (isCallCenterEntrySource(call.entry_source)) {
    await releaseCallOfOperator(config, { workspaceId: call.workspace_id, callSessionId: call.id, userId });
    return;
  }
  const starter = starterOf(call);
  // A colleague's call they had left already.
  if (starter !== userId && !recordedIn) return;
  const { data, error } = await getServiceClient(config).from('call_participants')
    .select('participant_type, participant_id, left_at')
    .eq('call_session_id', call.id);
  if (error) throw new Error(error.message);
  const colleagues = ((data ?? []) as Array<{ participant_type: string; participant_id: string | null; left_at: string | null }>)
    .filter((p) => p.participant_type !== 'visitor' && p.participant_id && p.participant_id !== userId);
  if (colleagues.some((p) => !p.left_at)) return;
  // The colleague who started it, whose join is not recorded (yet).
  if (starter && starter !== userId && !colleagues.some((p) => p.participant_id === starter)) return;
  await endCallSession(config, { callId: call.id, reason: 'system_ended', endedBy: 'system' });
}

/**
 * The webhook saw this identity join a running visitor call. Somebody who may
 * not be there any more is taken out again: true then. `userId` is who the
 * identity belongs to (resolveParticipantId), null for nobody of the call or
 * its workspace. (A colleague call ends with the member, and its room is
 * closed when someone comes back into it.)
 */
export async function takeOutIfGone(
  config: ServerConfig,
  call: RoomOfCall & { workspace_id: string },
  identity: string,
  userId: string | null,
): Promise<boolean> {
  try {
    if (await mayBeInCall(config, call, identity, userId)) return false;
  } catch (err) {
    // In doubt they stay.
    console.warn('[calls] whether a member may be in a call is not known:', call.id, textOf(err));
    return false;
  }
  await takeOut(config, call, identity);
  await releaseScreenShare(config, call.id, 'left', (share) => share.identity === identity);
  return true;
}

/**
 * An active member of the workspace, or a platform admin, whose account is
 * not blocked. The visitor, and an identity that names no member (LiveKit's
 * recorder), are not asked about. Throws when a read fails.
 */
async function mayBeInCall(
  config: ServerConfig,
  call: { id: string; workspace_id: string },
  identity: string,
  userId: string | null,
): Promise<boolean> {
  const { type, uuid, ref } = parseParticipantIdentity(identity);
  if (type === 'visitor' || (!uuid && !ref)) return true;
  const sb = getServiceClient(config);
  const blocked = await blockedAccounts(config);
  if (userId) {
    if (blocked.has(userId)) return false;
    const { data, error } = await sb.from('workspace_members').select('suspended_at')
      .eq('workspace_id', call.workspace_id).eq('user_id', userId).maybeSingle();
    if (error) throw new Error(error.message);
    if (data && !(data as { suspended_at?: string | null }).suspended_at) return true;
    return isGlobalAdminOrThrow(config, userId);
  }
  const { data, error } = await sb.from('user_roles').select('user_id').eq('role', 'admin');
  if (error) throw new Error(error.message);
  return ((data ?? []) as Array<{ user_id: string }>)
    .some((admin) => !blocked.has(admin.user_id) && operatorReference(config, call.id, admin.user_id) === ref);
}
