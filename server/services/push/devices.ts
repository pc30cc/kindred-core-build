/**
 * PUSH DEVICE REGISTRY.
 *
 * Identity always comes from the authenticated first-party session (cookie or
 * mobile Bearer) — a client-supplied user_id is never trusted, and is not even
 * accepted by the route.
 *
 * Lifecycle rules that matter in production:
 *  • Token rotation UPSERTS on (user_id, device_id) — the stable install
 *    identity — so a rotating FCM token never creates endless rows.
 *  • A token that reappears under another device id of the SAME user is the
 *    same phone with a new id: its old row is deleted, so a phone never has
 *    two rows and the new one is not refused by the unique addresses.
 *  • A token that reappears under a DIFFERENT user (shared phone, logout →
 *    login) is re-owned: any other row holding that exact token is deleted
 *    first, so a customer's operator can never receive another operator's
 *    notifications.
 *  • Logout disables ONLY the calling device.
 *  • A device lives as long as the session it registered with (`session_id`,
 *    migration 317): the database turns it off when that session is revoked
 *    or its row removed, whichever way that happens, so a phone signed out
 *    from elsewhere stops showing customers' messages.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { isMissingColumnError } from '../../lib/missingColumn.js';

export type PushPlatform = 'ios' | 'android';

/**
 * Which service `push_token` addresses.
 *
 * `fcm` is the Capacitor build's Firebase registration token. `apns` is the
 * raw device token iOS hands the native app, sent to Apple directly — same
 * key and same connection the CallKit ring already uses. The column defaults
 * to `fcm` because every row that existed before the native app was one.
 */
export type PushTransport = 'fcm' | 'apns';

export interface RegisterDeviceInput {
  userId: string;
  /** The session this registration came with; null when it is not known. */
  sessionId?: string | null;
  workspaceId?: string | null;
  platform: PushPlatform;
  /** The notification address. Null on an install that only registered for calls. */
  pushToken: string | null;
  /** Which service that address belongs to. */
  transport?: PushTransport;
  deviceId: string;
  deviceName?: string | null;
  appVersion?: string | null;
  permissionStatus?: string | null;
  /** PushKit's own token, iOS only. Null clears it. */
  voipToken?: string | null;
}

export interface PushDeviceRow {
  id: string;
  user_id: string;
  platform: PushPlatform;
  push_token: string;
  transport: PushTransport;
  device_id: string;
  enabled: boolean;
}

export async function registerDevice(
  config: ServerConfig,
  input: RegisterDeviceInput,
): Promise<{ id: string } | null> {
  const sb = getServiceClient(config);
  const now = new Date().toISOString();

  // Re-own the token: it can only ever address ONE user.
  if (input.pushToken) {
    await sb
      .from('mobile_push_devices')
      .delete()
      .eq('push_token', input.pushToken)
      .neq('user_id', input.userId);
  }

  // Same rule for the VoIP address, for a sharper reason: a stale row holding
  // it would make one operator's phone ring for another operator's calls. A
  // row with no notification address has nothing left without it, and a row
  // without either is refused by the table, so that one goes.
  if (input.voipToken) {
    await sb
      .from('mobile_push_devices')
      .delete()
      .eq('voip_token', input.voipToken)
      .is('push_token', null)
      .neq('user_id', input.userId);
    await sb
      .from('mobile_push_devices')
      .update({ voip_token: null, voip_token_updated_at: now })
      .eq('voip_token', input.voipToken)
      .neq('user_id', input.userId);
  }

  // The same phone under an id it had before (a reinstall, a phone set up
  // from another one's backup, an app that renewed its id): an address is
  // unique, so the old row goes, or the phone could never register again.
  for (const [column, address] of [
    ['push_token', input.pushToken],
    ['voip_token', input.voipToken],
  ] as const) {
    if (!address) continue;
    await sb
      .from('mobile_push_devices')
      .delete()
      .eq(column, address)
      .eq('user_id', input.userId)
      .neq('device_id', input.deviceId);
  }

  // Each address is written only by the registration that carries it. The
  // alert token and the VoIP token arrive from different system callbacks,
  // at different times: writing the absent one as null meant an alert-token
  // refresh erased the phone's call address (and a VoIP-only registration
  // its alert address) until the other callback happened to fire again.
  const row: Record<string, unknown> = {
    user_id: input.userId,
    // Always written, null included: a row must never keep standing on the
    // session of an earlier sign-in.
    session_id: input.sessionId ?? null,
    workspace_id: input.workspaceId ?? null,
    platform: input.platform,
    device_id: input.deviceId,
    device_name: input.deviceName ?? null,
    app_version: input.appVersion ?? null,
    permission_status: input.permissionStatus ?? null,
    enabled: true,
    disabled_reason: null,
    last_seen_at: now,
    updated_at: now,
  };
  if (input.pushToken) {
    row.push_token = input.pushToken;
    row.transport = input.transport ?? 'fcm';
  }
  if (input.voipToken) {
    row.voip_token = input.voipToken;
    row.voip_token_updated_at = now;
  }

  const save = () => sb
    .from('mobile_push_devices')
    .upsert(row, { onConflict: 'user_id,device_id' })
    .select('id')
    .maybeSingle();
  let { data, error } = await save();
  if (error && isMissingColumnError(error, ['session_id'])) {
    // A database migration 317 has not reached yet.
    delete row.session_id;
    ({ data, error } = await save());
  }

  if (error) {
    console.error('[push] device registration failed', { code: error.code, message: error.message });
    return null;
  }
  return data ? { id: (data as { id: string }).id } : null;
}

