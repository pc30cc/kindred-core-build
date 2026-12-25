/**
 * The open conversation over a realtime connection that comes and goes: the
 * shipped runtime.js with the shipped Centrifugo driver, a socket and an API
 * the test answers.
 *
 * The visitor's messages wait while their conversation is being subscribed,
 * and the thread is read from history once: whatever happens on the way,
 * the messages go and every reply ends up in the thread. A network that went
 * away and came back is a new connection, whether or not the socket noticed.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { boot, resetWindow, win, type ApiAnswer, type BootOptions } from './coreFeaturesHarness';

const DRIVER = readFileSync(resolve(process.cwd(), 'public/widget/runtime-rt-centrifugo.js'), 'utf8');
const CID = '22222222-2222-4222-8222-222222222222';
const CHANNEL = `ws:ws-test:conv:${CID}`;

type Dict = Record<string, unknown>;
type Frame = Dict & { id?: number; connect?: Dict; subscribe?: { channel: string } };

/** The browser's socket: it opens by itself, and closes when the test says so. */
class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 0;
  frames: Frame[] = [];
  onopen?: () => void;
  onmessage?: (ev: { data: string }) => void;
  onclose?: () => void;
  constructor() {
    FakeSocket.all.push(this);
    setTimeout(() => { if (this.readyState === 0) { this.readyState = 1; this.onopen?.(); } }, 10);
  }
  send(s: string) {
    const f = JSON.parse(s) as Frame;
    this.frames.push(f);
    if (!f.id) return;
    const reply = f.connect ? { connect: { client: 'c1' } } : f.subscribe ? { subscribe: {} } : {};
    setTimeout(() => this.onmessage?.({ data: JSON.stringify({ id: f.id, ...reply }) }), 5);
  }
  close() { if (this.readyState < 2) this.readyState = 2; }
  /** The close event, whenever the browser gets to it. */
  closed() { this.readyState = 3; this.onclose?.(); }
}
const sockets = FakeSocket.all;
const live = () => FakeSocket.all.filter((s) => s.readyState === 1).length;

const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const agent = (id: string, text: string) => ({ id, role: 'agent', sender_type: 'agent', sender_name: 'Sara', text, time: new Date().toISOString() });

function start(opts: { subscribe?: () => ApiAnswer | Promise<ApiAnswer>; thread?: unknown[]; boot?: BootOptions } = {}) {
  resetWindow();
  FakeSocket.all.length = 0;
  win.WebSocket = FakeSocket;
  (globalThis as unknown as Dict).WebSocket = FakeSocket;
  new Function(DRIVER).call(window);
  const subscribes: number[] = [];
  const thread = opts.thread || [agent('m1', 'first')];
  const h = boot({
    conversations: [{ id: CID, status: 'open' }],
    history: { [CID]: thread } as BootOptions['history'],
    hint: { tab: 'chat', conversationId: CID } as BootOptions['hint'],
    send: () => ({ conversationId: CID, messageId: `srv-${Date.now()}` }),
    api: (u: string) => {
      if (u.includes('/api/realtime/connect')) {
        return { body: { vendor: 'centrifugo', token: 't', ws_url: 'wss://rt.test', expires_at: Date.now() + 30 * 60_000 } };
      }
      if (u.includes('/api/realtime/subscribe')) {
        subscribes.push(Date.now());
        return (opts.subscribe ? opts.subscribe() : subscribed()) as ApiAnswer;
      }
      return undefined;
    },
    ...(opts.boot || {}),
  });
  return {
    h, thread, subscribes,
    /** The messages the widget handed to the network. */
    sent: () => h.posts.filter((p) => p.url === 'chat:sendMessage').map((p) => p.body.text),
    state: () => h.panel.getAttribute('data-conn-state'),
    /** How many times the thread shows it (the screen reader's live region is outside). */
    shows: (text: string) => (h.body.textContent || '').split(text).length - 1,
    reads: () => h.historyReads.filter((c) => c === CID).length,
  };
}
const subscribed = (): ApiAnswer => ({ body: { vendor: 'centrifugo', channel: CHANNEL, token: 'sub' } });

/** The browser's own word on the network, and its event. */
function network(on: boolean, say = false) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: on });
  if (say) window.dispatchEvent(new Event(on ? 'online' : 'offline'));
}

/** What a widget listens to is let go after its test: an earlier one must not answer the next one's events. */
const listening: Array<() => void> = [];
beforeEach(() => {
  vi.useFakeTimers();
  const add = window.addEventListener.bind(window);
  vi.spyOn(window, 'addEventListener').mockImplementation(((type: string, fn: EventListener, o?: AddEventListenerOptions) => {
    listening.push(() => window.removeEventListener(type, fn, o));
    add(type, fn, o);
  }) as typeof window.addEventListener);
});
afterEach(() => {
  while (listening.length) listening.pop()!();
  network(true);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a subscription that fails', () => {
  it('once: the message written meanwhile goes as soon as the next try is in', async () => {
    let n = 0;
    const t = start({ subscribe: () => (++n === 1 ? { status: 503 } : subscribed()) });
    await tick(300);
    t.h.runtime.__test.send('hello');
    expect(t.sent()).toEqual([]);
    await tick(2_500);
    expect(t.state()).toBe('online');
    expect(t.sent()).toEqual(['hello']);
    expect(t.subscribes).toHaveLength(2);
  });

  it('always: polling takes the chat over, and the message goes', async () => {
    const t = start({ subscribe: () => ({ status: 503 }) });
    await tick(300);
    t.h.runtime.__test.send('hello');
    await tick(30_000);
    expect(t.sent()).toEqual(['hello']);
    // The conversation is polled now, and no socket is left behind.
    expect(t.h.pollConversationId()).toBe(CID);
    expect(live()).toBe(0);
  });

  it('a new conversation started meanwhile does not wait for the old one', async () => {
    const t = start({ subscribe: () => new Promise<ApiAnswer>(() => {}) });
    await tick(300);
    expect(t.state()).toBe('connecting');
    t.h.runtime.__test.startNew();
    await tick(10);
    t.h.runtime.__test.send('something else');
    await tick(10);
    expect(t.state()).toBe('online');
    expect(t.sent()).toEqual(['something else']);
  });
});

