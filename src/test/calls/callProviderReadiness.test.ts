/**
 * Only a provider that can carry a call is ready. LiveKit is the one with an
 * adapter; Jitsi, Janus and Agora are kept as choices for later, and none of
 * them can open a room or mint a token. So when LiveKit is off, a call is
 * refused ("no provider is ready") instead of being created with a token
 * nothing accepts, and a chosen provider without an adapter gives way to one
 * that has it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const runtime = vi.hoisted(() => new Map<string, Record<string, unknown>>());
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      let key = '';
      const query = {
        select: () => query,
        eq: (_column: string, value: string) => { key = value; return query; },
        maybeSingle: async () => {
          const value = table === 'app_runtime_config' ? runtime.get(key) : undefined;
          return { data: value ? { value } : null, error: null };
        },
      };
      return query;
    },
  }),
}));

const { resolveEffectiveCallProvider, resolveCallProvider } = await import('../../../server/services/calls/providerResolver.js');
const { invalidateCallControlPlaneCache } = await import('../../../server/services/calls/controlPlane.js');
const { invalidateLiveKitConfigCache } = await import('../../../server/services/calls/livekitConfig.js');

const config = {} as never;
const WS = '11111111-1111-4111-8111-111111111111';
const LIVEKIT = { enabled: true, api_key: 'key', api_secret: 'secret', rtc_url: 'wss://rtc.example.test' };
const AGORA = { enabled: true, app_id: 'app', app_certificate: 'cert' };

beforeEach(() => {
  invalidateCallControlPlaneCache();
  invalidateLiveKitConfigCache();
  runtime.clear();
  runtime.set('call_control_plane', { enabled: true });
  runtime.set('call_rtc_endpoints', { rtc_url: 'wss://rtc.example.test', ws_url: 'wss://rt.example.test' });
});

describe('which provider carries a call', () => {
  it('LiveKit off, its address still stored: no provider is ready, whatever the secondary', async () => {
    runtime.set('call_livekit_config', { ...LIVEKIT, enabled: false });
    runtime.set('call_agora_config', AGORA);
    for (const secondary of ['jitsi', 'janus', 'agora_cloud']) {
      runtime.set('call_control_plane', { enabled: true, secondary_provider: secondary, fallback_policy: 'lenient' });
      invalidateCallControlPlaneCache();
      await expect(resolveEffectiveCallProvider(config, WS), secondary).rejects.toMatchObject({ name: 'CallProviderNotReadyError' });
    }
  });

  it('LiveKit ready: the calls are its own, also when a provider without an adapter comes first', async () => {
    runtime.set('call_livekit_config', LIVEKIT);
    runtime.set('call_agora_config', AGORA);
    runtime.set('call_control_plane', { enabled: true, primary_provider: 'agora_cloud', secondary_provider: 'livekit' });
    expect((await resolveEffectiveCallProvider(config, WS)).id).toBe('livekit');
  });

  it.each(['jitsi', 'janus', 'agora_cloud'] as const)('%s opens no room, mints no token and records nothing', async (id) => {
    runtime.set('call_agora_config', AGORA);
    const provider = resolveCallProvider(id);
    const notReady = { name: 'CallProviderNotReadyError', providerId: id };
    await expect(provider.createRoom(config, {
      workspaceId: WS, callSessionId: 'c1', callType: 'audio', maxParticipants: 2, recordingEnabled: false,
    })).rejects.toMatchObject(notReady);
    await expect(provider.createParticipantToken(config, {
      callSessionId: 'c1', providerRoomId: 'r1', participantId: 'p1', participantType: 'operator', displayName: 'Op',
      canPublish: true, canSubscribe: true, canPublishData: true,
    })).rejects.toMatchObject(notReady);
    expect(provider.supportsRecording()).toBe(false);
    await expect(provider.startRecording(config, 'r1', { recordingType: 'composite', workspaceId: WS, callSessionId: 'c1' }))
      .rejects.toMatchObject(notReady);
  });
});
