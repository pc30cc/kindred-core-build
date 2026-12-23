/**
 * The shipped loader.js and the socket that says a visitor is on the page.
 *
 * While it is subscribed the page sends no heartbeat, so a socket whose
 * network went away (which closes nothing) must not pass for a live one: when
 * the server's pings stop, the socket is given up, the heartbeat is back in
 * charge and a new socket is negotiated.
 *
 * It lives on tokens that end, each at a time of the server's clock: they are
 * renewed over the socket, the session token (which asks for the others)
 * among them, once per lifetime whatever the device's own clock says. A
 * request that got no answer is asked again; a server that says no is not.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const LOADER_SRC = readFileSync(resolve(process.cwd(), 'public/widget/loader.js'), 'utf8');
type Win = Record<string, unknown>;
const win = () => window as unknown as Win;
type Frame = Record<string, unknown> & { id?: number; connect?: unknown; subscribe?: unknown };

/** A socket that answers like the server, and closes only when the test says so. */
class FakeSocket {
  static all: FakeSocket[] = [];
  static ping: number | undefined = 25;
  readyState = 0;
  frames: Frame[] = [];
  onopen?: () => void;
  onmessage?: (ev: { data: string }) => void;
  onclose?: (ev: { code: number }) => void;
  constructor() {
    FakeSocket.all.push(this);
    setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 10);
  }
  push(frame: Record<string, unknown>) { this.onmessage?.({ data: JSON.stringify(frame) }); }
  send(s: string) {
    const f = JSON.parse(s) as Frame;
    this.frames.push(f);
    if (!f.id) return;
    const body = f.connect ? { connect: { client: 'c1', ...(FakeSocket.ping ? { ping: FakeSocket.ping, pong: true } : {}) } } : { subscribe: {} };
    setTimeout(() => this.push({ id: f.id, ...body }), 5);
  }
  close() { if (this.readyState < 2) this.readyState = 2; }
  closed() { this.readyState = 3; this.onclose?.({ code: 1006 }); }
}
const sockets = () => FakeSocket.all;
const last = () => sockets()[sockets().length - 1];

function response(payload: unknown, status = 200) {
  return {
    ok: status < 300, status,
    json: () => Promise.resolve(payload),
    text: () => Promise.resolve(JSON.stringify(payload)),
    headers: { get: () => null },
  };
}

let fetchMock: ReturnType<typeof vi.fn>;
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const heartbeats = () => fetchMock.mock.calls.filter((c) => String(c[0]).includes('/api/widget/action')).length;
const owns = () => (win().__gs_visitor_presence as { owns: () => boolean }).owns();

/** How far the device's clock is ahead of the server's. */
let ahead = 0;
const serverNow = () => Date.now() - ahead;
const signed = (minutes: number) => {
  const iat = Math.floor(serverNow() / 1000);
  return `wss_${btoa(JSON.stringify({ w: 'ws-test', iat, exp: iat + minutes * 60 })).replace(/=+$/, '')}.sig`;
};
const ended = (token: string) => (JSON.parse(atob(token.slice(4).split('.')[0])) as { exp: number }).exp * 1000 < serverNow();
type Answer = { status: number; body?: unknown } | 'network';

