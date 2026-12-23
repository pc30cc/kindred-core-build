/**
 * The chat's connection comes back by itself, and what the visitor wrote
 * meanwhile goes: the SHIPPED runtime.js with its real chat module and its
 * real Centrifugo driver over a fake WebSocket, driven by the browser's own
 * `offline` / `online` / `visibilitychange` events.
 *
 *   - a subscription the driver never confirms, or a socket that never opens,
 *     does not hold the messages: polling takes over;
 *   - the network's return negotiates again, once however often it flaps,
 *     whether the socket outlived the gap or not, and the thread on screen is
 *     read again for what it missed;
 *   - a chat opened without a network leaves its first state all the same;
 *   - a history that did not come is no sign of a working connection;
 *   - a driver that was replaced has no more say in the connection's state.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { boot, resetWindow, win, type ApiAnswer, type Dict } from './coreFeaturesHarness';

const DRIVER = readFileSync(resolve(process.cwd(), 'public/widget/runtime-rt-centrifugo.js'), 'utf8');
const CID = 'c1';

class FakeSocket {
  static all: FakeSocket[] = [];
  /** Whether a new socket opens (false: the network is gone, it closes). */
  static up = true;
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  /** The close handshake gets no answer (a dead path): `onclose` waits for finishClose(). */
  hangs = false;
  constructor() {
    FakeSocket.all.push(this);
    setTimeout(() => {
      if (!FakeSocket.up) { this.drop(); return; }
      if (this.readyState !== 0) return;
      this.readyState = 1;
      this.onopen?.();
    }, 10);
  }
  send(data: string) {
    const f = JSON.parse(data) as Dict & { id?: number };
    if (!f.id) return;
    const reply = f.connect ? { connect: { client: 'c' } } : f.subscribe ? { subscribe: {} } : {};
    setTimeout(() => { if (this.readyState === 1) this.onmessage?.({ data: JSON.stringify({ id: f.id, ...reply }) }); }, 5);
  }
  close() {
    this.readyState = 2;
    if (!this.hangs) setTimeout(() => this.finishClose(), 5);
  }
  finishClose() { this.readyState = 3; this.onclose?.(); }
  /** The connection is lost: the browser closes the socket. */
  drop() { this.readyState = 3; this.onclose?.(); }
}

let online = true;
const setOnline = (v: boolean) => {
  online = v;
  FakeSocket.up = v;
  window.dispatchEvent(new Event(v ? 'online' : 'offline'));
};
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

interface Net {
  vendor?: string;
  /** The platform's fallback policy (default: lenient). */
  policy?: 'strict';
  /** Answers POST /api/realtime/subscribe (default: a token). */
  subscribe?: () => ApiAnswer | Promise<ApiAnswer>;
  history?: () => Array<Dict>;
  /** The server answers 503 to everything but the negotiation. */
  down?: () => boolean;
}

/** A visitor on thread c1; every request fails while the browser is offline. */
function start(net: Net = {}) {
  const realFetches: string[] = [];
  const h = boot({
    chat: 'real',
    hint: { tab: 'chat', conversationId: CID },
    conversations: [{ id: CID }],
    api: (url) => {
      realFetches.push(url);
      if (!online) return Promise.reject(new TypeError('Failed to fetch'));
      if (url.includes('/api/realtime/connect')) {
        return { body: net.vendor === 'polling_builtin' || net.vendor === 'disabled'
          ? { vendor: net.vendor }
          : { vendor: 'centrifugo', token: 'ct', ws_url: 'wss://rt.test', expires_at: Date.now() + 1_800_000, fallback_policy: net.policy } };
      }
      if (net.down && net.down() && !/identity\/me|conversations/.test(url)) return { status: 503 };
      if (url.includes('/api/realtime/subscribe')) {
        return net.subscribe ? net.subscribe() : { body: { vendor: 'centrifugo', token: 'st', channel: `ws:ws-test:conv:${CID}` } };
      }
      if (url.includes('/api/widget/history')) return { body: { messages: net.history ? net.history() : [] } };
      if (url.includes('/api/widget/poll')) return { body: { conversation_id: CID, status: 'open', messages: [] } };
      return undefined;
    },
  });
  const count = (part: string) => realFetches.filter((u) => u.includes(part)).length;
  return {
    h,
    count,
    sent: () => h.posts.filter((p) => p.url.endsWith('/api/widget/message')).map((p) => p.body.message),
    send: (text: string) => h.runtime.__test.send(text),
  };
}

/** What a booted runtime listens to, let go after each test: an earlier one must not answer the next one's events. */
const listening: Array<() => void> = [];
function trackListeners(target: Window | Document) {
  const add = target.addEventListener.bind(target);
  vi.spyOn(target, 'addEventListener').mockImplementation(((type: string, fn: EventListener, opts?: AddEventListenerOptions) => {
    listening.push(() => target.removeEventListener(type, fn, opts));
    add(type, fn, opts);
  }) as typeof target.addEventListener);
}

