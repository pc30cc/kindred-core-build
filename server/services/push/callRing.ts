/**
 * RINGING A CALL ON THE OPERATOR'S PHONE.
 *
 * Until this existed the call centre could only reach an operator who already
 * had the console open in a browser tab: `call_requested` and `call_routed`
 * went out on the realtime channel and nowhere else. A phone in a pocket
 * learned about a waiting caller when its owner next looked at it.
 *
 * What this adds is the missing half for Android: a data-only, high-priority
 * FCM message per eligible operator's phone (`type: call_incoming`), which the
 * app turns into a full-screen incoming-call notification with Answer and
 * Decline; the cancel that follows (`type: call_cancel`) stops it, and one
 * that says nobody answered leaves a missed-call notification behind.
 *
 * iPhones are not rung for call-centre calls (owner, 2026-11-01; docs/
 * operations/TEAM_CALLS.md). An iPhone's VoIP token is there for colleague
 * calls (teamCallRing.ts), and iOS requires every VoIP push to become a
 * CallKit call: a visitor's ring would ring it, and the cancel that follows
 * would ring it again. So neither a ring nor a cancel of a visitor call ever
 * goes to PushKit. ringTestDevice, Super Admin's diagnostic, still rings an
 * iPhone, with the colleague ring's own payload (teamCallRing.ts), the only
 * VoIP push the app takes for a ring.
 *
 * Rules that keep it honest:
 *  • Ringing follows the SAME routing decision the console follows. An
 *    assigned call rings one phone; a broadcast call rings every available
 *    agent. Nobody is rung who would not have been offered the call.
 *  • Every send is best-effort and swallowed. A phone that cannot be reached
 *    must never fail the call for the visitor or for anyone else.
 *  • A ring is always followed by a cancel — on accept, reject, end or the
 *    visitor hanging up — because a full-screen ring that nothing ends keeps
 *    ringing until it times out, which is the single worst bug this feature
 *    can have.
 *  • A workspace whose plan has the mobile app off (`mobile_app` false;
 *    docs/operations/MOBILE_APP_PLAN.md) rings no phone; the console rings
 *    as before. Its stops go only while a ring sent just before the plan
 *    changed may still be ringing (mobileAppRingMayBeLive): a stop for a
 *    ring nobody got would wake every operator's locked app on every call.
 *  • An operator who paused all notifications on the phone has no phone
 *    rung; the console rings as before. Its stops still go, for a ring sent
 *    just before the pause: the app ignores the stop of a call it never rang.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { randomUUID } from 'node:crypto';
import { sendVoipPush, isVoipConfigured } from './apnsVoip.js';
import { sendFcmData, isPushConfigured } from './fcm.js';
import { createStorageUrlResolver, resolveContactAvatarUrl } from '../storage/urlResolver.js';
import { disableToken, forgetVoipToken } from './devices.js';
import { teamCallVoipPayload } from './teamCallRing.js';
import { contactOwnName } from './contactName.js';
import { mobileAppAllowed, mobileAppRingMayBeLive } from '../mobileApp/planGate.js';
import { answeringOperators, CALL_OPERATOR_ROLES } from '../callCenter/operators.js';
import { operatorsWithPhonesPaused } from './recipients.js';
import { cutText } from '../../../shared/cutText.js';

/** How long a ring is worth delivering. Past this it is a missed call. */
const RING_TTL_SECONDS = 45;

export interface RingInput {
  workspaceId: string;
  callSessionId: string;
  /** `null` rings every available agent, matching broadcast routing. */
  agentId: string | null;
  /** With `agentId` null: this operator is not rung (they are in the call, or were rung for it already). */
  exceptUserId?: string | null;
  channel: 'audio' | 'video';
}

interface RingDevice {
  id: string;
  userId: string;
  voipToken: string;
}

/** The handful of columns this file reads, named rather than inferred. */
interface MemberRoleRow {
  user_id: string;
  role: string | null;
}

interface PresenceRow {
  user_id: string;
  status: string | null;
}

interface DeviceRow {
  id: string;
  user_id: string;
  voip_token: string | null;
}

/** An Android phone, rung over FCM. */
interface AndroidRingDevice {
  id: string;
  userId: string;
  token: string;
}

interface AndroidDeviceRow {
  id: string;
  user_id: string;
  push_token: string | null;
}

