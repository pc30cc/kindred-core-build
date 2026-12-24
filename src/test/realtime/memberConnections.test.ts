/**
 * After a member's rights changed, their open realtime connections are closed
 * (services/realtime/memberConnections.ts): once per cluster, with a code that
 * tells the client to come back for new tokens, and never throwing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const cfg = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('../../../server/services/realtime/store.js', () => ({
  loadRealtimeConfig: async () => { if (cfg.value.broken) throw new Error('unreadable'); return cfg.value; },
}));

const { disconnectMember } = await import('../../../server/services/realtime/memberConnections.js');
const config = {} as never;

const sent: Array<{ url: string; body: { method: string; params: { user: string; disconnect: { code: number } } } }> = [];
let down: string[] = [];

beforeEach(() => {
  sent.length = 0;
  down = [];
  cfg.value = {
    vendor: 'centrifugo', enabled: true,
    centrifugo: {
      ws_url: 'wss://rt.test/ws', api_url: 'http://one.test/api', api_key: 'k', token_hmac_secret: 's',
      nodes: [{ id: 'two', enabled: true, api_url: 'http://two.test/api', ws_url: 'wss://two.test/ws' }],
    },
  };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: { body: string }) => {
    if (down.includes(url)) throw new Error('refused');
    sent.push({ url, body: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({ result: {} }) };
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe('disconnectMember', () => {
  it('closes the member\'s connections once, a "Login as user" one included, with a code that asks the client back', async () => {
    expect(await disconnectMember(config, 'u1')).toBe(true);
    expect(sent.map((s) => [s.body.method, s.body.params.user])).toEqual([['disconnect', 'op_u1'], ['disconnect', 'view_u1']]);
    const { code } = sent[0].body.params.disconnect;
    expect(code >= 4000 && code < 4500).toBe(true);
  });

  it('asks another node when the first does not answer', async () => {
    down = ['http://one.test/api'];
    expect(await disconnectMember(config, 'u1')).toBe(true);
    expect(new Set(sent.map((s) => s.url))).toEqual(new Set(['http://two.test/api']));
  });

  it('still closes a connection opened just before the platform was saved onto polling', async () => {
    cfg.value = { ...cfg.value, vendor: 'polling_builtin', saved_at: Date.now() - 60_000 };
    expect(await disconnectMember(config, 'u1')).toBe(true);
    expect(sent).toHaveLength(2);
  });

  it('sends nothing on another transport, and never throws', async () => {
    cfg.value = { ...cfg.value, vendor: 'polling_builtin' };
    expect(await disconnectMember(config, 'u1')).toBe(false);
    // Saved long ago: no socket from before is left.
    cfg.value = { ...cfg.value, saved_at: Date.now() - 3 * 60 * 60_000 };
    expect(await disconnectMember(config, 'u1')).toBe(false);
    cfg.value = { broken: true };
    expect(await disconnectMember(config, 'u1')).toBe(false);
    expect(sent).toHaveLength(0);
  });
});