beforeEach(() => {
  vi.useFakeTimers();
  trackListeners(window);
  trackListeners(document);
  resetWindow();
  online = true;
  FakeSocket.all = [];
  FakeSocket.up = true;
  vi.spyOn(window.navigator, 'onLine', 'get').mockImplementation(() => online);
  win.WebSocket = FakeSocket;
  new Function(DRIVER).call(window);
});
afterEach(() => {
  while (listening.length) listening.pop()!();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a subscription the driver never confirms', () => {
  it('a healthy one: the message goes over the live connection, nothing polls', async () => {
    const s = start();
    await wait(500);
    s.send('hello');
    await wait(30_000);
    expect(s.sent()).toEqual(['hello']);
    expect(s.count('/api/widget/poll')).toBe(0);
  });

  it('its request never answers: polling takes over and the waiting message goes', async () => {
    const s = start({ subscribe: () => new Promise<ApiAnswer>(() => {}) });
    await wait(500);
    s.send('is anyone there?');
    await wait(500);
    expect(s.sent()).toEqual([]);
    await wait(30_000);
    expect(s.sent()).toEqual(['is anyone there?']);
    expect(s.count('/api/widget/poll')).toBeGreaterThan(0);
  });

  it('its request keeps failing: the same', async () => {
    const s = start({ subscribe: () => ({ status: 503 }) });
    await wait(500);
    s.send('is anyone there?');
    await wait(30_000);
    expect(s.sent()).toEqual(['is anyone there?']);
    expect(s.count('/api/widget/poll')).toBeGreaterThan(0);
  });
});

describe('a realtime server that cannot be reached', () => {
  it('the socket never opens (a network that blocks it): polling takes over and the waiting message goes', async () => {
    const s = start();
    FakeSocket.up = false;
    await wait(3_000);
    s.send('is anyone there?');
    await wait(500);
    expect(s.sent()).toEqual([]);
    await wait(60_000);
    expect(s.sent()).toEqual(['is anyone there?']);
    expect(s.count('/api/widget/poll')).toBeGreaterThan(0);
    const sockets = FakeSocket.all.length;
    await wait(120_000);
    expect(FakeSocket.all).toHaveLength(sockets);
  });

  it('a connection that opens and drops before it is live, over and over: the same', async () => {
    const s = start({ subscribe: () => { FakeSocket.all[FakeSocket.all.length - 1].drop(); return { status: 503 }; } });
    await wait(3_000);
    s.send('is anyone there?');
    await wait(60_000);
    expect(s.sent()).toEqual(['is anyone there?']);
    expect(s.count('/api/widget/poll')).toBeGreaterThan(0);
  });

  it('it restarts and is back within the driver\'s first tries: the chat stays live, nothing polls', async () => {
    const s = start();
    await wait(500);
    FakeSocket.up = false;
    FakeSocket.all[0].drop();
    s.send('meanwhile');
    await wait(20_000);
    FakeSocket.up = true;
    await wait(60_000);
    expect(s.sent()).toEqual(['meanwhile']);
    expect(FakeSocket.all.filter((w) => w.readyState === 1)).toHaveLength(1);
    expect(s.count('/api/widget/poll')).toBe(0);
  });

  it('realtime or nothing (the strict policy): the driver goes on trying', async () => {
    const s = start({ policy: 'strict' });
    await wait(500);
    FakeSocket.up = false;
    FakeSocket.all[0].drop();
    await wait(300_000);
    FakeSocket.up = true;
    await wait(60_000);
    expect(FakeSocket.all.filter((w) => w.readyState === 1)).toHaveLength(1);
    expect(s.count('/api/widget/poll')).toBe(0);
  });
});

