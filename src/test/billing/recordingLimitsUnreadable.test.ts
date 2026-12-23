// @vitest-environment node
/**
 * The two recording ceilings (how many, how much storage), at both places a
 * recording starts: the chat call's route and the call center's service. A
 * ceiling or a count that cannot be read is not "no limit": the start is
 * refused as an outage to try again (503), before the provider is asked. A
 * plan that names no ceiling goes on.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Router } from 'express';

const WS = '11111111-1111-1111-1111-111111111111';
const COUNT = 'max_call_recordings';
const STORAGE = 'max_call_recording_storage_mb';

type Answer = Record<string, unknown>;
const h = vi.hoisted(() => ({
  entitlement: {} as Record<string, Record<string, unknown>>,
  usage: {} as Record<string, Record<string, unknown>>,
  startRecording: vi.fn(),
}));

vi.mock('../../../server/supabase.js', () => {
  const row = { id: 'call-1', workspace_id: WS, provider: 'livekit', provider_room_id: 'room-1', state: 'active', entry_source: 'call_widget', recording_state: 'available', metadata: null, updated_at: 'v1' };
  const chain: Record<string, unknown> = {
    maybeSingle: async () => ({ data: row, error: null }),
    then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: [row], error: null }).then(ok),
  };
  for (const name of ['select', 'eq', 'in', 'update', 'insert']) chain[name] = () => chain;
  return { getServiceClient: () => ({ from: () => chain, rpc: async () => ({ data: null, error: null }) }) };
});
vi.mock('../../../server/middleware/featureGating.js', async (original) => ({
  ...(await original<typeof import('../../../server/middleware/featureGating.js')>()),
  checkEntitlementFromDB: async (_u: string, _k: string, _ws: string, key: string) => h.entitlement[key],
}));
vi.mock('../../../server/services/billing/usageResolvers.js', async (original) => ({
  ...(await original<typeof import('../../../server/services/billing/usageResolvers.js')>()),
  resolveUsage: async (_c: unknown, _ws: string, key: string) => h.usage[key],
}));
vi.mock('../../../server/services/calls/entitlementComposer.js', () => ({
  loadEffectiveCallEntitlements: async () => ({ recording_enabled: true }),
}));
vi.mock('../../../server/services/calls/controlPlane.js', async (original) => ({
  ...(await original<typeof import('../../../server/services/calls/controlPlane.js')>()),
  loadCallControlPlane: async () => ({ recording_default_type: 'composite' }),
  loadWorkspaceCallOverrides: async () => ({ allow_recording: true }),
}));
vi.mock('../../../server/services/calls/providerResolver.js', async (original) => ({
  ...(await original<typeof import('../../../server/services/calls/providerResolver.js')>()),
  resolveCallProvider: () => ({ supportsRecording: () => true, startRecording: h.startRecording }),
  resolveEffectiveCallProvider: async () => ({ id: 'livekit', provider: { supportsRecording: () => true, startRecording: h.startRecording } }),
}));
vi.mock('../../../server/services/callCenter/settings.js', async (original) => ({
  ...(await original<typeof import('../../../server/services/callCenter/settings.js')>()),
  getOrCreateWorkspaceSettings: async () => ({}),
  getPlatformCallCenterSettings: async () => ({}),
}));
vi.mock('../../../server/services/callCenter/recording.js', async (original) => ({
  ...(await original<typeof import('../../../server/services/callCenter/recording.js')>()),
  computeRecordingCapability: async () => ({ effective_enabled: true, consent_required: false }),
}));
vi.mock('../../../server/lib/workspaceAuth.js', async (original) => ({
  ...(await original<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async () => ({ userId: 'u-1', isAdmin: true, role: 'owner' }),
}));

const { callsRouter } = await import('../../../server/routes/calls.js');
const { startCallCenterRecording, RecordingControlException } = await import('../../../server/services/callCenter/recordingControl.js');

const config = { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k' };

async function chatCall(): Promise<{ status: number; body: Answer }> {
  type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: (...a: unknown[]) => unknown }> } };
  const route = (callsRouter as Router as unknown as { stack: Layer[] }).stack
    .find((l) => l.route?.path === '/:id/recording/start' && l.route.methods.post)!.route!;
  const out = { status: 200, body: {} as Answer };
  const res = { status(code: number) { out.status = code; return res; }, json(body: Answer) { out.body = body; return res; } };
  await route.stack[route.stack.length - 1].handle({ params: { id: 'call-1' }, query: {}, body: {}, headers: {}, serverConfig: config }, res, () => undefined);
  return out;
}

/** The service's refusal as its route answers it. */
async function callCenter(): Promise<{ status: number; body: Answer }> {
  try {
    await startCallCenterRecording(config as never, { workspaceId: WS, callId: 'call-1', actorUserId: 'u-1' });
    return { status: 200, body: {} };
  } catch (e) {
    if (!(e instanceof RecordingControlException)) throw e;
    return { status: e.httpStatus, body: { error: e.code } };
  }
}

const unread = { value: 0, supported: false, reasonIfUnsupported: 'resolver_error:down' };

beforeEach(() => {
  h.entitlement = { [COUNT]: { allowed: true, limit: 10 }, [STORAGE]: { allowed: true, limit: 100 } };
  h.usage = { [COUNT]: { value: 1, supported: true }, [STORAGE]: { value: 1, supported: true } };
  h.startRecording.mockReset().mockResolvedValue({ recordingId: 'rec-1' });
});

describe.each([['a chat call', chatCall], ['the call center', callCenter]] as const)('recording of %s', (_name, start) => {
  it('starts below both ceilings, and where the plan names none', async () => {
    expect((await start()).status).toBe(200);
    h.entitlement = { [COUNT]: { allowed: false, reason: 'feature_not_in_plan' }, [STORAGE]: { allowed: true, limit: -1 } };
    expect((await start()).status).toBe(200);
    expect(h.startRecording).toHaveBeenCalledTimes(2);
  });

  it.each([COUNT, STORAGE])('is refused at %s', async (key) => {
    h.usage[key] = { value: 100, supported: true };
    expect((await start()).status).toBe(403);
    expect(h.startRecording).not.toHaveBeenCalled();
  });

  it.each([COUNT, STORAGE])('is to be tried again when the usage of %s cannot be read', async (key) => {
    h.usage[key] = unread;
    expect(await start()).toMatchObject({ status: 503, body: { error: 'usage_status_unavailable' } });
    expect(h.startRecording).not.toHaveBeenCalled();
  });

  it.each([COUNT, STORAGE])('is to be tried again when the plan of %s cannot be read', async (key) => {
    h.entitlement[key] = { allowed: false, plan: 'error', reason: 'rpc_error' };
    expect(await start()).toMatchObject({ status: 503, body: { error: 'entitlement_status_unavailable' } });
    expect(h.startRecording).not.toHaveBeenCalled();
  });
});
