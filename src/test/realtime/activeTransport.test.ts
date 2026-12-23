/**
 * One transport at a time: the Super Admin's lock and the failover engine move
 * the server's publisher and what /connect and /operator-connect hand out
 * together, so a client is never left on a socket nothing is published to.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const db: Record<string, Record<string, unknown> | null> = {};

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      let key = table;
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => { if (c === 'key') key = String(v); return q; },
        maybeSingle: async () => ({ data: db[key] ?? null, error: null }),
      };
      return q;
    },
  }),
}));

const { resolveActiveTransport } = await import('../../../server/services/realtime/activeTransport.js');
const { resolvePublisher, invalidatePublisherCache } = await import('../../../server/services/realtime/resolvePublisher.js');
const { invalidateControlPlaneCache } = await import('../../../server/services/realtime/controlPlane.js');
const { __resetFailoverStateCacheForTests } = await import('../../../server/services/realtime/failoverState.js');
const { invalidateRealtimeCache } = await import('../../../server/services/realtime/store.js');

const config = { supabaseAnonKey: '' } as never;
const published: string[] = [];

const lock = (provider: string | null) => { db.realtime_control_plane = { value: { realtime_provider_lock: provider } }; };

beforeEach(async () => {
  for (const k of Object.keys(db)) delete db[k];
  published.length = 0;
  db.default_realtime_provider = {
    value: {
      provider_name: 'centrifugo',
      config: {
        enabled: true,
        fallback_policy: 'lenient',
        centrifugo: { ws_url: 'wss://rt.test/ws', api_url: 'http://rt.test/api', api_key: 'k', token_hmac_secret: 's' },
      },
    },
  };
  invalidateControlPlaneCache();
  __resetFailoverStateCacheForTests();
  invalidateRealtimeCache();
  await vi.dynamicImportSettled();
  invalidatePublisherCache();
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body);
    if (body.method === 'publish') published.push(body.params.channel);
    return { ok: true, status: 200, json: async () => ({ result: {} }) };
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe('the transport in use', () => {
  it('is the configured vendor while nothing moved it', async () => {
    expect((await resolveActiveTransport(config)).effective_vendor).toBe('centrifugo');
    expect((await resolvePublisher(config, 'ws1')).vendor).toBe('centrifugo');
  });

  it('is polling for clients and server alike under a lock, with a healthy Centrifugo', async () => {
    lock('polling_builtin');
    const active = await resolveActiveTransport(config);
    expect(active.effective_vendor).toBe('polling_builtin');
    expect(active.capabilities.supportsRealtime).toBe(false);
    expect((await resolvePublisher(config, 'ws1')).vendor).toBe('noop');
  });

  it('follows the failover engine, and the lock before it', async () => {
    db.realtime_failover_state = { effective_provider: 'polling_builtin' };
    expect((await resolveActiveTransport(config)).effective_vendor).toBe('polling_builtin');
    invalidateControlPlaneCache();
    lock('centrifugo');
    expect((await resolveActiveTransport(config)).effective_vendor).toBe('centrifugo');
  });

  it('is polling when the chosen Supabase Realtime is not part of this install', async () => {
    lock('supabase_realtime');
    expect((await resolveActiveTransport(config)).effective_vendor).toBe('polling_builtin');
    expect((await resolvePublisher(config, 'ws1')).vendor).toBe('noop');
  });

  it('still reaches the sockets opened before the switch', async () => {
    lock('polling_builtin');
    const publisher = await resolvePublisher(config, 'ws1');
    const result = await publisher.publish('ws:ws1:inbox', { type: 'x' } as never);
    expect(result.ok).toBe(false);
    await vi.waitFor(() => expect(published).toEqual(['ws:ws1:inbox']));
  });
});