interface CallRow {
  id: string;
  visitor_session_id: string | null;
  context_type: string | null;
  context_id: string | null;
  metadata: Record<string, unknown> | null;
}

interface ContactRow {
  id: string;
  name: string | null;
  email: string | null;
  visitor_code: string | null;
  avatar_url: string | null;
  avatar_storage_key: string | null;
}

interface WorkspaceRow {
  name: string | null;
}

/**
 * Rings the phones that should be ringing for this call.
 *
 * Returns how many devices were reached, which the caller may log. It never
 * throws.
 */
export async function ringOperators(
  config: ServerConfig,
  input: RingInput,
): Promise<{ sent: number; devices: number }> {
  // Android only: an iPhone is never rung for a visitor's call (see the top
  // of this file), whatever VoIP token it has registered.
  if (!isPushConfigured()) return { sent: 0, devices: 0 };
  // The plan has the mobile app off: no phone of this workspace rings.
  if (!(await mobileAppAllowed(config, input.workspaceId))) return { sent: 0, devices: 0 };
  try {
    const offered = await resolveRingRecipients(config, input);
    const paused = await operatorsWithPhonesPaused(config, offered);
    const userIds = offered.filter((id) => !paused.has(id));
    if (!userIds.length) return { sent: 0, devices: 0 };

    const androids = await androidDevicesFor(config, userIds);
    if (!androids.length) return { sent: 0, devices: 0 };

    const caller = await describeCaller(config, input.workspaceId, input.callSessionId);
    const expiresAt = Math.floor(Date.now() / 1000) + RING_TTL_SECONDS;

    const outcomes = await Promise.all(
      ringAndroids(config, androids, androidRingData({
        callSessionId: input.callSessionId,
        workspaceId: input.workspaceId,
        workspaceName: caller.workspaceName,
        channel: input.channel,
        // Named as the app's list names them: their own name, or — left
        // empty — "Visitor" and their code in the phone's own language.
        caller: caller.ownName ?? '',
        callerCode: caller.visitorCode,
        callerId: caller.id,
        avatarUrl: caller.avatarUrl,
        expiresAt,
      })),
    );
    return { sent: outcomes.filter(Boolean).length, devices: androids.length };
  } catch (err) {
    console.warn('[call-ring] ring failed:', err instanceof Error ? err.message : err);
    return { sent: 0, devices: 0 };
  }
}

/**
 * Stops every Android phone that might be ringing for this call.
 *
 * Sent to all devices that could have been rung rather than only the ones we
 * know we reached: a ring delivered to a phone we then forgot about would
 * otherwise keep ringing with nothing to stop it. Duplicated cancels are
 * harmless — the app ends a call it has already ended without complaint.
 *
 * Never a VoIP push: iPhones were not rung (ringOperators), and a VoIP
 * "cancel" is itself a push iOS turns into a ringing CallKit call.
 */
export async function cancelRing(
  config: ServerConfig,
  input: {
    workspaceId: string;
    callSessionId: string;
    /** Why it stopped, so the phone can say "answered elsewhere". */
    reason: 'answered' | 'declined' | 'ended' | 'cancelled' | 'timeout';
    /**
     * An operator whose phones are left alone — except on 'answered', where
     * the one who took the call is told as well (below).
     */
    exceptUserId?: string | null;
    /**
     * Silences only this operator's phones. A rejection is personal: the
     * others are still being offered the call and must keep ringing.
     */
    onlyUserId?: string | null;
  },
): Promise<void> {
  if (!isPushConfigured()) return;
  // The plan has the mobile app off: no phone of this workspace was rung,
  // unless just before the plan changed — that ring is still stopped.
  if (!(await mobileAppRingMayBeLive(config, input.workspaceId, RING_TTL_SECONDS))) return;
  try {
    const userIds = input.onlyUserId
      ? [input.onlyUserId]
      : await everyAgentInWorkspace(config, input.workspaceId);
    // An Android phone is told even when it belongs to the operator who took
    // the call. There is nothing on it to keep alive — answering on the phone
    // already stopped its ring, and a call answered at the desk would
    // otherwise go on ringing in their pocket, and then read as missed.
    const targets = input.reason === 'answered' || !input.exceptUserId
      ? userIds
      : userIds.filter((id) => id !== input.exceptUserId);
    if (!targets.length) return;

    const androids = await androidDevicesFor(config, targets);
    if (!androids.length) return;

    await Promise.all(
      ringAndroids(config, androids, {
        type: 'call_cancel',
        callId: input.callSessionId,
        workspaceId: input.workspaceId,
        reason: input.reason,
      }),
    );
  } catch (err) {
    console.warn('[call-ring] cancel failed:', err instanceof Error ? err.message : err);
  }
}

