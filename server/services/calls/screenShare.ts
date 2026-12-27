/**
 * A screen shown in a call: who may start, who shows now, and how it ends
 * (docs/visitor-widget/P7.md §6).
 *
 * `call_sessions.screen_share` (migration 454) says who shows, one at a time,
 * and is written here only. A recording takes the whole room, a shown screen
 * included, so the two never run together: a share is claimed on the row from
 * a state in which nothing is recorded, and a recording starts from a row on
 * which nobody shows (recordingStart.ts), both in one conditional write.
 *
 * The order of the steps keeps it so. The row is claimed before the media
 * server lets the claimer publish, and the right is taken back there before
 * the row is emptied: nobody shows without a claim, and while the media server
 * cannot be asked the row goes on saying that somebody does. What comes too
 * late or twice changes nothing newer, because a share is ended by its own id.
 *
 * Every read takes the whole row: before migration 454 it has no such column,
 * which reads as nobody. Nobody is named: a participant is the identity the
 * room knows already, the call's history gets the side and the reason, and a
 * log the call's id and a code. Colleague calls share nothing.
 */
import { randomUUID } from 'node:crypto';
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { mustDb } from '../../utils/mustDb.js';
import { ENTRY_SOURCE_CALL_WIDGET } from '../../../shared/callCenter/entrySources.js';
import {
  RECORDING_ALLOWS_SHARE,
  SCREEN_SHARE_LIMITS,
  canViewShare,
  hasScreenShare,
  isShareStale,
  readScreenShare,
  readShareAbility,
  recordingBlocksShare,
  screenShareView,
  shareAttributes,
  type CallRoom,
  type RoomMember,
  type ScreenShareRefusal,
  type ScreenShareView,
  type ShareClientStop,
  type ShareStop,
  type StoredScreenShare,
} from '../../../shared/callScreenShare.js';
import { recordsOnAnswer } from '../callCenter/autoRecording.js';
import { LIVE_CALL_STATES, isLiveCallState } from './callStateGuards.js';
import { operatorReference, parseParticipantIdentity } from './operatorIdentity.js';
import { resolveCallProvider } from './providerResolver.js';
import type { CallProviderId } from './providers/types.js';
import { screenShareGate, sharesScreens, type ScreenShareGateRefusal, type ScreenShareProvider } from './screenShareGate.js';
import { TEAM_CALL_ENTRY_SOURCE } from './teamCall.js';

/** A `call_sessions` row, as far as a share needs it: read whole, never by the share's own column. */
export interface ShareCall {
  id: string;
  workspace_id: string;
  entry_source?: string | null;
  provider?: string | null;
  provider_room_id?: string | null;
  state?: string | null;
  recording_state?: string | null;
  assigned_agent_id?: string | null;
  transfer_from_agent_id?: string | null;
  metadata?: unknown;
  updated_at?: string | null;
  screen_share?: unknown;
}

/** Who asks: the call's visitor, of whom there is one, or a member of the workspace. */
export type ShareAsker = { side: 'visitor' } | { side: 'operator'; userId: string };

export async function readShareCall(config: ServerConfig, callId: string): Promise<ShareCall | null> {
  return await mustDb(
    await getServiceClient(config).from('call_sessions').select('*').eq('id', callId).maybeSingle(),
    'call_sessions.select:screenShare',
  ) as ShareCall | null;
}

/** What a log says of a failure: the media server's code, because its text may name a participant. */
const codeOf = (err: unknown): string => String((err as { code?: unknown } | null)?.code ?? (err instanceof Error ? err.message : err));
export const warnOfShare = (what: string, callId: string, err: unknown): void => console.warn(`[screen-share] ${what}:`, callId, codeOf(err));

/** Whether a participant of the call's room is who asks. A member is known by their own reference on this call, whatever they joined as. */
function isAsker(config: ServerConfig, callId: string, who: ShareAsker, identity: string): boolean {
  const { type, uuid, ref } = parseParticipantIdentity(identity);
  if (who.side === 'visitor') return type === 'visitor';
  return type !== 'visitor' && (ref ? ref === operatorReference(config, callId, who.userId) : uuid === who.userId);
}