/** `presence`: the answers of /visitor-presence, in order, before the usual one. */
async function boot(opts: { leaseMinutes?: number; presence?: Answer[]; renewSession?: () => Answer | null } = {}) {
  document.head.innerHTML = '';
  document.body.innerHTML = '';
  for (const k of Object.keys(win())) if (k.startsWith('__gs')) delete win()[k];
  const el = document.createElement('script');
  el.setAttribute('src', 'https://app.test/widget/loader.js');
  document.head.appendChild(el);
  win().__gs_id = 'ws-test';
  win().__gs_api_base = 'https://api.test';
  win().WebSocket = FakeSocket;
  (globalThis as unknown as Win).WebSocket = FakeSocket;
  const answers = opts.presence ?? [];
  const answer = (a: Answer) => (a === 'network' ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(response(a.body ?? {}, a.status)));
  fetchMock = vi.fn((url: string, init?: { body?: string; headers?: Record<string, string> }) => {
    const u = String(url);
    if (u.includes('/api/widget/session/refresh')) {
      return answer(opts.renewSession?.() ?? { status: 200, body: { session_token: signed(15) } });
    }
    if (u.includes('/api/widget/boot')) {
      const again = calls('/api/widget/boot').length > 1 && opts.renewSession?.();
      return again ? answer(again) : Promise.resolve(response({
        session_token: signed(15), workspace_id: 'ws-test', availability: { state: 'online' }, protocol: 3,
        config: { enabled: true, features: { chat: true, visitorTracking: true }, primaryColor: '#123456', templateId: 'default' },
      }));
    }
    if (u.includes('/api/widget/track')) return Promise.resolve(response({ ok: true, session_id: 'sess-1' }));
    if (u.includes('/api/realtime/visitor-presence')) {
      const next = answers.shift();
      if (next) return answer(next);
      // The simple form carries the token in its body, the other in a header.
      const token = (JSON.parse(init!.body!) as { widget_token?: string }).widget_token ?? init!.headers!['X-Widget-Token'];
      if (ended(token)) return Promise.resolve(response({ error: 'Invalid widget session' }, 401));
      const leaseEnds = serverNow() + (opts.leaseMinutes ?? 30) * 60_000;
      return Promise.resolve(response({
        vendor: 'centrifugo', presence: true, ws_url: 'wss://rt.test', token: 't', channel: 'vp:1', sub_token: 's',
        expires_at: serverNow() + 30 * 60_000, presence_lease: `lease ${leaseEnds}`, lease_expires_at: leaseEnds,
      }));
    }
    return Promise.resolve(response({}));
  });
  win().fetch = fetchMock;
  new Function(LOADER_SRC).call(window);
  await tick(3_000);
}
const calls = (part: string) => fetchMock.mock.calls.filter((c) => String(c[0]).includes(part));
const asked = () => calls('/api/realtime/visitor-presence').length;
/** What a heartbeat would show the server: 'good', 'over' (the server's word), or nothing. */
const lease = () => {
  const l = (win().__gs_visitor_presence as { lease: () => string | null }).lease();
  return l && (Number(l.split(' ')[1]) > serverNow() ? 'good' : 'over');
};

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  window.sessionStorage.clear();
  FakeSocket.all = [];
  FakeSocket.ping = 25;
  ahead = 0;
});
afterEach(() => {
  (win().__gs_visitor_presence as { stop?: () => void } | undefined)?.stop?.();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the presence socket of a page', () => {
  it('says the visitor is here while the server pings, and no heartbeat is sent', async () => {
    await boot();
    expect(sockets()).toHaveLength(1);
    expect(owns()).toBe(true);
    for (let i = 0; i < 6; i++) { await tick(25_000); last().push({}); }
    expect(sockets()).toHaveLength(1);
    expect(owns()).toBe(true);
    expect(heartbeats()).toBe(0);
  });

  it('is given up when the pings stop: the heartbeat takes over until a new socket is in', async () => {
    await boot();
    await tick(25_000);
    last().push({});
    await tick(34_000);
    expect(owns()).toBe(true);
    await tick(1_500);
    expect(owns()).toBe(false);
    expect(sockets()[0].readyState).toBe(2);
    await tick(3_000);
    expect(sockets()).toHaveLength(2);
    expect(owns()).toBe(true);
    // The browser gives the dead one up much later: the new one stays.
    sockets()[0].closed();
    await tick(20_000);
    expect(owns()).toBe(true);
    expect(sockets()).toHaveLength(2);
  });

  it('of a server that does not ping is never taken for a silent one', async () => {
    FakeSocket.ping = undefined;
    await boot();
    await tick(10 * 60_000);
    expect(sockets()).toHaveLength(1);
    expect(owns()).toBe(true);
  });
});