/** What an Android phone is told about a call it should ring for. */
export function androidRingData(input: {
  callSessionId: string;
  workspaceId: string;
  workspaceName: string | null;
  channel: 'audio' | 'video';
  caller: string;
  /** An anonymous caller's visitor code, for the phone to name them by. */
  callerCode?: string | null;
  callerId: string;
  avatarUrl: string | null;
  expiresAt: number;
}): Record<string, string> {
  const data: Record<string, string> = {
    type: 'call_incoming',
    callId: input.callSessionId,
    workspaceId: input.workspaceId,
    channel: input.channel,
    caller: cutText(input.caller, 120),
    callerId: input.callerId,
    expiresAt: String(input.expiresAt),
  };
  if (input.workspaceName) data.workspaceName = cutText(input.workspaceName, 120);
  if (input.callerCode) data.callerCode = input.callerCode.slice(0, 32);
  // FCM caps a message at 4 KB; a signed URL that would crowd that out is
  // left behind, and the app draws the caller without a face.
  if (input.avatarUrl && input.avatarUrl.length <= 1500) data.avatarUrl = input.avatarUrl;
  return data;
}

/** One data-only send per Android phone; a dead token is disabled like any other. */
function ringAndroids(
  config: ServerConfig,
  devices: AndroidRingDevice[],
  data: Record<string, string>,
): Array<Promise<boolean>> {
  return devices.map(async (device) => {
    const outcome = await sendFcmData({
      token: device.token,
      data,
      ttlSeconds: RING_TTL_SECONDS,
      collapseKey: data.callId,
    });
    if (outcome.unregistered) await disableToken(config, device.token, 'fcm_unregistered');
    else if (!outcome.ok) console.warn('[call-ring] android send failed', { userId: device.userId, status: outcome.status });
    return outcome.ok;
  });
}

// ── Who to ring ─────────────────────────────────────────────────────────

async function resolveRingRecipients(
  config: ServerConfig,
  input: RingInput,
): Promise<string[]> {
  if (input.agentId) return [input.agentId];
  // Broadcast: everyone the router would have considered, which is every
  // member who can answer (callCenter/operators.ts) and says they are available.
  const everyone = await availableAgents(config, input.workspaceId);
  return input.exceptUserId ? everyone.filter((id) => id !== input.exceptUserId) : everyone;
}

async function workspaceOperatorIds(
  config: ServerConfig,
  workspaceId: string,
): Promise<string[]> {
  const sb = getServiceClient(config);
  const { data } = await sb
    .from('workspace_members')
    .select('user_id, role')
    .eq('workspace_id', workspaceId);
  return ((data || []) as MemberRoleRow[])
    .filter((m) => CALL_OPERATOR_ROLES.has(String(m.role ?? '')))
    .map((m) => String(m.user_id));
}

async function availableAgents(config: ServerConfig, workspaceId: string): Promise<string[]> {
  const ids = (await answeringOperators(config, workspaceId)).map((m) => m.user_id);
  if (!ids.length) return [];
  const sb = getServiceClient(config);
  const { data } = await sb
    .from('call_center_agent_presence')
    .select('user_id, status')
    .eq('workspace_id', workspaceId)
    .in('user_id', ids);
  const available = new Set(
    ((data || []) as PresenceRow[])
      .filter((p) => String(p.status ?? '') === 'available')
      .map((p) => String(p.user_id)),
  );
  return ids.filter((id) => available.has(id));
}

/**
 * Everyone who could conceivably have a ringing phone for this workspace.
 * Presence is deliberately NOT consulted here: an agent who went away (or
 * was suspended) after being rung still has a phone that needs telling to
 * stop.
 */
async function everyAgentInWorkspace(
  config: ServerConfig,
  workspaceId: string,
): Promise<string[]> {
  return workspaceOperatorIds(config, workspaceId);
}