/** The connection a share was claimed on: another tab, or a page that came back, is another one. */
export const isHolder = (share: StoredScreenShare, one: { identity: string; sid: string }): boolean =>
  one.identity === share.identity && one.sid === share.sid;

// ─── The media server ─────────────────────────────────────────────────────

/** The call's media server, when it can let one participant show a screen and take that back. */
function sharingProvider(call: ShareCall): ScreenShareProvider | null {
  try {
    const provider = resolveCallProvider(call.provider as CallProviderId);
    return sharesScreens(provider) ? provider : null;
  } catch {
    return null;
  }
}

/** The call's room now; null when that could not be asked. */
async function roomNow(config: ServerConfig, call: ShareCall): Promise<CallRoom | null> {
  const provider = sharingProvider(call);
  if (!provider || !call.provider_room_id) return { people: [], recorded: false };
  try {
    return await provider.listRoomParticipants(config, call.provider_room_id);
  } catch (err) {
    warnOfShare('who is in the room is not known', call.id, err);
    return null;
  }
}

/** Who is in it. */
export const peopleInCall = async (config: ServerConfig, call: ShareCall): Promise<RoomMember[] | null> => (await roomNow(config, call))?.people ?? null;

/** Takes the right to show from one participant, whatever they do with it now. Not in the room is taken back; throws when it could not be asked. */
export async function takeShareRight(config: ServerConfig, call: ShareCall, identity: string): Promise<void> {
  const provider = sharingProvider(call);
  // Another media server, or no room yet: it never let anybody.
  if (provider && call.provider_room_id) await provider.setScreenShareGrant(config, call.provider_room_id, identity, false);
}

// ─── Whether one may start ────────────────────────────────────────────────

/** Why no screen may be shown in this call, whoever asks; null when it may. */
async function refusalOf(config: ServerConfig, call: ShareCall): Promise<ScreenShareGateRefusal | null> {
  if (call.entry_source === TEAM_CALL_ENTRY_SOURCE || (call.provider && !sharingProvider(call))) return 'screen_share_disabled';
  return screenShareGate(config, call.workspace_id);
}

/**
 * Whether the call is recorded, or about to be: a recording that starts by
 * itself follows the answer within moments (autoRecording.ts), and a call set
 * to be recorded shares nothing in between either.
 */
async function isRecorded(config: ServerConfig, call: ShareCall): Promise<boolean> {
  if (recordingBlocksShare(call.recording_state)) return true;
  if (call.recording_state !== 'disabled' || call.entry_source !== ENTRY_SOURCE_CALL_WIDGET) return false;
  const entry = await mustDb(
    await getServiceClient(config).from('call_queue_entries').select('accepted_at')
      .eq('call_session_id', call.id).eq('workspace_id', call.workspace_id).maybeSingle(),
    'call_queue_entries.select:screenShare',
  ) as { accepted_at?: string | null } | null;
  if (!entry?.accepted_at || Date.now() - Date.parse(entry.accepted_at) >= SCREEN_SHARE_LIMITS.autoRecordGraceMs) return false;
  return recordsOnAnswer(config, call);
}

/** The share as [who] sees it on this row. */
async function viewOf(config: ServerConfig, call: ShareCall, who: ShareAsker, recorded = isRecorded): Promise<ScreenShareView> {
  const live = isLiveCallState(call.state);
  const share = readScreenShare(call.screen_share);
  return screenShareView({
    live,
    recording: live && await recorded(config, call),
    share,
    me: share && isAsker(config, call.id, who, share.identity) ? share.identity : null,
  });
}

// ─── The end of a share ───────────────────────────────────────────────────