describe('what the presence socket lives on', () => {
  const HALF_AN_HOUR = 35 * 60_000;
  it.each([
    ['right', 0],
    ['35 minutes ahead', HALF_AN_HOUR],
    ['35 minutes behind', -HALF_AN_HOUR],
  ])('a device whose clock is %s: one renewal a session token, asked with a new one', async (_name, off) => {
    ahead = off;
    FakeSocket.ping = undefined;
    await boot();
    expect(asked()).toBe(1);
    await tick(20 * 60_000);
    expect(asked()).toBe(2);
    expect(calls('/api/widget/session/refresh')).toHaveLength(1);
    await tick(40 * 60_000);
    expect(asked()).toBeLessThanOrEqual(5);
    expect(calls('/api/widget/boot')).toHaveLength(1);
    // The same socket, and never a moment without it.
    expect(sockets()).toHaveLength(1);
    expect(owns()).toBe(true);
    expect(heartbeats()).toBe(0);
  });

  it.each([
    ['right', 0],
    ['35 minutes ahead', HALF_AN_HOUR],
    ['35 minutes behind', -HALF_AN_HOUR],
  ])('a device whose clock is %s: a three-minute lease never lapses', async (_name, off) => {
    ahead = off;
    FakeSocket.ping = undefined;
    await boot({ leaseMinutes: 3 });
    for (let i = 0; i < 80; i++) {
      await tick(15_000);
      expect(lease(), `after ${i * 15} s`).toBe('good');
    }
    expect(asked()).toBeLessThanOrEqual(13);
    expect(heartbeats()).toBe(0);
  });

  it.each([
    ['a 503', { status: 503 }],
    ['a 429', { status: 429 }],
    ['the network', 'network' as const],
  ])('lost, and then no answer (%s): it is asked again, and the visitor is back', async (_name, failure) => {
    await boot();
    const failures: Answer[] = [failure, failure, failure];
    const usual = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((url: string, init?: unknown) => {
      const next = String(url).includes('/visitor-presence') && failures.shift();
      if (!next) return usual(url, init);
      return next === 'network' ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(response({}, next.status));
    });
    last().closed();
    expect(owns()).toBe(false);
    await tick(35_000);
    expect(sockets()).toHaveLength(2);
    expect(owns()).toBe(true);
  });

  it('no answer to a renewal: the socket stays, the renewal is asked again, and the heartbeat covers a lease that ended', async () => {
    FakeSocket.ping = undefined;
    await boot({ leaseMinutes: 3 });
    const usual = fetchMock.getMockImplementation()!;
    let down = true;
    fetchMock.mockImplementation((url: string, init?: unknown) =>
      (down && String(url).includes('/visitor-presence') ? Promise.resolve(response({}, 503)) : usual(url, init)));
    await tick(4 * 60_000);
    expect(lease()).toBeNull();
    expect(heartbeats()).toBeGreaterThan(0);
    expect(asked()).toBeLessThan(12);
    down = false;
    await tick(35_000);
    expect(lease()).toBe('good');
    expect(owns()).toBe(true);
    expect(sockets()).toHaveLength(1);
  });

  it('stopped while its session is being renewed: nothing more is asked', async () => {
    FakeSocket.ping = undefined;
    await boot();
    const usual = fetchMock.getMockImplementation()!;
    let renewed = () => {};
    fetchMock.mockImplementation((url: string, init?: unknown) => {
      if (!String(url).includes('/api/widget/session/refresh')) return usual(url, init);
      return new Promise<void>((r) => { renewed = r; }).then(() => usual(url, init));
    });
    await tick(15 * 60_000);
    expect(calls('/api/widget/session/refresh')).toHaveLength(1);
    (win().__gs_visitor_presence as { stop: () => void }).stop();
    renewed();
    await tick(5 * 60_000);
    expect(asked()).toBe(1);
  });

  it('a server that says no is not asked again: another way of counting visitors, or a refused request', async () => {
    for (const no of [{ status: 200, body: { vendor: 'database', presence: false } }, { status: 404 }, { status: 400 }]) {
      await boot({ presence: [no, no, no, no] });
      // An older backend cannot read the simple form: the header form follows it once.
      const first = asked();
      expect(first).toBeLessThanOrEqual(2);
      await tick(5 * 60_000);
      expect(asked()).toBe(first);
      expect(sockets()).toHaveLength(0);
      expect(heartbeats()).toBeGreaterThan(0);
      (win().__gs_visitor_presence as { stop: () => void }).stop();
    }
  });

  it('a session that cannot be had again is given up after a few tries', async () => {
    let refused = false;
    await boot({ renewSession: () => (refused ? { status: 403 } : null) });
    refused = true;
    const usual = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((url: string, init?: unknown) =>
      (String(url).includes('/visitor-presence') ? Promise.resolve(response({}, 401)) : usual(url, init)));
    last().closed();
    await tick(2 * 60_000);
    const tries = asked();
    expect(tries).toBeGreaterThan(3);
    await tick(10 * 60_000);
    expect(asked()).toBe(tries);
  });
});