describe('a reply published before the conversation is live', () => {
  /** /subscribe answers when the test says so. */
  function held() {
    let release: () => void = () => {};
    const gate = { open: false };
    return {
      subscribe: () => (gate.open ? subscribed() : new Promise<ApiAnswer>((r) => { release = () => r(subscribed()); })),
      release: () => release(),
      hold: (on: boolean) => { gate.open = !on; },
    };
  }

  it('is in the thread after the ack, on a page load', async () => {
    const gate = held();
    const t = start({ subscribe: gate.subscribe });
    await tick(300);
    expect(t.shows('first')).toBe(1);
    expect(t.reads()).toBe(1);
    t.thread.push(agent('m2', 'second'));
    await tick(300);
    expect(t.shows('second')).toBe(0);
    gate.release();
    await tick(300);
    expect(t.shows('second')).toBe(1);
    expect(t.shows('first')).toBe(1);
    // Read once more, not again and again.
    await tick(60_000);
    expect(t.reads()).toBe(2);
  });

  it('is read for once, whatever the driver confirms again', async () => {
    const t = start();
    // One that answers every subscribe with an ack, a repeated one too.
    win.__gs_mod_rt_centrifugo = {
      create: (_ctx: unknown, _resolved: unknown, hooks: Record<string, (x: unknown) => void>) => ({
        connect() { hooks.onConnectionState('online'); },
        disconnect() {},
        subscribeConversation(cid: string) { setTimeout(() => hooks.onSubscribed({ conversationId: cid }), 0); },
        unsubscribeConversation() {},
      }),
    };
    await tick(5_000);
    expect(t.state()).toBe('online');
    expect(sockets).toHaveLength(0);
    expect(t.reads()).toBe(2);
  });

  it('an operator typing while it is read stays on screen', async () => {
    const t = start({ boot: { asyncHistory: true } });
    await tick(20);
    const typing = () => !(t.h.panel.querySelector('[data-typing-row]') as HTMLElement).hidden;
    while (t.reads() < 2) await tick(1);
    sockets[0].onmessage?.({ data: JSON.stringify({ push: { channel: CHANNEL, pub: { data: { type: 'typing', payload: { actor: 'agent' } } } } }) });
    expect(typing()).toBe(true);
    await tick(500);
    expect(typing()).toBe(true);
  });

  it('is in the thread after the ack, when the socket dropped', async () => {
    const gate = held();
    gate.hold(false);
    const t = start({ subscribe: gate.subscribe });
    await tick(300);
    expect(t.state()).toBe('online');
    const reads = t.reads();
    gate.hold(true);
    sockets[0].closed();
    await tick(2_500);
    expect(sockets).toHaveLength(2);
    t.thread.push(agent('m2', 'second'));
    await tick(300);
    gate.release();
    await tick(300);
    expect(t.state()).toBe('online');
    expect(t.shows('second')).toBe(1);
    await tick(60_000);
    expect(t.reads()).toBe(reads + 1);
  });

  it('is in the thread after the ack, in a conversation the visitor has just started', async () => {
    const gate = held();
    const t = start({ subscribe: gate.subscribe, boot: { conversations: [] } });
    await tick(300);
    t.h.runtime.__test.startNew();
    await tick(10);
    t.h.runtime.__test.send('hello');
    await tick(300);
    expect(t.sent()).toEqual(['hello']);
    t.thread.push(agent('m2', 'second'));
    gate.release();
    await tick(300);
    expect(t.shows('second')).toBe(1);
    expect(t.shows('hello')).toBe(1);
  });
});

describe('a network that went away for a moment', () => {
  it('leaves nothing waiting, though the socket outlived it and said nothing', async () => {
    const t = start();
    await tick(300);
    expect(t.state()).toBe('online');
    network(false, true);
    await tick(2_000);
    t.h.runtime.__test.send('hello');
    expect(t.sent()).toEqual([]);
    // It comes and goes a few times: one new connection, not one each time.
    for (let i = 0; i < 3; i++) { network(true, true); await tick(200); network(false, true); await tick(200); }
    network(true, true);
    t.thread.push(agent('m2', 'second'));
    await tick(3_000);
    expect(t.state()).toBe('online');
    expect(t.sent()).toEqual(['hello']);
    expect(t.shows('second')).toBe(1);
    expect(sockets).toHaveLength(2);
    expect(live()).toBe(1);
    // The replaced one closes at last: nothing changes.
    sockets[0].closed();
    await tick(30_000);
    expect(t.state()).toBe('online');
    expect(sockets).toHaveLength(2);
  });
});