/** A line of the call's history: whose screen, and why it ended; never who, nor on which connection. */
async function tell(
  config: ServerConfig, callId: string, by: ShareAsker | null,
  event: 'screen_share_started' | 'screen_share_stopped', payload: Record<string, unknown>,
): Promise<void> {
  const { error } = await getServiceClient(config).from('call_events').insert({
    call_session_id: callId,
    event_type: event,
    actor_type: by?.side ?? 'internal',
    actor_id: by?.side === 'operator' ? by.userId : null,
    payload,
  });
  if (error) warnOfShare(`${event} is not in the call's history`, callId, error);
}

interface Ending {
  reason: ShareStop;
  /** Who ended it; nobody when the server did. */
  by?: ShareAsker;
  /** It never began for the call's history: the right was not given. */
  untold?: boolean;
}

/**
 * Ends the share that is on [call], a row just read or written: the right
 * first, then the row. False when the media server could not be asked: the row
 * stays as it is, and the next one to ask tries again. A share that somebody
 * else ended, or a newer one took the place of, is over all the same.
 */
async function endShare(config: ServerConfig, call: ShareCall, { reason, by, untold }: Ending): Promise<boolean> {
  const share = readScreenShare(call.screen_share);
  // Whose an unreadable one is cannot be told: everybody's right goes.
  const holders = share ? [{ identity: share.identity }] : await peopleInCall(config, call);
  if (!holders) return false;
  try {
    await Promise.all(holders.map((one) => takeShareRight(config, call, one.identity)));
  } catch (err) {
    warnOfShare('the right to show was not taken back', call.id, err);
    return false;
  }
  const write = getServiceClient(config).from('call_sessions').update({ screen_share: null }).eq('id', call.id);
  const emptied = await mustDb(
    await (share ? write.eq('screen_share->>id', share.id) : write.eq('updated_at', call.updated_at ?? '')).select('id').maybeSingle(),
    'call_sessions.update:endShare',
  );
  if (emptied && !untold) await tell(config, call.id, by ?? null, 'screen_share_stopped', { ...(share ? { side: share.side } : {}), reason });
  return !!emptied || !!share;
}

/**
 * Ends the call's share because something else happened: another operator has
 * the call, its holder left, a recording runs. [call] is its id, or its row as
 * the caller has just written it; [only] picks the shares it is about.
 *
 * It never throws, and with nobody showing it asks the media server nothing.
 * True when no such share is left; false when it could not be ended now, and
 * then the row still says that somebody shows.
 */
export async function releaseScreenShare(
  config: ServerConfig,
  call: string | ShareCall,
  reason: ShareStop,
  only?: (share: StoredScreenShare) => boolean,
): Promise<boolean> {
  try {
    const row = typeof call === 'string' ? await readShareCall(config, call) : call;
    if (!row || !hasScreenShare(row.screen_share)) return true;
    const share = readScreenShare(row.screen_share);
    if (share && only && !only(share)) return true;
    return await endShare(config, row, { reason });
  } catch (err) {
    warnOfShare('a share was not ended', typeof call === 'string' ? call : call.id, err);
    return false;
  }
}

/** A share that is over although nobody said so (isShareStale), as far as the room can tell now. */
async function isOver(config: ServerConfig, call: ShareCall, share: StoredScreenShare): Promise<boolean> {
  const people = await peopleInCall(config, call);
  return !!people && isShareStale(share, people, Date.now());
}

/**
 * For whoever needs a call that shows nothing (a recording that starts): true
 * when nobody shows, a share that is over although nobody said so being ended
 * here; false when somebody does, or it cannot be told.
 */
export async function endStaleShare(config: ServerConfig, call: ShareCall): Promise<boolean> {
  const share = readScreenShare(call.screen_share);
  if (share && !(await isOver(config, call, share))) return false;
  return releaseScreenShare(config, call, 'stale');
}

// ─── What a participant asks ──────────────────────────────────────────────

/** A claim that lost its row to another write starts again from the row: this often. */
const CLAIM_ATTEMPTS = 3;

