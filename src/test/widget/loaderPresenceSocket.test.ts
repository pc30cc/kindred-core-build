/**
 * The shipped loader.js and the socket that says a visitor is on the page.
 *
 * While it is subscribed the page sends no heartbeat, so a socket whose
 * network went away (which closes nothing) must not pass for a live one: when
 * the server's pings stop, the socket is given up, the heartbeat is back in
 * charge and a new socket is negotiated.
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

async function boot() {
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
  fetchMock = vi.fn((url: string) => {
    const u = String(url);
    if (u.includes('/api/widget/boot')) {
      return Promise.resolve(response({
        session_token: 'tok-1', workspace_id: 'ws-test', availability: { state: 'online' }, protocol: 3,
        config: { enabled: true, features: { chat: true, visitorTracking: true }, primaryColor: '#123456', templateId: 'default' },
      }));
    }
    if (u.includes('/api/widget/track')) return Promise.resolve(response({ ok: true, session_id: 'sess-1' }));
    if (u.includes('/api/realtime/visitor-presence')) {
      const until = Date.now() + 60 * 60_000;
      return Promise.resolve(response({
        vendor: 'centrifugo', presence: true, ws_url: 'wss://rt.test', token: 't', channel: 'vp:1', sub_token: 's',
        expires_at: until, presence_lease: 'lease', lease_expires_at: until,
      }));
    }
    return Promise.resolve(response({}));
  });
  win().fetch = fetchMock;
  new Function(LOADER_SRC).call(window);
  await tick(3_000);
}

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  window.sessionStorage.clear();
  FakeSocket.all = [];
  FakeSocket.ping = 25;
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
