// @vitest-environment node
/**
 * Starting a call-center recording: the stored recordings of a workspace never
 * pass the platform's own ceiling (Super Admin → Call Center,
 * `max_recording_storage_mb`), whatever its plan allows, nor the plan's.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db, fakeClient } from '../callWidget/fakeDb';

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeClient }));
const state = vi.hoisted(() => ({ planMb: -1 as number | undefined, platformMb: 10_000 as number | undefined, usedMb: 0 }));
vi.mock('../../../server/services/callCenter/settings.js', () => ({
  getOrCreateWorkspaceSettings: async () => ({}),
  getPlatformCallCenterSettings: async () => ({ max_recording_storage_mb: state.platformMb }),
}));
vi.mock('../../../server/services/callCenter/recording.js', () => ({
  computeRecordingCapability: () => ({ consent_required: false, effective_enabled: true }),
}));
vi.mock('../../../server/middleware/featureGating.js', () => ({
  checkEntitlementFromDB: async (_u: string, _k: string, _ws: string, key: string) =>
    ({ allowed: true, limit: key === 'max_call_recording_storage_mb' ? state.planMb : -1 }),
}));
vi.mock('../../../server/services/billing/usageResolvers.js', () => ({
  resolveUsage: async () => ({ supported: true, value: state.usedMb }),
}));

const { startCallCenterRecording } = await import('../../../server/services/callCenter/recordingControl.js');
const WS = '22222222-2222-4222-8222-222222222222';

/** What a start answers: the storage limit, or (past it) that this call has no room yet. */
const start = async (planMb: number | undefined, platformMb: number | undefined, usedMb: number) => {
  Object.assign(state, { planMb, platformMb, usedMb });
  return startCallCenterRecording({} as never, { workspaceId: WS, callId: 'call-1', actorUserId: 'u1' })
    .then(() => 'started', (e: { code?: string; message: string }) => e.code ?? e.message);
};

beforeEach(() => {
  db.call_sessions = [{ id: 'call-1', workspace_id: WS, entry_source: 'call_widget', state: 'active', provider_room_id: null, recording_state: 'disabled', metadata: {} }];
});

describe('recording storage: the platform\'s ceiling and the plan\'s', () => {
  it('a plan without a limit still stops at the platform\'s', async () => {
    expect(await start(-1, 500, 500)).toBe('recording_storage_limit_reached');
    expect(await start(-1, 500, 499)).toBe('room_not_ready');
  });

  it('the smaller of the two counts', async () => {
    expect(await start(100, 500, 100)).toBe('recording_storage_limit_reached');
    expect(await start(1000, 500, 600)).toBe('recording_storage_limit_reached');
    expect(await start(1000, 5000, 600)).toBe('room_not_ready');
  });

  it('no number anywhere, no limit', async () => {
    expect(await start(-1, undefined, 1_000_000)).toBe('room_not_ready');
  });
});