/** Whose the call is, as a claim read it: a hand-over in between ends the shares there are, and the claim must not come after it. */
const HANDS = ['assigned_agent_id', 'transfer_from_agent_id'] as const;
const sameHands = (a: ShareCall, b: ShareCall): boolean => HANDS.every((column) => (a[column] ?? null) === (b[column] ?? null));

/** Lets [who] show their screen on the connection [sid] of the call, or says why not. */
export async function claimShare(config: ServerConfig, callId: string, who: ShareAsker, sid: string): Promise<ScreenShareView | ScreenShareRefusal> {
  let first: ShareCall | null = null;
  for (let attempt = 0; attempt < CLAIM_ATTEMPTS; attempt += 1) {
    const call = await readShareCall(config, callId);
    if (!call) return 'call_not_active';
    first ??= call;
    // It changed hands while they asked, and an operator who is not on it any
    // more shows nothing in it: what the route let them do was before that.
    if (who.side === 'operator' && !sameHands(first, call) && !HANDS.some((column) => call[column] === who.userId)) return 'not_in_call';
    const refused = await refusalOf(config, call);
    if (refused) return refused;
    if (!isLiveCallState(call.state)) return 'call_not_active';
    if (await isRecorded(config, call)) return 'call_recording';

    const room = await roomNow(config, call);
    if (!room) return 'provider_error';
    // Whatever the row says: the answer to a recording's start may be lost while the recorder runs.
    if (room.recorded) return 'call_recording';
    const { people } = room;
    const me = people.find((one) => one.sid === sid && isAsker(config, call.id, who, one.identity));
    if (!me) return 'not_in_call';
    const others = people.filter((one) => one !== me);
    if (!others.length) return 'nobody_there';
    if (!others.every((one) => canViewShare(one.attributes))) return 'viewer_cannot_show';

    const stored = readScreenShare(call.screen_share);
    /** Asked again on the same connection: the right is given again. */
    const mine = stored && isHolder(stored, me) ? stored : null;
    if (!mine && hasScreenShare(call.screen_share)) {
      const stale = !stored || isShareStale(stored, people, Date.now());
      // One's own share on another connection makes way for this one.
      if (!stale && !isAsker(config, call.id, who, stored.identity)) return 'screen_share_busy';
      if (!(await endShare(config, call, { reason: stale ? 'stale' : 'left' }))) return 'provider_error';
    }

    // A new id each time: whoever is ending the share this one replaces ends that one, not this.
    const share: StoredScreenShare = { v: 1, id: randomUUID(), side: who.side, identity: me.identity, sid, state: 'granted', at: new Date().toISOString() };
    let claim = getServiceClient(config).from('call_sessions').update({ screen_share: share })
      .eq('id', call.id)
      .in('state', [...LIVE_CALL_STATES])
      .in('recording_state', [...RECORDING_ALLOWS_SHARE]);
    for (const column of HANDS) claim = call[column] ? claim.eq(column, call[column]) : claim.is(column, null);
    const won = await mustDb(
      await (mine ? claim.eq('screen_share->>id', mine.id) : claim.is('screen_share', null)).select('id').maybeSingle(),
      'call_sessions.update:claimShare',
    );
    if (!won) continue;

    const claimed: ShareCall = { ...call, screen_share: share };
    const given = await giveShareRight(config, claimed, me.identity);
    if (given !== 'given') {
      await endShare(config, claimed, { reason: given === 'gone' ? 'left' : 'failed', untold: !mine });
      return given === 'gone' ? 'not_in_call' : 'provider_error';
    }
    // Ended while the right was on its way (the call changed hands, or is
    // over)? A right never outlives its claim. A second request of the same
    // connection may have renewed it: it is theirs then all the same.
    const now = readScreenShare((await readShareCall(config, call.id))?.screen_share);
    if (now && isHolder(now, me)) {
      if (!mine) await tell(config, call.id, who, 'screen_share_started', { side: who.side });
      return { holder: who.side, mine: true, blocked: null };
    }
    try {
      await takeShareRight(config, call, me.identity);
    } catch (err) {
      warnOfShare('the right to show was not taken back', call.id, err);
      return 'provider_error';
    }
  }
  return 'screen_share_busy';
}

