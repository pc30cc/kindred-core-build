// @vitest-environment node
/**
 * The relay abroad (server/services/calls/foreignRelay.ts): who is handed
 * Cloudflare's TURN and when, that one token carries one transport, and that
 * nothing of it (the key, the order) reaches a client. The settings, the
 * token builder and the choice run for real; Cloudflare is `fetch`, our own
 * relay a TCP port on this machine.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import net from 'node:net';
import express, { type Request } from 'express';
import request from 'supertest';

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  rows: new Map<string, unknown>(),
  calls: new Map<string, Record<string, unknown>>(),
  joined: [] as Array<Record<string, unknown>>,
  audit: [] as Array<Record<string, unknown>>,
  closed: [] as string[],
}));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      const where: Record<string, unknown> = {};
      let ids: string[] = [];
      const found = () => table === 'call_sessions'
        ? [...h.calls.values()].filter((c) => ids.includes(c.id as string))
        : h.joined.filter((p) => Object.entries(where).every(([k, v]) => p[k] === v));
      const b = {
        select: () => b,
        not: () => b,
        eq: (col: string, v: unknown) => { where[col] = v; return b; },
        in: (_c: string, v: string[]) => { ids = v; return b; },
        limit: async () => ({ data: found(), error: null }),
        maybeSingle: async () => {
          if (table === 'call_sessions') return { data: h.calls.get(where.id as string) ?? null, error: null };
          const value = h.rows.get(where.key as string);
          return { data: value ? { value: structuredClone(value) } : null, error: null };
        },
        upsert: async (p: { key: string; value: unknown }) => { h.rows.set(p.key, structuredClone(p.value)); return { error: null }; },
        insert: async (p: Row) => { h.audit.push(p); return { error: null }; },
        then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: found(), error: null }).then(ok),
      };
      return b;
    },
  }),
}));
vi.mock('../../../server/services/calls/providerResolver.js', () => ({
  resolveCallProvider: () => ({ createParticipantToken: async (_c: unknown, i: { participantId: string }) => ({ token: `lk-${i.participantId}`, expiresAt: 1 }),
    closeRoom: async (_c: unknown, room: string) => { h.closed.push(room); },
  }),
}));

const { getForeignRelayView, invalidateRtcCache, saveRtcEndpoints } = await import('../../../server/services/calls/rtcResolver.js');
const { buildTokenNetworkBundle } = await import('../../../server/services/calls/participantToken.js');
const { resetForeignRelayState, revokeEndedPairs } = await import('../../../server/services/calls/foreignRelay.js');
const { callCheckLinkValid, callCheckRouter, resetCallCheckLimits, signCallCheck } = await import('../../../server/routes/callCheck.js');
const { resetTrustedProxyCache } = await import('../../../server/utils/clientIp.js');

const KEY = 'cf-key-id-0001';
const TOKEN = 'k1-cloudflare-secret-never-shown';
const MEMBER = '0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e';
const OTHER = '2d3e4f5a-6b7c-4d8e-8f9a-1b2c3d4e5f6a';
const config = { pluginSecretsMasterKey: 'b'.repeat(64) } as never;

let relay: net.Server;
let port = 0;
let cloudflare: ReturnType<typeof vi.fn>;
let minted = 0;

const from = (country: string, ip = '5.200.1.1') => ({
  headers: { 'cf-connecting-ip': ip, 'cf-ipcountry': country, 'x-forwarded-for': `${ip}, 173.245.48.10` },
  socket: { remoteAddress: '10.0.1.5' },
}) as unknown as Request;

function store(turn: Row = {}, extra: Row = {}) {
  h.rows.set('call_rtc_endpoints', {
    rtc_url: 'wss://livekit.example.test', ws_url: 'wss://rt.example.test', ice_policy: 'all',
    turn: {
      urls: [`turn:127.0.0.1:${port}?transport=udp`, `turn:127.0.0.1:${port}?transport=tcp`],
      username: 'u', credential: 'p', static_secret_present: false, countries: ['IR'], relay_only: true, ...turn,
    },
    ...extra,
  });
  invalidateRtcCache();
}

const turnOn = (order?: string[]) => saveRtcEndpoints(config, {
  foreign_relay: { enabled: true, key_id: KEY, api_token: TOKEN, ...(order ? { order: order as never } : {}) },
});
const token = (callId: string, req: Request = from('IR'), member: string | null = MEMBER) =>
  buildTokenNetworkBundle(config, callId, 600, req, member);
const visitorToken = (callId: string, visitor: string | null, ip = '5.200.1.1') =>
  buildTokenNetworkBundle(config, callId, 600, from('IR', ip), null, visitor);
const mints = () => cloudflare.mock.calls.filter(([url]) => String(url).endsWith('generate-ice-servers')).length;

beforeEach(async () => {
  process.env.PLATFORM_SIGNING_SECRET = 's'.repeat(40);
  h.rows.clear(); h.calls.clear(); h.joined.length = 0; h.audit.length = 0;
  resetForeignRelayState();
  resetCallCheckLimits();
  h.closed.length = 0;
  resetTrustedProxyCache();
  minted = 0;
  cloudflare = vi.fn(async (url: string) => String(url).endsWith('/revoke')
    ? new Response(null, { status: 204 })
    : new Response(JSON.stringify({ iceServers: [
      { urls: ['stun:stun.cloudflare.com:3478'] },
      { urls: ['turn:turn.cloudflare.com:3478?transport=udp'], username: `cf-user-${++minted}`, credential: `cf-pass-${minted}` },
    ] }), { status: 201 }));
  vi.stubGlobal('fetch', cloudflare);
  relay = net.createServer((s) => s.destroy());
  await new Promise<void>((done) => relay.listen(0, '127.0.0.1', done));
  port = (relay.address() as net.AddressInfo).port;
  store();
});
afterEach(async () => {
  vi.unstubAllGlobals();
  resetForeignRelayState();
  if (relay.listening) await new Promise((done) => relay.close(done));
});

describe('which relay a caller gets', () => {
  it('is our own while the relay abroad is off, and Cloudflare is never asked', async () => {
    await saveRtcEndpoints(config, { foreign_relay: { key_id: KEY, api_token: TOKEN } });
    const { turn } = await token('call-1');
    expect(turn.urls[0]).toContain('127.0.0.1');
    expect(cloudflare).not.toHaveBeenCalled();
  });

  it('is our own while it answers', async () => {
    await turnOn();
    expect((await token('call-1')).turn.urls[0]).toContain('127.0.0.1');
    expect(cloudflare).not.toHaveBeenCalled();
  });

  it('is Cloudflare over TLS when ours is down, relay-only kept', async () => {
    await turnOn();
    await new Promise((done) => relay.close(done));
    const { turn, network, withheld } = await token('call-1');
    expect(turn.urls).toEqual(['turns:turn.cloudflare.com:443?transport=tcp', 'turns:turn.cloudflare.com:5349?transport=tcp']);
    expect([turn.username, turn.credential]).toEqual(['cf-user-1', 'cf-pass-1']);
    expect(network.ice_policy).toBe('relay');
    expect(withheld).toBe(false);
  });

  it('works with no relay of our own at all', async () => {
    store({ urls: [] });
    await turnOn();
    expect((await token('call-1')).turn.urls[0]).toContain('turns:turn.cloudflare.com');
  });

  it.each(['cf-udp', 'cf-tls', 'cf-tcp'])('never mixes transports in one token (%s)', async (route) => {
    await turnOn([route, 'own']);
    const kinds = new Set((await token('call-1')).turn.urls.map((u) => `${u.split(':')[0]}/${u.split('transport=')[1]}`));
    expect([...kinds]).toEqual([{ 'cf-udp': 'turn/udp', 'cf-tls': 'turns/tcp', 'cf-tcp': 'turn/tcp' }[route]]);
  });

  it('is nothing for a caller outside the countries, or with no country list', async () => {
    await turnOn(['cf-tls']);
    expect((await token('call-1', from('TR'))).turn.urls).toEqual([]);
    store({ countries: [] }, { foreign_relay: (h.rows.get('call_rtc_endpoints') as Row).foreign_relay });
    expect((await token('call-2')).turn.urls[0]).toContain('127.0.0.1');
    expect(cloudflare).not.toHaveBeenCalled();
  });

  it('falls back to ours when Cloudflare refuses, and leaves it alone for a while', async () => {
    cloudflare.mockImplementation(async () => new Response('no', { status: 500 }));
    await turnOn(['cf-tls', 'cf-udp', 'own']);
    expect((await token('call-1')).turn.urls[0]).toContain('127.0.0.1');
    await token('call-2');
    expect(mints()).toBe(1);
  });

  it('gives one call one pair, however often its token is asked for', async () => {
    await turnOn(['cf-tls']);
    const a = await token('call-1');
    const b = await token('call-1');
    expect(b.turn).toEqual(a.turn);
    expect(mints()).toBe(1);
  });
});

describe('a call that did not work', () => {
  const PEER = '1c2d3e4f-5a6b-4c7d-9e8f-0a1b2c3d4e5f';
  const between = (a: string, b: string) => ({ metadata: { team_call: { caller_user_id: a, callee_user_id: b } } });
  /** Over 5 s ago after `seconds` of talking; its token was made before it was answered. */
  const ended = (id: string, seconds: number, over: Row = {}) => h.calls.set(id, {
    id, state: 'ended', connected_at: new Date(Date.now() - seconds * 1000 - 5_000).toISOString(),
    ended_at: new Date(Date.now() - 5_000).toISOString(), ...between(MEMBER, PEER), ...over,
  });
  const placed = (id: string, over: Row = {}) => h.calls.set(id, { id, state: 'connecting', ...between(MEMBER, PEER), ...over });
  const joined = (call: string, over: Row = {}) => h.joined.push({ call_session_id: call, participant_id: MEMBER, participant_type: 'internal', ...over });
  /** The token as made a while ago, so that the caller had time to join. */
  const earlier = async (make: () => Promise<unknown>) => {
    vi.useFakeTimers({ now: Date.now() - 100_000, toFake: ['Date'] });
    try { await make(); } finally { vi.useRealTimers(); }
  };

  it('sends the redial the next way, and the one after that the way after', async () => {
    await turnOn();
    await token('call-1');
    ended('call-1', 10); joined('call-1');
    placed('call-2', between(PEER, MEMBER)); // whichever of the two dials
    expect((await token('call-2')).turn.urls[0]).toContain('turns:turn.cloudflare.com');
    ended('call-2', 10); joined('call-2');
    placed('call-3');
    expect((await token('call-3')).turn.urls[0]).toBe('turn:turn.cloudflare.com:3478?transport=udp');
  });

  it('does not take a short call with someone else for a redial', async () => {
    await turnOn();
    await earlier(() => token('call-1'));
    ended('call-1', 10); joined('call-1');
    placed('call-2', between(MEMBER, OTHER));
    expect((await token('call-2')).turn.urls[0]).toContain('127.0.0.1');
    // An operator between two visitors: neither call names a conversation.
    await earlier(() => token('call-3'));
    ended('call-3', 10, { metadata: {}, context_id: null }); joined('call-3');
    placed('call-4', { metadata: {}, context_id: null });
    expect((await token('call-4')).turn.urls[0]).toContain('127.0.0.1');
  });

  it('keeps the way that worked', async () => {
    await turnOn();
    await earlier(() => token('call-1'));
    ended('call-1', 90); joined('call-1');
    placed('call-2');
    expect((await token('call-2')).turn.urls[0]).toContain('127.0.0.1');
  });

  it('counts a call its member never got into, whoever is next', async () => {
    await turnOn();
    await earlier(() => token('call-1'));
    ended('call-1', 90);
    placed('call-2', between(MEMBER, OTHER));
    expect((await token('call-2')).turn.urls[0]).toContain('cloudflare');
  });

  it('says nothing when nobody answered', async () => {
    await turnOn();
    await earlier(() => token('call-1'));
    ended('call-1', 10, { connected_at: null });
    placed('call-2');
    expect((await token('call-2')).turn.urls[0]).toContain('127.0.0.1');
  });

  it('counts a visitor who never arrived, but not one who gave up at once', async () => {
    await turnOn();
    await earlier(() => visitorToken('call-1', 'v1'));
    ended('call-1', 0, { connected_at: null });
    expect((await visitorToken('call-2', 'v1')).turn.urls[0]).toContain('cloudflare');
    await visitorToken('call-3', 'v2');
    ended('call-3', 0, { connected_at: null });
    expect((await visitorToken('call-4', 'v2')).turn.urls[0]).toContain('127.0.0.1');
  });

  it('is one visitor\'s own, not that of everyone behind their address', async () => {
    await turnOn();
    await visitorToken('call-1', 'v1');
    ended('call-1', 10);
    expect((await visitorToken('call-2', 'v2')).turn.urls[0]).toContain('127.0.0.1');
    expect((await visitorToken('call-3', 'v1', '5.200.9.9')).turn.urls[0]).toContain('cloudflare');
  });

  it('goes by the address for a visitor nobody can name', async () => {
    await turnOn();
    await visitorToken('call-1', null);
    ended('call-1', 10);
    expect((await visitorToken('call-2', null, '5.200.9.9')).turn.urls[0]).toContain('127.0.0.1');
    expect((await visitorToken('call-3', null)).turn.urls[0]).toContain('cloudflare');
  });
});