/** Logout / "turn off notifications on this phone" — this device only. */
export async function disableDevice(
  config: ServerConfig,
  userId: string,
  deviceId: string,
  reason = 'user_logout',
): Promise<void> {
  const sb = getServiceClient(config);
  await sb
    .from('mobile_push_devices')
    .update({ enabled: false, disabled_reason: reason, updated_at: new Date().toISOString() })
    .eq('user_id', userId)
    .eq('device_id', deviceId);
}

/**
 * "Sign out of every other device": the phones signed out stop being told
 * about anything too. Every enabled registration of the user's except
 * `keepDeviceId` — the phone that asked — is turned off; a phone that signs
 * in again registers again and is turned back on (`registerDevice`).
 * The database has already turned off those whose session ended
 * (`session_id`); this also covers a registration from before that link.
 *
 * Only for a caller that names its own device: without it there is no
 * telling which registration is the one still signed in.
 */
export async function disableOtherDevices(
  config: ServerConfig,
  userId: string,
  keepDeviceId: string,
  reason = 'signed_out_elsewhere',
): Promise<number> {
  const sb = getServiceClient(config);
  const { data } = await sb
    .from('mobile_push_devices')
    .update({ enabled: false, disabled_reason: reason, updated_at: new Date().toISOString() })
    .eq('user_id', userId)
    .eq('enabled', true)
    .neq('device_id', keepDeviceId)
    .select('id');
  return Array.isArray(data) ? data.length : 0;
}

/** The transport told us the address is dead. Never retried, never deleted blindly. */
export async function disableToken(
  config: ServerConfig,
  pushToken: string,
  reason = 'fcm_unregistered',
): Promise<void> {
  const sb = getServiceClient(config);
  await sb
    .from('mobile_push_devices')
    .update({ enabled: false, disabled_reason: reason, updated_at: new Date().toISOString() })
    .eq('push_token', pushToken);
}

/**
 * Apple said a device's PushKit token is dead. The device keeps its
 * notification address: only its VoIP address is cleared, until the app
 * registers a new one. A device that had no other address is turned off
 * instead (a row keeps at least one), so it is not rung again. Best-effort.
 */
export async function forgetVoipToken(config: ServerConfig, rowId: string): Promise<void> {
  try {
    const sb = getServiceClient(config);
    const now = new Date().toISOString();
    await sb
      .from('mobile_push_devices')
      .update({ enabled: false, disabled_reason: 'voip_unregistered', updated_at: now })
      .eq('id', rowId)
      .is('push_token', null);
    await sb
      .from('mobile_push_devices')
      .update({ voip_token: null, voip_token_updated_at: now })
      .eq('id', rowId)
      .not('push_token', 'is', null);
  } catch { /* best-effort */ }
}

export async function listActiveDevices(
  config: ServerConfig,
  userIds: string[],
): Promise<PushDeviceRow[]> {
  if (!userIds.length) return [];
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('mobile_push_devices')
    .select('id, user_id, platform, push_token, transport, device_id, enabled')
    .in('user_id', userIds)
    .eq('enabled', true)
    // A call-only device has no notification address, and handing a null to
    // FCM would fail every send for every other device in the same batch.
    .not('push_token', 'is', null);
  if (error) {
    console.error('[push] device lookup failed', { code: error.code, message: error.message });
    return [];
  }
  return (data ?? []) as PushDeviceRow[];
}

export async function touchDevice(
  config: ServerConfig,
  userId: string,
  deviceId: string,
): Promise<void> {
  const sb = getServiceClient(config);
  await sb
    .from('mobile_push_devices')
    .update({ last_seen_at: new Date().toISOString() })
    .eq('user_id', userId)
    .eq('device_id', deviceId);
}