async function giveShareRight(config: ServerConfig, call: ShareCall, identity: string): Promise<'given' | 'gone' | 'failed'> {
  const provider = sharingProvider(call);
  if (!provider || !call.provider_room_id) return 'gone';
  try {
    return await provider.setScreenShareGrant(config, call.provider_room_id, identity, true) ? 'given' : 'gone';
  } catch (err) {
    warnOfShare('the right to show was not given', call.id, err);
    return 'failed';
  }
}

/**
 * The end [who] asks for, from the connection [sid]: their own share on that
 * connection, or the other side's. Another connection of the same side ends
 * nothing. It asks no switch: whatever was turned off meanwhile, a screen can
 * always be taken away. With nothing to end the answer is the same.
 */
export async function stopShare(
  config: ServerConfig, call: ShareCall, who: ShareAsker, sid: string, reason: ShareClientStop,
): Promise<ScreenShareView | ScreenShareRefusal> {
  const share = readScreenShare(call.screen_share);
  const theirs = share
    ? share.side !== who.side || (share.sid === sid && isAsker(config, call.id, who, share.identity))
    : hasScreenShare(call.screen_share);
  if (!theirs) return viewOf(config, call, who);
  if (!(await endShare(config, call, { reason, by: who }))) return 'provider_error';
  return viewOf(config, (await readShareCall(config, call.id)) ?? { ...call, screen_share: null }, who);
}

/**
 * Who shows in this call, and why [who] could not start now. A share of
 * somebody else that should have shown its picture by now is looked up in the
 * room. A switch that was turned off ends a running share here, because its
 * holder asks again and again while they show; one that could not be read is
 * no switch turned off, and the share goes on until the next one asks.
 */
export async function viewShare(config: ServerConfig, call: ShareCall, who: ShareAsker): Promise<ScreenShareView | ScreenShareRefusal> {
  const refused = await refusalOf(config, call);
  if (refused) {
    if (refused !== 'entitlements_unavailable') await releaseScreenShare(config, call, 'switched_off');
    return refused;
  }
  const share = readScreenShare(call.screen_share);
  const due = !!share && !isAsker(config, call.id, who, share.identity)
    && Date.now() - Date.parse(share.at) > SCREEN_SHARE_LIMITS.publishWithinMs;
  const ended = due && await isOver(config, call, share) && await releaseScreenShare(config, call, 'stale');
  return viewOf(config, ended ? { ...call, screen_share: null } : call, who);
}

// ─── Tokens ───────────────────────────────────────────────────────────────

/** What a client that knows sharing gets with its token. */
export interface TokenShare {
  /** On the token: what this client can do with a screen, for everyone in the room to read. */
  attributes: Record<string, string>;
  /** `screen_share` of the answer, from the call's row as it is by then. Never fails the token. */
  view(call: ShareCall): Promise<ScreenShareView>;
}

/**
 * [asked] is `screen_share` of the token's request. Null when this call shares
 * no screen, or the client does not know sharing: then the token carries
 * nothing of it and the answer has no key, as before there was sharing.
 */
export async function shareForToken(config: ServerConfig, call: ShareCall, who: ShareAsker, asked: unknown): Promise<TokenShare | null> {
  const ability = readShareAbility(asked);
  if (!ability || !sharingProvider(call) || await refusalOf(config, call)) return null;
  return {
    attributes: shareAttributes(ability),
    view: async (now) => {
      try {
        return await viewOf(config, now, who);
      } catch (err) {
        // The claim asks again and says so if a recording is coming.
        warnOfShare('whether the call is about to be recorded is not known', now.id, err);
        return viewOf(config, now, who, async (_config, row) => recordingBlocksShare(row.recording_state));
      }
    },
  };
}
