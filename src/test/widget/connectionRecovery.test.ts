/**
 * The chat's connection comes back by itself, and what the visitor wrote
 * meanwhile goes: the SHIPPED runtime.js with its real chat module and its
 * real Centrifugo driver over a fake WebSocket, driven by the browser's own
 * `offline` / `online` / `visibilitychange` events.
 *
 *   - a message does not wait for the live connection: after 3 s it goes over
 *     plain HTTP, in the order written, once, and its thread is polled until
 *     the driver is live; one that does not get through waits again;
 *   - a subscription the driver never confirms, or a socket that never opens:
 *     polling takes over (sooner in a page that never was live);
 *   - the network's return negotiates again, once however often it flaps,
 *     whether the socket outlived the gap or not, and the thread on screen is
 *     read again for what it missed;
 *   - a chat opened without a network leaves its first state all the same;
 *   - polling that stands in for realtime is not for the rest of the visit:
 *     realtime is tried again, one try at a time, and takes over once it is
 *     live; until then the loop and every send go on;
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
  /** The channels it is subscribed to. */
  channels: string[] = [];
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
    const channelOf = (c: unknown) => String((c as { channel?: string }).channel);
    if (f.subscribe) this.channels.push(channelOf(f.subscribe));
    if (f.unsubscribe) this.channels = this.channels.filter((c) => c !== channelOf(f.unsubscribe));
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
  /** What the negotiation answers now, in place of `vendor` (null: as usual). */
  connect?: () => ApiAnswer | null;
  /** The platform's fallback policy (default: lenient). */
  policy?: 'strict';
  /** Answers POST /api/realtime/subscribe (default: a token). */
  subscribe?: () => ApiAnswer | Promise<ApiAnswer>;
  history?: () => Array<Dict>;
  /** The server answers 503 to everything but the negotiation. */
  down?: () => boolean;
  /** GET /history and /poll get no answer. */
  silent?: () => boolean;
  /** Answers POST /message (null: accepted into the conversation it names, else c-new). */
  message?: () => ApiAnswer | Promise<ApiAnswer> | null;
}