async function voipDevicesFor(
  config: ServerConfig,
  userIds: string[],
): Promise<RingDevice[]> {
  const sb = getServiceClient(config);
  const { data } = await sb
    .from('mobile_push_devices')
    .select('id, user_id, voip_token')
    .in('user_id', userIds)
    .eq('enabled', true)
    .not('voip_token', 'is', null);
  return ((data || []) as DeviceRow[])
    .filter((row): row is DeviceRow & { voip_token: string } => !!row.voip_token)
    .map((row) => ({
      id: String(row.id),
      userId: String(row.user_id),
      voipToken: row.voip_token,
    }));
}

/** The Android phones of [userIds] that can be rung: FCM, enabled, with an address. */
async function androidDevicesFor(
  config: ServerConfig,
  userIds: string[],
): Promise<AndroidRingDevice[]> {
  const sb = getServiceClient(config);
  const { data } = await sb
    .from('mobile_push_devices')
    .select('id, user_id, push_token')
    .in('user_id', userIds)
    .eq('platform', 'android')
    .eq('transport', 'fcm')
    .eq('enabled', true)
    .not('push_token', 'is', null);
  return ((data || []) as AndroidDeviceRow[])
    .filter((row): row is AndroidDeviceRow & { push_token: string } => !!row.push_token)
    .map((row) => ({ id: String(row.id), userId: String(row.user_id), token: row.push_token }));
}

// ── Who is calling ──────────────────────────────────────────────────────

interface CallerDescription {
  name: string;
  /** False when [name] is only the generic label, not anybody's name. */
  named: boolean;
  /**
   * What the apps' lists call them before "Visitor": their name, or their
   * email's local part. Null for an anonymous visitor.
   */
  ownName: string | null;
  /** The stable code an anonymous visitor is told apart by. */
  visitorCode: string | null;
  id: string;
  avatarUrl: string | null;
  workspaceName: string | null;
}

/**
 * The name CallKit puts on the lock screen.
 *
 * A contact's own name first, then whatever identifies the visitor, and only
 * then a generic label — an operator answering a call deserves to know who it
 * is before they pick up, and "Unknown" is the last resort, not the default.
 */
async function describeCaller(
  config: ServerConfig,
  workspaceId: string,
  callSessionId: string,
): Promise<CallerDescription> {
  const sb = getServiceClient(config);
  const fallback: CallerDescription = {
    name: 'Website visitor',
    named: false,
    ownName: null,
    visitorCode: null,
    id: callSessionId,
    avatarUrl: null,
    workspaceName: null,
  };
  try {
    const [{ data: call }, { data: workspace }] = await Promise.all([
      sb
        .from('call_sessions')
        .select('id, visitor_session_id, context_type, context_id, metadata')
        .eq('id', callSessionId)
        .eq('workspace_id', workspaceId)
        .maybeSingle(),
      sb.from('workspaces').select('name').eq('id', workspaceId).maybeSingle(),
    ]);
    fallback.workspaceName = (workspace as WorkspaceRow | null)?.name ?? null;
    if (!call) return fallback;

    const contactId = await callContactId(sb, workspaceId, call as CallRow);
    if (contactId) {
      const { data: contact } = await sb
        .from('contacts')
        .select('id, name, email, visitor_code, avatar_url, avatar_storage_key')
        .eq('id', contactId)
        .eq('workspace_id', workspaceId)
        .maybeSingle();
      if (contact) {
        const row = contact as ContactRow;
        const known = firstNonEmpty([row.name, row.email, row.visitor_code]);
        return {
          name: known ?? fallback.name,
          named: known !== null,
          ownName: contactOwnName(row),
          visitorCode: row.visitor_code?.trim() || null,
          id: String(row.id),
          // From the key through the provider in use now, like every other avatar.
          avatarUrl: await resolveContactAvatarUrl(createStorageUrlResolver(config), workspaceId, row),
          workspaceName: fallback.workspaceName,
        };
      }
    }
    return fallback;
  } catch {
    return fallback;
  }
}

/**
 * The contact behind a call. call_sessions has no contact column (selecting
 * one made this whole lookup fail, so every call rang as "Website visitor"):
 * the call widget records the contact in metadata.contact_id, a call started
 * from a chat belongs to that conversation's contact, and otherwise the
 * visitor session may be linked to one.
 */
