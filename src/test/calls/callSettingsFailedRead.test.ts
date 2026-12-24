/**
 * The call settings are read, merged and written back whole (LiveKit, Agora,
 * the platform's call switches, a workspace's own, the routing policy). A
 * read that failed is not "nothing is stored":
 *
 *   - a save whose read fails writes nothing and says so;
 *   - an ordinary read that fails answers with the last settings read, else
 *     the defaults, and never keeps them: the next request reads again;
 *   - a workspace that turned calls off is never taken as "on".
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Stored = Record<string, unknown>;
const db = vi.hoisted(() => ({
  runtime: new Map<string, Record<string, unknown>>(),
  workspace: new Map<string, Record<string, unknown>>(),
  failReads: 0,
  reads: 0,
}));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      const where: Record<string, string> = {};
      const query = {
        select: () => query,
        eq: (column: string, value: string) => { where[column] = value; return query; },
        // role_permissions: what the platform grants the role.
        or: async () => {
          if (db.failReads > 0) {
            db.failReads -= 1;
            return { data: null, error: { message: 'canceling statement due to statement timeout' } };
          }
          return { data: [{ permission_key: 'can_start_audio_call', granted: true, workspace_id: null }], error: null };
        },
        maybeSingle: async () => {
          db.reads += 1;
          if (db.failReads > 0) {
            db.failReads -= 1;
            return { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } };
          }
          if (table === 'app_runtime_config') {
            const value = db.runtime.get(where.key);
            return { data: value ? { value: structuredClone(value) } : null, error: null };
          }
          const config = db.workspace.get(where.workspace_id);
          return { data: config ? { config: structuredClone(config), enabled: true } : null, error: null };
        },
        upsert: async (row: { key?: string; value?: Stored; workspace_id?: string; config?: Stored }) => {
          if (row.key) db.runtime.set(row.key, structuredClone(row.value!));
          else db.workspace.set(row.workspace_id!, structuredClone(row.config!));
          return { error: null };
        },
      };
      return query;
    },
  }),
}));

const config = {} as never;
const WS = '11111111-1111-4111-8111-111111111111';

const LIVEKIT = {
  enabled: true, api_key: 'key', api_secret: 'secret', rtc_url: 'wss://rtc.example.test', ws_url: 'wss://rt.example.test',
  egress_enabled: true, egress_url: null, region: 'eu', webhook_secret: 'hook', turn_domain: 'turn.example.test',
  recording_storage: {
    vendor: 's3', bucket: 'b', region: 'r', endpoint: null, force_path_style: false, access_key: 'ak', secret_key: 'sk',
  },
};
const AGORA = {
  enabled: true, app_id: 'app', app_certificate: 'cert', token_secret: 'ts', region: 'EU', webhook_url: null,
  recording_config: { enabled: true, storage_vendor: 'v', storage_bucket: 'b' },
};
const CONTROL_PLANE = { enabled: true, max_participants: 4, retention_default_days: 365, call_recording_enabled_global: true };
const ROUTING = { owner_fallback_enabled: true, owner_fallback_for_video: false, general_pool_enabled: false, last_agent_routing_enabled: false };
const WORKSPACE = { voice_calls_enabled: false, visitor_initiated_audio_enabled: false, call_recording_enabled: true, allow_recording: true };

beforeEach(() => {
  // Each test starts with no settings read yet.
  vi.resetModules();
  db.runtime.clear();
  db.workspace.clear();
  db.failReads = 0;
  db.reads = 0;
  db.runtime.set('call_livekit_config', LIVEKIT);
  db.runtime.set('call_agora_config', AGORA);
  db.runtime.set('call_control_plane', CONTROL_PLANE);
  db.runtime.set('global_advanced_routing', ROUTING);
  db.runtime.set('call_rtc_endpoints', { rtc_url: 'wss://livekit.example.test', ws_url: 'wss://rt.example.test' });
  db.workspace.set(WS, WORKSPACE);
});

const load = {
  livekit: () => import('../../../server/services/calls/livekitConfig.js'),
  agora: () => import('../../../server/services/calls/agoraConfig.js'),
  plane: () => import('../../../server/services/calls/controlPlane.js'),
  routing: () => import('../../../server/services/calls/globalAdvancedRouting.js'),
  rtc: () => import('../../../server/services/calls/rtcResolver.js'),
};

describe('a save whose read fails writes nothing', () => {
  it.each([
    ['LiveKit', 'call_livekit_config', LIVEKIT, async () => (await load.livekit()).saveLiveKitConfig(config, { region: 'us' })],
    ['Agora', 'call_agora_config', AGORA, async () => (await load.agora()).saveAgoraConfig(config, { region: 'US' })],
    ['the platform call switches', 'call_control_plane', CONTROL_PLANE, async () => (await load.plane()).saveCallControlPlane(config, { max_participants: 6 })],
    ['the routing policy', 'global_advanced_routing', ROUTING, async () => (await load.routing()).saveGlobalAdvancedRouting(config, { owner_fallback_for_audio: false })],
  ])('%s', async (_name, key, before, save) => {
    db.failReads = 1;
    await expect(save()).rejects.toThrow(/statement timeout/);
    expect(db.runtime.get(key)).toEqual(before);
  });

  it("a workspace's own call settings", async () => {
    const { saveWorkspaceCallOverrides } = await load.plane();
    db.failReads = 1;
    await expect(saveWorkspaceCallOverrides(config, WS, { default_video_quality: 'high' })).rejects.toThrow(/statement timeout/);
    expect(db.workspace.get(WS)).toEqual(WORKSPACE);
  });

  it('a save changes its own field only, from what is stored now', async () => {
    const { saveLiveKitConfig } = await load.livekit();
    await saveLiveKitConfig(config, { region: 'us' });
    expect(db.runtime.get('call_livekit_config')).toEqual({ ...LIVEKIT, region: 'us' });

    // The routing policy too: another process changed it since it was read here.
    const routing = await load.routing();
    await routing.loadGlobalAdvancedRouting(config);
    db.runtime.set('global_advanced_routing', { ...ROUTING, owner_fallback_for_chat: false });
    const saved = await routing.saveGlobalAdvancedRouting(config, { owner_fallback_for_audio: false });
    expect(saved).toEqual({
      owner_fallback_enabled: true, owner_fallback_for_chat: false, owner_fallback_for_audio: false,
      owner_fallback_for_video: false, general_pool_enabled: false, last_agent_routing_enabled: false,
    });
  });
});

describe('an ordinary read that fails', () => {
  it.each([
    ['LiveKit', async (force: boolean) => { const v = await (await load.livekit()).loadLiveKitConfig(config, force); return [v.enabled, v.api_key]; }, [true, 'key'], [false, null]],
    ['Agora', async (force: boolean) => { const v = await (await load.agora()).loadAgoraConfig(config, force); return [v.enabled, v.app_id]; }, [true, 'app'], [false, null]],
    ['the platform call switches', async (force: boolean) => { const v = await (await load.plane()).loadCallControlPlane(config, force); return [v.enabled, v.retention_default_days]; }, [true, 365], [false, 30]],
  ])('%s: the last settings read are kept; without any, the defaults for that request only', async (_name, read, stored, defaults) => {
    db.failReads = 1;
    expect(await read(false)).toEqual(defaults);
    // Not kept: the database is back, and so are the settings.
    expect(await read(false)).toEqual(stored);
    // A later failure keeps what was read, and so do the reads after it.
    db.failReads = 1;
    expect(await read(true)).toEqual(stored);
    expect(await read(false)).toEqual(stored);
  });

  it('the routing policy: the defaults for that request only', async () => {
    const { loadGlobalAdvancedRouting } = await load.routing();
    db.failReads = 1;
    expect((await loadGlobalAdvancedRouting(config)).general_pool_enabled).toBe(true);
    expect((await loadGlobalAdvancedRouting(config)).general_pool_enabled).toBe(false);
  });

  it('the RTC endpoints: not kept as "none configured"', async () => {
    const { getCallNetworkBundle } = await load.rtc();
    db.failReads = 1;
    expect((await getCallNetworkBundle(config)).ws_url).toBeNull();
    expect((await getCallNetworkBundle(config)).ws_url).toBe('wss://rt.example.test');
  });

  it('an administrator asking for the stored settings is told, not shown the defaults', async () => {
    const strict = { strict: true } as const;
    for (const read of [
      async () => (await load.livekit()).loadLiveKitConfig(config, true, strict),
      async () => (await load.agora()).loadAgoraConfig(config, true, strict),
      async () => (await load.plane()).loadCallControlPlane(config, true, strict),
      async () => (await load.routing()).loadGlobalAdvancedRouting(config, strict),
    ]) {
      await read();
      db.failReads = 1;
      await expect(read()).rejects.toThrow(/statement timeout/);
    }
  });

  it('the role permissions: denied for that request only', async () => {
    const { resolveRolePermissions } = await import('../../../server/services/calls/permissions.js');
    db.failReads = 1;
    expect((await resolveRolePermissions(config, WS, 'agent')).can_start_audio_call).toBe(false);
    expect((await resolveRolePermissions(config, WS, 'agent')).can_start_audio_call).toBe(true);
  });

  it("a workspace's switches that could not be read are never taken as on", async () => {
    const { loadEffectiveCallChannels, loadWorkspaceCallOverrides } = await load.plane();
    expect((await loadEffectiveCallChannels(config, WS)).voice_enabled).toBe(false);
    db.failReads = 1;
    await expect(loadEffectiveCallChannels(config, WS)).rejects.toThrow(/statement timeout/);
    db.failReads = 1;
    await expect(loadWorkspaceCallOverrides(config, WS)).rejects.toThrow(/statement timeout/);
  });
});
