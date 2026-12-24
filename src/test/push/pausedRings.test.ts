// @vitest-environment node
/**
 * "Pause all notifications" on the phone means nothing is sent to it: no
 * colleague ring (VoIP or FCM) and no call-centre ring either
 * (docs/operations/TEAM_CALLS.md, "Ring and its stop";
 * docs/MOBILE_PUSH_SETUP.md, "each under the same per-operator settings").
 * It is the phone's own row that decides, never the browser's, and settings
 * that cannot be read ring as before.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createFakeDb, type FakeDb, type Row } from '../calls/teamCallTestDb';

const h = vi.hoisted(() => ({
  db: null as unknown as FakeDb,
  data: [] as Array<{ token: string; data: Record<string, string> }>,
}));

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => h.db }));
vi.mock('../../../server/services/push/fcm.js', () => ({
  isPushConfigured: () => true,
  sendFcmData: async (msg: { token: string; data: Record<string, string> }) => { h.data.push(msg); return { ok: true }; },
}));
vi.mock('../../../server/services/push/apnsVoip.js', () => ({
  isVoipConfigured: () => true,
  sendVoipPush: async () => ({ ok: true }),
}));
vi.mock('../../../server/services/mobileApp/planGate.js', () => ({
  mobileAppAllowed: async () => true,
  mobileAppRingMayBeLive: async () => true,
}));
vi.mock('../../../server/services/storage/urlResolver.js', () => ({
  createStorageUrlResolver: () => ({}),
  resolveContactAvatarUrl: async () => null,
}));

const { teamCallRingTargets } = await import('../../../server/services/push/teamCallRing.js');
const { ringOperators, cancelRing } = await import('../../../server/services/push/callRing.js');

const CONFIG = { supabaseUrl: 'http://db.test', supabaseServiceRoleKey: 'k' } as never;
const WS = 'ws-1';
const SARA = 'user-sara';
const REZA = 'user-reza';

const paused = (userId: string, over: Row = {}): Row =>
  ({ user_id: userId, platform: 'mobile', workspace_id: null, disable_all: true, ...over });

beforeEach(() => {
  h.db = createFakeDb();
  h.data.length = 0;
  const t = h.db.tables;
  t.workspaces = [{ id: WS, name: 'Acme' }];
  t.workspace_members = [SARA, REZA].map((id) => ({ workspace_id: WS, user_id: id, role: 'agent', suspended_at: null }));
  t.call_center_agent_presence = [SARA, REZA].map((id) => ({ workspace_id: WS, user_id: id, status: 'available' }));
  t.call_sessions = [];
  t.user_notification_prefs = [];
  t.mobile_push_devices = [SARA, REZA].flatMap((id) => [
    { id: `ios-${id}`, user_id: id, platform: 'ios', transport: 'apns', push_token: `apns-${id}`, voip_token: `voip-${id}`, device_id: `ios-install-${id}`, enabled: true },
    { id: `and-${id}`, user_id: id, platform: 'android', transport: 'fcm', push_token: `fcm-${id}`, voip_token: null, device_id: `android-install-${id}`, enabled: true },
  ]);
});

describe('a colleague call to a member who paused all notifications', () => {
  it('rings none of their phones, and records none to stop', async () => {
    h.db.tables.user_notification_prefs = [paused(REZA)];
    expect(await teamCallRingTargets(CONFIG, REZA, WS)).toEqual({ ios: [], android: [] });
  });

  it.each([
    ['another member paused theirs', () => [paused(SARA)]],
    ['only the browser is paused', () => [paused(REZA, { platform: 'web' })]],
    ['the pause is off again', () => [paused(REZA, { disable_all: false })]],
    ['they never saved a setting', () => []],
  ])('rings every phone when %s', async (_name, rows) => {
    h.db.tables.user_notification_prefs = rows();
    const targets = await teamCallRingTargets(CONFIG, REZA, WS);
    expect(targets.ios).toHaveLength(1);
    expect(targets.android).toHaveLength(1);
  });

  it('rings as before when the settings cannot be read', async () => {
    h.db.tables.user_notification_prefs = [paused(REZA)];
    h.db.failNext('user_notification_prefs');
    const targets = await teamCallRingTargets(CONFIG, REZA, WS);
    expect(targets.ios).toHaveLength(1);
    expect(targets.android).toHaveLength(1);
  });
});

describe('a call-centre call', () => {
  const ring = (agentId: string | null) =>
    ringOperators(CONFIG, { workspaceId: WS, callSessionId: 'cc-1', agentId, channel: 'audio' });
  const rung = () => h.data.map((m) => m.token).sort();

  it('offered to everyone rings the phones of those who did not pause', async () => {
    h.db.tables.user_notification_prefs = [paused(REZA)];
    expect(await ring(null)).toEqual({ sent: 1, devices: 1 });
    expect(rung()).toEqual([`fcm-${SARA}`]);
  });

  it('given to a member who paused rings no phone', async () => {
    h.db.tables.user_notification_prefs = [paused(REZA)];
    expect(await ring(REZA)).toEqual({ sent: 0, devices: 0 });
    expect(h.data).toHaveLength(0);
  });

  it('rings as before when the settings cannot be read', async () => {
    h.db.tables.user_notification_prefs = [paused(REZA)];
    h.db.failNext('user_notification_prefs');
    await ring(null);
    expect(rung()).toEqual([`fcm-${REZA}`, `fcm-${SARA}`]);
  });

  it('a ring that went out before the pause is still stopped', async () => {
    await ring(REZA);
    h.data.length = 0;
    h.db.tables.user_notification_prefs = [paused(REZA)];
    await cancelRing(CONFIG, { workspaceId: WS, callSessionId: 'cc-1', reason: 'cancelled', onlyUserId: REZA });
    expect(h.data.map((m) => [m.token, m.data.type])).toEqual([[`fcm-${REZA}`, 'call_cancel']]);
  });
});