async function callContactId(
  sb: ReturnType<typeof getServiceClient>,
  workspaceId: string,
  call: CallRow,
): Promise<string | null> {
  const fromMeta = call.metadata && typeof call.metadata.contact_id === 'string' ? call.metadata.contact_id : null;
  if (fromMeta) return fromMeta;
  if (call.context_type === 'conversation' && call.context_id) {
    const { data } = await sb.from('conversations').select('contact_id')
      .eq('id', call.context_id).eq('workspace_id', workspaceId).maybeSingle();
    const id = (data as { contact_id: string | null } | null)?.contact_id;
    if (id) return id;
  }
  if (call.visitor_session_id) {
    const { data } = await sb.from('visitor_sessions').select('contact_id')
      .eq('id', call.visitor_session_id).eq('workspace_id', workspaceId).maybeSingle();
    const id = (data as { contact_id: string | null } | null)?.contact_id;
    if (id) return id;
  }
  return null;
}

function firstNonEmpty(values: Array<string | null | undefined>): string | null {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}


/**
 * Rings the caller's own phone with a made-up call, for diagnostics.
 *
 * Push delivery has a long chain — key, topic, environment, token, background
 * mode, CallKit — and every link fails silently. Without a way to ring on
 * demand the only test is to have somebody load the website and call, then
 * guess which link broke. This makes the chain testable in one tap.
 *
 * Each phone gets the ring it would get for a real call, with a call id that
 * belongs to no call session:
 *  • an Android phone, the call-centre ring (`call_incoming`): its full-screen
 *    ring stays up until it is answered, declined or runs out, and answering
 *    it finds nothing to answer;
 *  • an iPhone, the colleague ring (teamCallVoipPayload — the only VoIP push
 *    the app takes for a ring; anything else it reports to CallKit and ends
 *    at once, by iOS's rule that every VoIP push becomes a call). CallKit
 *    shows the incoming call under [callerName] — the proof that key, topic,
 *    token, PushKit and the app's parser all hold — and the app ends it as
 *    soon as its first read of the call answers 404, which is the honest
 *    behaviour for a call that does not exist: the point is the ring.
 */
export async function ringTestDevice(
  config: ServerConfig,
  input: { userId: string; callerName: string; channel: 'audio' | 'video' },
): Promise<{ devices: number; sent: number; failures: string[] }> {
  const voip = isVoipConfigured();
  const fcm = isPushConfigured();
  if (!voip && !fcm) return { devices: 0, sent: 0, failures: ['not_configured'] };
  const devices = voip ? await voipDevicesFor(config, [input.userId]) : [];
  const androids = fcm ? await androidDevicesFor(config, [input.userId]) : [];
  if (!devices.length && !androids.length) return { devices: 0, sent: 0, failures: ['no_devices'] };

  const callId = randomUUID();
  const expiresAt = Math.floor(Date.now() / 1000) + RING_TTL_SECONDS;
  const payload = teamCallVoipPayload({
    callId,
    workspaceId: TEST_WORKSPACE_ID,
    workspaceName: null,
    channel: input.channel,
    callerUserId: callId,
    callerName: input.callerName,
    callerAvatarUrl: null,
    expiresAt,
  });

  const failures: string[] = [];
  let sent = 0;
  const androidData = androidRingData({
    callSessionId: callId,
    workspaceId: TEST_WORKSPACE_ID,
    workspaceName: null,
    channel: input.channel,
    caller: input.callerName,
    callerId: callId,
    avatarUrl: null,
    expiresAt,
  });
  for (const ok of await Promise.all(ringAndroids(config, androids, androidData))) {
    if (ok) sent += 1;
    else failures.push('android_send_failed');
  }
  for (const device of devices) {
    const outcome = await sendVoipPush({
      token: device.voipToken,
      payload,
      collapseId: callId,
      expirationSeconds: RING_TTL_SECONDS,
    });
    if (outcome.ok) sent += 1;
    else failures.push(outcome.reason || `status_${outcome.status ?? 0}`);
    if (outcome.unregistered) await forgetVoipToken(config, device.id);
  }
  return { devices: devices.length + androids.length, sent, failures };
}

/** A workspace id that exists nowhere, so a test ring cannot touch real data. */
const TEST_WORKSPACE_ID = '00000000-0000-0000-0000-000000000000';