describe('the network comes back', () => {
  it('after a long time away: the chat had waited for it without polling, and is live again', async () => {
    const s = start();
    await wait(500);
    setOnline(false);
    FakeSocket.all[0].drop();
    s.send('written offline');
    await wait(180_000);
    setOnline(true);
    await wait(5_000);
    expect(s.sent()).toEqual(['written offline']);
    expect(FakeSocket.all.filter((w) => w.readyState === 1)).toHaveLength(1);
    expect(s.count('/api/widget/poll')).toBe(0);
  });

  it('the socket outlived the gap: the chat is connected again and the message goes', async () => {
    const s = start();
    await wait(500);
    setOnline(false);
    await wait(3_000);
    s.send('written offline');
    setOnline(true);
    await wait(5_000);
    expect(s.sent()).toEqual(['written offline']);
    expect(s.count('/api/widget/poll')).toBe(0);
  });

  it('the page was woken before its network was up: a new connection is made once it is, and the thread read again', async () => {
    const history: Dict[] = [{ id: 'm1', role: 'agent', sender_type: 'agent', text: 'first', time: '2026-01-01T00:00:00Z' }];
    const s = start({ history: () => history });
    await wait(500);
    expect(s.h.body.textContent).toContain('first');
    setOnline(false);
    FakeSocket.all[0].drop();
    await wait(200);
    document.dispatchEvent(new Event('visibilitychange'));
    await wait(200);
    s.send('written offline');
    history.push({ id: 'm2', role: 'agent', sender_type: 'agent', text: 'missed meanwhile', time: '2026-01-01T00:01:00Z' });
    setOnline(true);
    await wait(5_000);
    expect(s.sent()).toEqual(['written offline']);
    expect(FakeSocket.all.filter((w) => w.readyState === 1)).toHaveLength(1);
    expect(s.h.body.textContent).toContain('missed meanwhile');
  });

  it('a flapping network negotiates once', async () => {
    const s = start();
    await wait(500);
    const before = s.count('/api/realtime/connect');
    for (let i = 0; i < 5; i++) { setOnline(false); await wait(100); setOnline(true); await wait(100); }
    await wait(5_000);
    expect(s.count('/api/realtime/connect')).toBe(before + 1);
    s.send('after');
    await wait(500);
    expect(s.sent()).toEqual(['after']);
  });

  it('gone again before it settled: nothing is asked until it is back', async () => {
    const s = start();
    await wait(500);
    const before = s.count('/api/realtime/connect');
    setOnline(false);
    await wait(100);
    setOnline(true);
    await wait(100);
    setOnline(false);
    await wait(10_000);
    expect(s.count('/api/realtime/connect')).toBe(before);
  });

  it('polling chosen by the server goes on with its own next poll, no negotiation', async () => {
    const s = start({ vendor: 'polling_builtin' });
    await wait(25_000);
    const before = s.count('/api/realtime/connect');
    setOnline(false);
    await wait(1_000);
    s.send('written offline');
    setOnline(true);
    await wait(25_000);
    expect(s.sent()).toEqual(['written offline']);
    expect(s.count('/api/realtime/connect')).toBe(before);
  });

  it('realtime switched off by the platform: messages still go over HTTP', async () => {
    const s = start({ vendor: 'disabled' });
    await wait(500);
    setOnline(false);
    await wait(1_000);
    setOnline(true);
    await wait(5_000);
    s.send('hello');
    await wait(500);
    expect(s.sent()).toEqual(['hello']);
  });
});

describe('a replaced driver', () => {
  it('its socket closing late does not put the new connection back to reconnecting', async () => {
    const s = start();
    await wait(500);
    FakeSocket.all[0].hangs = true;
    setOnline(false);
    await wait(1_000);
    setOnline(true);
    await wait(5_000);
    expect(FakeSocket.all).toHaveLength(2);
    FakeSocket.all[0].finishClose();
    await wait(500);
    s.send('hello');
    await wait(500);
    expect(s.sent()).toEqual(['hello']);
  });
});

describe('opened without a network', () => {
  it('the chat connects once the network is there, live, and the message goes', async () => {
    online = false;
    FakeSocket.up = false;
    const s = start();
    await wait(2_000);
    s.send('written offline');
    await wait(2_000);
    setOnline(true);
    await wait(10_000);
    expect(s.sent()).toEqual(['written offline']);
    expect(FakeSocket.all.filter((w) => w.readyState === 1)).toHaveLength(1);
  });

  it('the network came back while the chat was still starting', async () => {
    online = false;
    FakeSocket.up = false;
    let release: (() => void) | null = null;
    const h = boot({
      chat: 'real',
      conversations: [],
      api: (url) => {
        if (url.includes('/api/widget/identity/me')) return new Promise<ApiAnswer>((r) => { release = () => r({ body: { identity_state: 'anonymous', contact: null } }); });
        if (!online) return Promise.reject(new TypeError('Failed to fetch'));
        if (url.includes('/api/realtime/connect')) return { body: { vendor: 'polling_builtin' } };
        if (url.includes('/api/widget/poll')) return { body: { messages: [] } };
        return undefined;
      },
    });
    await wait(200);
    setOnline(true);
    await wait(200);
    release!();
    await wait(25_000);
    h.runtime.__test.send('hello');
    await wait(500);
    expect(h.posts.filter((p) => p.url.endsWith('/api/widget/message')).map((p) => p.body.message)).toEqual(['hello']);
  });
});

describe('a history that did not come', () => {
  it('does not count as a connection: what is written waits until the server answers', async () => {
    let down = true;
    const s = start({ vendor: 'polling_builtin', down: () => down });
    await wait(1_000);
    expect(s.count('/api/widget/history')).toBeGreaterThan(0);
    s.send('hello');
    await wait(1_000);
    expect(s.sent()).toEqual([]);
    down = false;
    await wait(25_000);
    expect(s.sent()).toEqual(['hello']);
  });
});