it('takes a pair back once its call is over, and only then', async () => {
  await turnOn(['cf-tls']);
  await token('call-1');
  h.calls.set('call-1', { id: 'call-1', state: 'active' });
  expect(await revokeEndedPairs(config)).toBe(0);
  h.calls.set('call-1', { id: 'call-1', state: 'missed' });
  expect(await revokeEndedPairs(config)).toBe(1);
  expect(String(cloudflare.mock.calls.at(-1)![0])).toContain(`/${KEY}/credentials/cf-user-1/revoke`);
  expect(await revokeEndedPairs(config)).toBe(0);
});

describe('the settings', () => {
  it('store the secret encrypted and show only its fingerprint', async () => {
    const { changed_fields } = await turnOn();
    expect(changed_fields).toEqual(['foreign_relay.enabled', 'foreign_relay.key_id', 'foreign_relay.api_token']);
    expect(JSON.stringify([...h.rows.values()])).not.toContain(TOKEN);
    const view = await getForeignRelayView(config);
    expect(view).toMatchObject({ enabled: true, key_id: KEY, api_token_present: true });
    expect(view.api_token_fingerprint).toMatch(/^[0-9a-f]{12}$/);
    expect(JSON.stringify(view)).not.toContain(TOKEN);
  });

  it('survive a save of something else, and leave the rest of the row alone', async () => {
    await turnOn();
    await saveRtcEndpoints(config, { turn: { relay_only: false } });
    expect((await getForeignRelayView(config)).enabled).toBe(true);
    await saveRtcEndpoints(config, { foreign_relay: { enabled: false } });
    expect(h.rows.get('call_rtc_endpoints')).toMatchObject({ ws_url: 'wss://rt.example.test', turn: { countries: ['IR'], credential: 'p' } });
  });

  it('cannot be turned on without a key, nor a secret stored without the master key', async () => {
    await expect(saveRtcEndpoints(config, { foreign_relay: { enabled: true } })).rejects.toThrow(/key ID and secret/);
    await expect(saveRtcEndpoints({} as never, { foreign_relay: { api_token: TOKEN } })).rejects.toThrow(/PLUGIN_SECRETS_MASTER_KEY/);
  });

  it('never reach a token', async () => {
    await turnOn(['cf-tls']);
    const answer = JSON.stringify(await token('call-1'));
    for (const secret of [TOKEN, KEY, 'foreign_relay', 'order', 'api_token']) expect(answer).not.toContain(secret);
  });
});