/** A visitor on thread c1; every request fails while the browser is offline. */
function start(net: Net = {}, conversations = [{ id: CID }], config?: Dict) {
  const realFetches: string[] = [];
  const h = boot({
    chat: 'real',
    hint: conversations.length ? { tab: 'chat', conversationId: CID } : undefined,
    conversations,
    config,
    api: (url, init) => {
      realFetches.push(url);
      if (!online) return Promise.reject(new TypeError('Failed to fetch'));
      if (url.includes('/api/realtime/connect')) {
        const own = net.connect ? net.connect() : null;
        return own || { body: net.vendor === 'polling_builtin' || net.vendor === 'disabled'
          ? { vendor: net.vendor }
          : { vendor: 'centrifugo', token: 'ct', ws_url: 'wss://rt.test', expires_at: Date.now() + 1_800_000, fallback_policy: net.policy } };
      }
      if (net.down && net.down() && !/identity\/me|conversations/.test(url)) return { status: 503 };
      if (net.silent && net.silent() && /widget\/(history|poll)/.test(url)) return new Promise<ApiAnswer>(() => {});
      if (url.includes('/api/realtime/subscribe')) {
        return net.subscribe ? net.subscribe() : { body: { vendor: 'centrifugo', token: 'st', channel: `ws:ws-test:conv:${CID}` } };
      }
      if (url.includes('/api/widget/history')) return { body: { messages: net.history ? net.history() : [] } };
      if (url.includes('/api/widget/poll')) return { body: { conversation_id: CID, status: 'open', messages: [] } };
      if (url.endsWith('/api/widget/message')) {
        const own = net.message ? net.message() : null;
        if (own) return own;
        const asked = JSON.parse(String((init as RequestInit).body)) as Dict;
        return { body: { conversation_id: asked.conversation_id || 'c-new', message_id: `srv-${String(asked.client_message_id)}` } };
      }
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
  it('the socket never opens (a network that blocks it): the message goes over HTTP within 3 s, once, and polling brings the answer', async () => {
    const s = start();
    FakeSocket.up = false;
    await wait(500);
    s.send('is anyone there?');
    await wait(500);
    expect(s.sent()).toEqual([]);
    await wait(2_700);
    expect(s.sent()).toEqual(['is anyone there?']);
    await wait(5_000);
    expect(s.count('/api/widget/poll')).toBeGreaterThan(0);
    await wait(60_000);
    expect(s.sent()).toEqual(['is anyone there?']);
    const sockets = FakeSocket.all.length;
    await wait(120_000);
    expect(FakeSocket.all).toHaveLength(sockets);
  });

  it.each([['open', 11, 5], ['closed', 45, 25]])('never live in this page, the panel %s: polling takes over after about %i s', async (panel, sec, poll) => {
    FakeSocket.up = false;
    const s = start();
    if (panel === 'open') s.h.runtime.open(); else s.h.runtime.close();
    await wait(sec * 1000);
    expect(s.count('/api/widget/poll')).toBe(0);
    await wait(poll * 1000);
    expect(s.count('/api/widget/poll')).toBeGreaterThan(0);
  });

  it('a first message without a socket: the next ones go into its conversation, in the order written, each once', async () => {
    FakeSocket.up = false;
    const s = start({}, []);
    await wait(300);
    s.send('one');
    s.send('two');
    await wait(3_000);
    s.send('three');
    await wait(500);
    expect(s.sent()).toEqual(['one', 'two', 'three']);
    const bodies = s.h.posts.filter((p) => p.url.endsWith('/api/widget/message')).map((p) => p.body);
    expect(bodies.map((b) => b.conversation_id)).toEqual([undefined, 'c-new', 'c-new']);
    expect(new Set(bodies.map((b) => b.client_message_id)).size).toBe(3);
  });

  it('a message written behind one that waits goes after it, connection or not', async () => {
    let refuse = true;
    const s = start({ message: () => (refuse ? Promise.reject(new TypeError('Failed to fetch')) : null) });
    await wait(500);
    s.send('first');
    await wait(500);
    refuse = false;
    s.send('second');
    await wait(500);
    expect(s.sent()).toEqual(['first', 'first', 'second']);
  });

  it('the first message continues a conversation the visitor has elsewhere: what waits behind it goes there too', async () => {
    FakeSocket.up = false;
    const s = start({ message: () => ({ body: { conversation_id: CID, message_id: `srv-${s.sent().length}`, continued: true } }) }, []);
    await wait(300);
    s.send('one');
    s.send('two');
    await wait(4_000);
    expect(s.sent()).toEqual(['one', 'two']);
    expect(s.h.body.textContent).not.toContain('هنوز ارسال نشده');
  });

  it('nothing gets through: it waits again, said in words, is tried less and less often, never given up, and goes once something does', async () => {
    let refuse: 'network' | 503 | null = 'network';
    const s = start({ message: () => (refuse === 'network' ? Promise.reject(new TypeError('Failed to fetch')) : refuse ? { status: 503 } : null) });
    await wait(500);
    FakeSocket.up = false;
    FakeSocket.all[0].drop();
    s.send('hello');
    await wait(4_000);
    expect(s.sent()).toHaveLength(1);
    expect(s.h.body.textContent).toContain('هنوز ارسال نشده');
    await wait(20_000);
    refuse = 503;
    await wait(16_000);
    expect(s.sent().length).toBeLessThanOrEqual(4);
    expect(s.h.body.textContent).toContain('هنوز ارسال نشده');
    refuse = null;
    await wait(40_000);
    expect(s.h.body.textContent).not.toContain('هنوز ارسال نشده');
  });

  it('dropped in the middle of a chat: the message goes after 3 s, its thread is polled until the driver is live again', async () => {
    const s = start();
    await wait(500);
    FakeSocket.up = false;
    FakeSocket.all[0].drop();
    await wait(1_000);
    expect(s.count('/api/widget/poll')).toBe(0);
    s.send('hello');
    await wait(2_200);
    expect(s.sent()).toEqual(['hello']);
    await wait(9_000);
    expect(s.count('/api/widget/poll')).toBeGreaterThan(0);
    // The page is woken meanwhile: the answer is still waited for.
    document.dispatchEvent(new Event('visibilitychange'));
    const before = s.count('/api/widget/poll');
    await wait(9_000);
    expect(s.count('/api/widget/poll')).toBeGreaterThan(before);
    FakeSocket.up = true;
    await wait(30_000);
    expect(FakeSocket.all.filter((w) => w.readyState === 1)).toHaveLength(1);
    const live = s.count('/api/widget/poll');
    await wait(60_000);
    expect(s.count('/api/widget/poll')).toBe(live);
  });

  it('dropped, and nothing written: no poll before 45 s, and a file can be attached after 3 s', async () => {
    const s = start({}, undefined, { attachments: { enabled: true, maxSizeBytes: 5_000_000, allowedMime: ['image/png'] } });
    s.h.runtime.open();
    await wait(500);
    FakeSocket.up = false;
    FakeSocket.all[0].drop();
    await wait(1_000);
    const attach = s.h.panel.querySelector<HTMLButtonElement>('[data-attach-btn]')!;
    expect(attach.disabled).toBe(true);
    await wait(3_000);
    expect(attach.disabled).toBe(false);
    await wait(39_000);
    expect(s.count('/api/widget/poll')).toBe(0);
  });

  it('"Try again" on a waiting message does not wait for it: every waiting message goes at once, in order, and polling runs', async () => {
    const s = start();
    await wait(500);
    FakeSocket.up = false;
    FakeSocket.all[0].drop();
    s.send('first');
    s.send('second');
    await wait(1_000);
    expect(s.sent()).toEqual([]);
    const retry = s.h.panel.querySelectorAll<HTMLElement>('[data-msg-retry]');
    expect(retry.length).toBe(2);
    retry[1].click();
    await wait(2_000);
    expect(s.sent()).toEqual(['first', 'second']);
    await wait(15_000);
    expect(s.count('/api/widget/poll')).toBeGreaterThan(0);
  });

  it('"Try again" while the connection is away takes a message the server had refused along too', async () => {
    let down = false;
    const s = start({ down: () => down });
    await wait(500);
    down = true;
    s.send('hello');
    await wait(30_000);
    down = false;
    FakeSocket.up = false;
    FakeSocket.all[FakeSocket.all.length - 1].drop();
    await wait(500);
    const before = s.sent().length;
    s.h.panel.querySelector<HTMLElement>('[data-msg-retry]')!.click();
    await wait(2_000);
    expect(s.sent()).toHaveLength(before + 1);
  });

  it('under the strict policy (nothing but realtime delivers) a message goes too, and nothing polls', async () => {
    const strict = start({ policy: 'strict' });
    await wait(500);
    FakeSocket.up = false;
    FakeSocket.all[0].drop();
    strict.send('hello');
    await wait(2_000);
    expect(strict.sent()).toEqual([]);
    strict.h.panel.querySelector<HTMLElement>('[data-msg-retry]')!.click();
    await wait(500);
    expect(strict.sent()).toEqual(['hello']);
    await wait(60_000);
    expect(strict.count('/api/widget/poll')).toBe(0);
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
    await wait(20_000);
    FakeSocket.up = true;
    await wait(60_000);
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

describe('polling stands in for realtime', () => {
  const live = () => FakeSocket.all.filter((w) => w.readyState === 1).length;
  /** The visitor leaves the tab (false) or comes back to it (true). */
  const tab = (visible: boolean) => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(!visible);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(visible ? 'visible' : 'hidden');
    document.dispatchEvent(new Event('visibilitychange'));
  };
  /** A chat that was live, lost realtime and polls, its state "connected" again. */
  async function fallen(net: Net = {}) {
    const s = start(net);
    await wait(500);
    FakeSocket.up = false;
    FakeSocket.all[0].drop();
    await wait(60_000);
    expect(s.count('/api/widget/poll')).toBeGreaterThan(0);
    expect(live()).toBe(0);
    return s;
  }
  const polls = async (s: ReturnType<typeof start>, ms = 60_000) => {
    const before = s.count('/api/widget/poll');
    await wait(ms);
    return s.count('/api/widget/poll') - before;
  };

  it('the visitor comes back to the tab: realtime takes over, the thread is read for what came between, and nothing polls', async () => {
    const history: Dict[] = [];
    const s = await fallen({ history: () => history });
    await wait(60_000);
    FakeSocket.up = true;
    tab(false);
    tab(true);
    history.push({ id: 'm2', role: 'agent', sender_type: 'agent', text: 'came in between', time: '2026-01-01T00:01:00Z' });
    await wait(1_000);
    expect(live()).toBe(1);
    expect(s.h.body.textContent).toContain('came in between');
    expect(await polls(s)).toBe(0);
    s.send('hello');
    await wait(500);
    expect(s.sent()).toEqual(['hello']);
  });

  it('the tab stays open: it is tried again by itself, later each time, and takes over', async () => {
    const s = await fallen();
    const asked: number[] = [];
    for (let min = 1; min <= 90; min++) {
      const before = s.count('/api/realtime/connect');
      await wait(60_000);
      if (s.count('/api/realtime/connect') > before) asked.push(min);
    }
    expect(asked.length).toBeGreaterThanOrEqual(3);
    expect(asked.length).toBeLessThanOrEqual(6);
    expect(asked[0]).toBeGreaterThanOrEqual(2);
    expect(asked[0]).toBeLessThanOrEqual(6);
    FakeSocket.up = true;
    await wait(40 * 60_000);
    expect(live()).toBe(1);
    expect(await polls(s)).toBe(0);
  });

  it('while it is tried, the loop goes on and what is written goes at once', async () => {
    let answer: ((a: ApiAnswer) => void) | null = null;
    let hold = false;
    const s = await fallen({
      subscribe: () => (hold ? new Promise<ApiAnswer>((r) => { answer = r; })
        : { body: { vendor: 'centrifugo', token: 'st', channel: `ws:ws-test:conv:${CID}` } }),
    });
    await wait(60_000);
    FakeSocket.up = true;
    hold = true;
    tab(true);
    await wait(500);
    expect(answer).not.toBeNull();
    s.send('during the try');
    await wait(500);
    expect(s.sent()).toEqual(['during the try']);
    expect(await polls(s, 20_000)).toBeGreaterThan(0);
    answer!({ body: { vendor: 'centrifugo', token: 'st', channel: `ws:ws-test:conv:${CID}` } });
    await wait(500);
    expect(live()).toBe(1);
    expect(await polls(s)).toBe(0);
  });

  it('a try that does not get there is let go: one at a time, one socket each, and polling goes on', async () => {
    const s = await fallen();
    await wait(60_000);
    const [asked, sockets] = [s.count('/api/realtime/connect'), FakeSocket.all.length];
    for (let i = 0; i < 5; i++) { tab(false); tab(true); await wait(200); }
    await wait(50_000);
    expect(s.count('/api/realtime/connect')).toBe(asked + 1);
    expect(FakeSocket.all).toHaveLength(sockets + 1);
    expect(await polls(s, 20_000)).toBeGreaterThan(0);
    s.send('still here');
    await wait(500);
    expect(s.sent()).toEqual(['still here']);
  });

  it('a subscription that never answers is let go too: its socket does not stay', async () => {
    let hold = false;
    const s = await fallen({
      subscribe: () => (hold ? new Promise<ApiAnswer>(() => {}) : { body: { vendor: 'centrifugo', token: 'st', channel: `ws:ws-test:conv:${CID}` } }),
    });
    await wait(60_000);
    FakeSocket.up = true;
    hold = true;
    tab(true);
    await wait(500);
    expect(live()).toBe(1);
    await wait(60_000);
    expect(live()).toBe(0);
    expect(await polls(s, 20_000)).toBeGreaterThan(0);
  });

  it('another conversation is opened during the try: it is the one that goes live', async () => {
    let answer: ((a: ApiAnswer) => void) | null = null;
    let hold = false;
    const s = await fallen({
      subscribe: () => {
        const ok = { body: { vendor: 'centrifugo', token: 'st' } };
        if (!hold) return ok;
        hold = false;
        return new Promise<ApiAnswer>((r) => { answer = () => r(ok); });
      },
    });
    await wait(60_000);
    FakeSocket.up = true;
    hold = true;
    tab(true);
    await wait(500);
    s.h.runtime.__test.openConversation('c2');
    await wait(500);
    answer!({});
    await wait(1_000);
    const sock = FakeSocket.all[FakeSocket.all.length - 1];
    expect(sock.readyState).toBe(1);
    expect(sock.channels).toEqual(['ws:ws-test:conv:c2']);
    expect(await polls(s)).toBe(0);
  });

  it('a new conversation is started during the try: the one left behind is not subscribed', async () => {
    const s = await fallen();
    await wait(60_000);
    FakeSocket.up = true;
    const sockets = FakeSocket.all.length;
    tab(true);
    for (let ms = 0; ms < 500 && FakeSocket.all.length === sockets; ms++) await wait(1);
    s.h.runtime.__test.startNew();
    await wait(1_000);
    const sock = FakeSocket.all[FakeSocket.all.length - 1];
    expect(sock.readyState).toBe(1);
    expect(sock.channels).toEqual([]);
    expect(await polls(s)).toBe(0);
    s.send('something else');
    await wait(500);
    expect(s.sent()).toEqual(['something else']);
  });

  it('nothing but the negotiation has answered yet: live is live, and what is written goes', async () => {
    let away = true;
    const s = start({ connect: () => (away ? { body: { vendor: 'polling_builtin', source: 'fallback' } } : null), silent: () => away });
    tab(false);
    await wait(70_000);
    away = false;
    tab(true);
    await wait(1_000);
    expect(live()).toBe(1);
    s.send('hello');
    await wait(500);
    expect(s.sent()).toEqual(['hello']);
  });

  it.each<[string, ApiAnswer]>([
    ['says realtime is away', { body: { vendor: 'polling_builtin', source: 'fallback' } }],
    ['cannot say what to use', { status: 500, body: { error: 'Internal error' } }],
  ])('the server %s when the page opens: the same', async (_what, answer) => {
    let away = true;
    const s = start({ connect: () => (away ? answer : null) });
    await wait(120_000);
    expect(s.count('/api/widget/poll')).toBeGreaterThan(0);
    const asked = s.count('/api/realtime/connect');
    tab(true);
    await wait(500);
    expect(s.count('/api/realtime/connect')).toBe(asked + 1);
    expect(live()).toBe(0);
    away = false;
    await wait(20 * 60_000);
    expect(live()).toBe(1);
    expect(await polls(s)).toBe(0);
  });

  it.each(['polling_builtin', 'disabled'])('%s, the platform\'s own choice, is not asked about again', async (vendor) => {
    const s = start({ vendor });
    await wait(120_000);
    tab(false);
    tab(true);
    await wait(1_000);
    const asked = s.count('/api/realtime/connect');
    // (The return to a tab without any connection starts over, as ever.)
    expect(asked).toBe(vendor === 'disabled' ? 2 : 1);
    await wait(60 * 60_000);
    expect(s.count('/api/realtime/connect')).toBe(asked);
    expect(FakeSocket.all).toHaveLength(0);
  });

  it('a hidden tab waits for its visitor', async () => {
    const s = await fallen();
    tab(false);
    const asked = s.count('/api/realtime/connect');
    FakeSocket.up = true;
    await wait(60 * 60_000);
    expect(s.count('/api/realtime/connect')).toBe(asked);
    tab(true);
    await wait(1_000);
    expect(live()).toBe(1);
    expect(await polls(s)).toBe(0);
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