describe('the call check', () => {
  const app = express().use(express.json())
    .use((req, _res, next) => { (req as unknown as { serverConfig: unknown }).serverConfig = config; next(); })
    .use('/api/call-check', callCheckRouter);
  const post = (path: string, body: object) => request(app).post(`/api/call-check/${path}`).send(body);

  it('opens only with a link that is signed and in date', async () => {
    const { token: t } = signCallCheck();
    expect(callCheckLinkValid(t)).toBe(true);
    const later = (Date.now() + 9e9).toString(36);
    for (const bad of [undefined, '', 'x', `${later}.${t.split('.')[1]}`, `${t}x.y`]) expect(callCheckLinkValid(bad)).toBe(false);
    vi.useFakeTimers({ now: Date.now() + 49 * 3_600_000, toFake: ['Date'] });
    expect(callCheckLinkValid(t)).toBe(false);
    vi.useRealTimers();
    expect((await post('start', { route: 'direct' })).status).toBe(403);
  });

  it('tries Cloudflare before it is turned on, one route at a time, for an hour', async () => {
    await saveRtcEndpoints(config, { foreign_relay: { key_id: KEY, api_token: TOKEN } });
    const { token: t } = signCallCheck();
    expect((await post('routes', { t })).body.routes).toEqual(['direct', 'own', 'cf-udp', 'cf-tls', 'cf-tcp']);
    const res = await post('start', { t, route: 'cf-tls' });
    expect(res.body).toMatchObject({ ws_url: 'wss://rt.example.test', ice_policy: 'relay', turn: { username: 'cf-user-1' } });
    expect(res.body.turn.urls.every((u: string) => u.startsWith('turns:'))).toBe(true);
    expect(JSON.parse(String((cloudflare.mock.calls[0] as unknown[])[1] && (cloudflare.mock.calls[0][1] as { body: string }).body))).toEqual({ ttl: 3600 });
    expect(JSON.stringify(res.body)).not.toContain(TOKEN);
    expect((await post('start', { t, route: 'direct' })).body).toMatchObject({ ice_policy: 'all', turn: { urls: [] } });
  });

  it('offers only what there is, and records a report', async () => {
    const { token: t } = signCallCheck();
    expect((await post('routes', { t })).body.routes).toEqual(['direct', 'own']);
    expect((await post('start', { t, route: 'cf-tls' })).status).toBe(503);
    const result = { route: 'own', ok: true, seconds: 40, connect_ms: 900, longest_gap_ms: 500, video_bytes: 9e5, audio_bytes: 9e4, reconnects: 0, transport: 'relay/tcp', error: null };
    expect((await post('report', { t, network: 'mci', results: [result] })).status).toBe(200);
    expect(h.audit[0]).toMatchObject({ action: 'call_check.report', new_value: { network: 'mci', results: [result] } });
    expect((await post('report', { t, network: 'mci', results: [] })).status).toBe(400);
  });

  it('is bounded per link, closes its rooms, and cannot stop real calls', async () => {
    await saveRtcEndpoints(config, { foreign_relay: { key_id: KEY, api_token: TOKEN, enabled: true, order: ['cf-tls'] } });
    const { token: t } = signCallCheck();
    cloudflare.mockImplementationOnce(async () => new Response('no', { status: 500 }));
    expect((await post('start', { t, route: 'cf-tls' })).status).toBe(503);
    expect((await token('call-1')).turn.urls[0]).toContain('cloudflare');

    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const { body } = await post('start', { t, route: 'direct' });
    vi.advanceTimersByTime(3 * 60_000);
    vi.useRealTimers();
    expect(h.closed).toEqual([`call_check_${body.id}`]);

    for (let i = 2; i < 40; i += 1) await post('start', { t, route: 'direct' });
    expect((await post('start', { t, route: 'direct' })).status).toBe(429);
  });

  it('gives one link one share of our own relay, for an hour', async () => {
    store({ username: null, credential: null, shared_secret: 'relay-shared-secret', static_secret_present: true });
    const { token: t } = signCallCheck();
    const [a, b] = [await post('start', { t, route: 'own' }), await post('start', { t, route: 'own' })];
    const [expiry, holder] = a.body.turn.username.split(':');
    expect(b.body.turn.username.split(':')[1]).toBe(holder);
    expect(Number(expiry) - Date.now() / 1000).toBeLessThanOrEqual(3600);
  });
});
