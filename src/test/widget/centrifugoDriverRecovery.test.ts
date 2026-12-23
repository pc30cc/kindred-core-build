/**
 * The chat widget's Centrifugo driver (public/widget/runtime-rt-centrifugo.js,
 * the shipped file) when something on the way fails.
 *
 * A visitor's messages wait until their conversation's channel is subscribed,
 * and nothing polls beside the driver, so the driver never leaves the chat
 * waiting for something that will not come:
 *
 *   - a subscription that failed in passing (a 5xx, a 429, a dropped request,
 *     a rejected or unanswered command) is tried again, then polling takes
 *     over; one the server refuses goes to polling at once;
 *   - "back again" is said once the conversation is live again, never before:
 *     the runtime reads the thread on it, for what was published meanwhile;
 *   - only the socket in use is heard: one that was closed, given up or
 *     replaced may still close late, and says nothing;
 *   - a socket whose server went silent is given up and replaced: a network
 *     that went away closes nothing;
 *   - a driver that was disconnected opens no socket any more.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';

const SRC = readFileSync(resolve(process.cwd(), 'public/widget/runtime-rt-centrifugo.js'), 'utf8');
const WS = '11111111-1111-4111-8111-111111111111';
const CID = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';
const channelOf = (cid: string) => `ws:${WS}:conv:${cid}`;

type Dict = Record<string, unknown>;
type Frame = Dict & { id?: number; connect?: Dict; subscribe?: { channel: string }; unsubscribe?: { channel: string } };
type Answer = { status: number; body?: unknown } | 'network' | Promise<{ status: number; body?: unknown }>;

/** A socket that answers like the server, and closes only when the test says so. */
class FakeSocket {
  static all: FakeSocket[] = [];
  /** What the server answers a command with (null: nothing). */
  static reply: (f: Frame) => Dict | null = () => ({});
  readyState = 0;
  frames: Frame[] = [];
  onopen?: () => void;
  onmessage?: (ev: { data: string }) => void;
  onclose?: () => void;
  constructor() { FakeSocket.all.push(this); }
  open() { this.readyState = 1; this.onopen?.(); }
  push(frame: Dict) { this.onmessage?.({ data: JSON.stringify(frame) }); }
  send(s: string) {
    const f = JSON.parse(s) as Frame;
    this.frames.push(f);
    if (!f.id) return;
    const r = FakeSocket.reply(f);
    if (r) queueMicrotask(() => this.push({ id: f.id, ...r }));
  }
  close() { if (this.readyState < 2) this.readyState = 2; }
  /** The close event, whenever the browser gets to it. */
  closed() { this.readyState = 3; this.onclose?.(); }
}
const socket = (i = FakeSocket.all.length - 1) => FakeSocket.all[i];
const subscribed = (s: FakeSocket) => s.frames.filter((f) => f.subscribe).map((f) => f.subscribe!.channel);
const okSubscribe = (cid: string) => ({ status: 200, body: { vendor: 'centrifugo', channel: channelOf(cid), token: 'sub-tk' } });
const flush = async (n = 20) => { for (let i = 0; i < n; i++) await Promise.resolve(); };

function start(opts: {
  /** The answers of POST /subscribe, in order; the last one repeats. */
  subscribe?: Answer[];
  /** The same for POST /connect (a new connection token). */
  connect?: Answer[];
  expiresInMs?: number;
} = {}) {
  const subscribes: string[] = [];
  const states: string[] = [];
  const acks: Dict[] = [];
  const fallbacks: string[] = [];
  const messages: unknown[] = [];
  let reconnects = 0;
  const next = (list: Answer[]) => (list.length > 1 ? list.shift()! : list[0]);
  const sandbox: Dict = {
    fetch: async (url: string, init: { body: string }) => {
      const u = String(url);
      let a: Answer = { status: 200, body: {} };
      if (u.endsWith('/api/realtime/subscribe')) {
        const cid = (JSON.parse(init.body) as { conversation_id: string }).conversation_id;
        subscribes.push(cid);
        a = opts.subscribe ? next(opts.subscribe) : okSubscribe(cid);
      } else if (u.endsWith('/api/realtime/connect')) {
        a = opts.connect ? next(opts.connect) : { status: 200, body: { vendor: 'centrifugo', token: 'fresh', ws_url: 'wss://rt.test', expires_at: Date.now() + 30 * 60_000 } };
      }
      if (a === 'network') throw new TypeError('Failed to fetch');
      const r = await a;
      return { ok: r.status < 400, status: r.status, json: async () => r.body ?? {} };
    },
    WebSocket: FakeSocket,
    __gs_token: { get: () => 'wt', recover: () => Promise.resolve(null) },
    setTimeout, clearTimeout, setInterval, clearInterval, Promise, JSON, Date, Math,
  };
  sandbox.window = sandbox;
  vm.runInNewContext(SRC, sandbox);
  const driver = (sandbox.__gs_mod_rt_centrifugo as { create: (...a: unknown[]) => Record<string, (x?: string) => void> }).create(
    { workspaceId: WS, apiBase: 'https://api.test' },
    { vendor: 'centrifugo', token: 'ct', ws_url: 'wss://rt.test', expires_at: Date.now() + (opts.expiresInMs ?? 30 * 60_000) },
    {
      onConnectionState: (s: string) => states.push(s),
      onMessage: (e: { messages: unknown[] }) => messages.push(...e.messages),
      onTyping() {}, onPresence() {},
      onSubscribed: (e: Dict) => acks.push(e),
      onReconnect: () => { reconnects += 1; },
      fallbackToPolling: (r: string) => fallbacks.push(r),
    },
  );
  return { driver, subscribes, states, acks, fallbacks, messages, reconnects: () => reconnects };
}

/** Connected, on `cid`. */
async function online(h: ReturnType<typeof start>, cid: string | null = CID) {
  h.driver.connect();
  if (cid) h.driver.subscribeConversation(cid);
  await flush();
  socket().open();
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.all = [];
  FakeSocket.reply = (f) => (f.connect ? { connect: { client: 'c1' } } : f.subscribe ? { subscribe: {} } : {});
});
afterEach(() => { vi.useRealTimers(); });

describe('a conversation whose subscription fails', () => {
  it.each([
    ['a 503', { status: 503 }],
    ['a 429', { status: 429 }],
    ['a request that never arrived', 'network' as const],
  ])('%s is asked again, and the conversation is live', async (_name, failure) => {
    const h = start({ subscribe: [failure, okSubscribe(CID)] });
    await online(h);
    expect(h.subscribes).toHaveLength(1);
    expect(h.acks).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(h.subscribes).toHaveLength(2);
    expect(subscribed(socket())).toEqual([channelOf(CID)]);
    expect(h.acks).toHaveLength(1);
    expect(h.acks[0]).toMatchObject({ channel: channelOf(CID), conversationId: CID });
    expect(h.fallbacks).toEqual([]);
    // Done: nothing more is asked.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.subscribes).toHaveLength(2);
  });

  it('a rejected command and an unanswered one are tried again too, each with a new token', async () => {
    let n = 0;
    FakeSocket.reply = (f) => {
      if (f.connect) return { connect: { client: 'c1' } };
      if (!f.subscribe) return {};
      n += 1;
      return n === 1 ? { error: { code: 100, message: 'internal server error' } } : n === 2 ? null : { subscribe: {} };
    };
    const h = start();
    await online(h);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(h.subscribes).toHaveLength(3);
    expect(h.acks).toHaveLength(1);
    expect(h.fallbacks).toEqual([]);
  });

  it('"already subscribed" is an answer, not a failure', async () => {
    FakeSocket.reply = (f) => (f.connect ? { connect: { client: 'c1' } } : { error: { code: 105, message: 'already subscribed' } });
    const h = start();
    await online(h);
    expect(h.acks).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.subscribes).toHaveLength(1);
    expect(h.fallbacks).toEqual([]);
  });

  it('when it keeps failing, polling takes over, once', async () => {
    const h = start({ subscribe: [{ status: 503 }] });
    await online(h);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.fallbacks).toEqual([]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(h.fallbacks).toEqual(['subscribe_failed']);
    expect(h.subscribes).toHaveLength(5);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(h.subscribes).toHaveLength(5);
    expect(h.fallbacks).toHaveLength(1);
  });

  it.each([
    ['the server has no realtime any more', { status: 200, body: { vendor: 'polling_builtin' } }],
    ['the server refuses it', { status: 403 }],
    ['the request itself is wrong', { status: 400 }],
  ])('%s: polling at once, without asking again', async (_name, answer) => {
    const h = start({ subscribe: [answer] });
    await online(h);
    expect(h.fallbacks).toEqual(['subscribe_failed']);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.subscribes).toHaveLength(1);
  });

  it('asked for twice while on its way, it is subscribed once', async () => {
    const h = start();
    await online(h, null);
    h.driver.subscribeConversation(CID);
    h.driver.subscribeConversation(CID);
    await flush();
    expect(h.subscribes).toEqual([CID]);
    expect(subscribed(socket())).toEqual([channelOf(CID)]);
    expect(h.acks).toHaveLength(1);
  });

  it('the visitor moved to another conversation: only that one is tried', async () => {
    const h = start({ subscribe: [{ status: 503 }, okSubscribe(OTHER)] });
    await online(h);
    h.driver.unsubscribeConversation(CID);
    h.driver.subscribeConversation(OTHER);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.subscribes).toEqual([CID, OTHER]);
    expect(h.acks.map((a) => a.conversationId)).toEqual([OTHER]);
    expect(h.fallbacks).toEqual([]);
  });

  it('left while its subscribe command is on its way: the channel is left again, and no ack is reported', async () => {
    let answer: (() => void) | null = null;
    FakeSocket.reply = (f) => {
      if (!f.subscribe) return f.connect ? { connect: { client: 'c1' } } : {};
      const s = socket();
      answer = () => s.push({ id: f.id, subscribe: {} });
      return null;
    };
    const h = start();
    await online(h);
    h.driver.unsubscribeConversation(CID);
    answer!();
    await flush();
    expect(h.acks).toEqual([]);
    expect(socket().frames.filter((f) => f.unsubscribe).map((f) => f.unsubscribe!.channel)).toEqual([channelOf(CID)]);
  });

  it('left and opened again before the server said it is left: it is subscribed again', async () => {
    let left: (() => void) | null = null;
    FakeSocket.reply = (f) => {
      if (!f.unsubscribe) return f.connect ? { connect: { client: 'c1' } } : f.subscribe ? { subscribe: {} } : {};
      const s = socket();
      left = () => s.push({ id: f.id, unsubscribe: {} });
      return null;
    };
    const h = start();
    await online(h);
    expect(h.acks).toHaveLength(1);
    h.driver.unsubscribeConversation(CID);
    h.driver.subscribeConversation(CID);
    await flush();
    left!();
    await flush();
    expect(socket().frames.filter((f) => f.subscribe || f.unsubscribe).map((f) => (f.subscribe ? 'in' : 'out'))).toEqual(['in', 'out', 'in']);
    expect(h.acks).toHaveLength(2);
    // It counts as subscribed, whatever the late answer said: leaving it says so once more.
    h.driver.unsubscribeConversation(CID);
    expect(socket().frames.filter((f) => f.unsubscribe)).toHaveLength(2);
    expect(h.fallbacks).toEqual([]);
  });

  it('a socket that closes ends the retries; the next one subscribes afresh', async () => {
    const h = start({ subscribe: [{ status: 503 }, okSubscribe(CID)] });
    await online(h);
    socket().closed();
    await vi.advanceTimersByTimeAsync(2_500);
    expect(h.subscribes).toHaveLength(1);
    expect(FakeSocket.all).toHaveLength(2);
    socket().open();
    await flush();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(h.subscribes).toHaveLength(2);
    expect(h.acks).toHaveLength(1);
    expect(h.fallbacks).toEqual([]);
  });

  it('a disconnected driver asks no more', async () => {
    const h = start({ subscribe: [{ status: 503 }] });
    await online(h);
    h.driver.disconnect();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.subscribes).toHaveLength(1);
    expect(h.fallbacks).toEqual([]);
  });
});

describe('the way back', () => {
  it('is reported after the subscribe ack, and never for the first connect', async () => {
    const h = start();
    await online(h);
    expect(h.acks).toEqual([{ channel: channelOf(CID), conversationId: CID, reconnected: false }]);
    expect(h.reconnects()).toBe(0);

    socket().closed();
    await vi.advanceTimersByTimeAsync(2_500);
    let ack: (() => void) | null = null;
    FakeSocket.reply = (f) => {
      if (f.connect) return { connect: { client: 'c2' } };
      if (f.subscribe) { const s = socket(); ack = () => s.push({ id: f.id, subscribe: {} }); }
      return null;
    };
    socket().open();
    await flush();
    // Connected, and not subscribed yet: what is published now would be missed.
    expect(subscribed(socket())).toEqual([channelOf(CID)]);
    expect(h.reconnects()).toBe(0);
    ack!();
    await flush();
    expect(h.acks[1]).toMatchObject({ conversationId: CID, reconnected: true });
    expect(h.reconnects()).toBe(1);
  });

  it('with no conversation open is reported at the connect', async () => {
    const h = start();
    await online(h, null);
    expect(h.reconnects()).toBe(0);
    socket().closed();
    await vi.advanceTimersByTimeAsync(2_500);
    socket().open();
    await flush();
    expect(h.reconnects()).toBe(1);
    // The conversation opened later is new here, not back.
    h.driver.subscribeConversation(CID);
    await flush();
    expect(h.acks).toEqual([{ channel: channelOf(CID), conversationId: CID, reconnected: false }]);
    expect(h.reconnects()).toBe(1);
  });
});

describe('only the socket in use is heard', () => {
  it('a disconnected driver says "idle" once: the late close of its socket says nothing', async () => {
    const h = start();
    await online(h);
    h.states.length = 0;
    h.driver.disconnect();
    expect(h.states).toEqual(['idle']);
    socket().push({ push: { channel: channelOf(CID), pub: { data: { type: 'message', payload: { id: 'm1' } } } } });
    socket().closed();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.states).toEqual(['idle']);
    expect(h.messages).toEqual([]);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it('disconnected while a new connection token is on its way: no socket is opened for it', async () => {
    let answer: ((a: { status: number; body: unknown }) => void) | null = null;
    const pending = new Promise<{ status: number; body: unknown }>((r) => { answer = r; });
    // A token near its end is renewed before the reconnect.
    const h = start({ connect: [pending], expiresInMs: 30_000 });
    await online(h);
    socket().closed();
    await vi.advanceTimersByTimeAsync(3_000);
    h.driver.disconnect();
    h.states.length = 0;
    answer!({ status: 200, body: { vendor: 'centrifugo', token: 'fresh', ws_url: 'wss://rt.test', expires_at: Date.now() + 30 * 60_000 } });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.all).toHaveLength(1);
    expect(h.states).toEqual([]);
  });

  it('a refused connect is given up at once: the next attempt does not wait for that socket to close', async () => {
    let refuse = true;
    FakeSocket.reply = (f) => {
      if (!f.connect) return f.subscribe ? { subscribe: {} } : {};
      return refuse ? { error: { code: 109, message: 'token expired' } } : { connect: { client: 'c1' } };
    };
    const h = start();
    await online(h);
    refuse = false;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(FakeSocket.all).toHaveLength(2);
    socket().open();
    await flush();
    // The refused one's close event comes now: the healthy connection stays.
    h.states.length = 0;
    socket(0).closed();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.states).toEqual([]);
    expect(FakeSocket.all).toHaveLength(2);
    expect(h.acks).toHaveLength(1);
  });
});

describe('a server that went silent', () => {
  /** The server says how often it pings; `{}` is its ping. */
  const pings = (every: number | undefined) => {
    FakeSocket.reply = (f) => (f.connect ? { connect: { client: 'c1', ...(every ? { ping: every, pong: true } : {}) } } : f.subscribe ? { subscribe: {} } : {});
  };

  it('its pings stopped, so the socket is dead: a new one is opened, and the conversation subscribed on it', async () => {
    pings(25);
    const h = start();
    await online(h);
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(25_000);
      socket().push({});
    }
    // Alive, and every ping was answered.
    expect(FakeSocket.all).toHaveLength(1);
    expect(socket().frames.filter((f) => Object.keys(f).length === 0)).toHaveLength(4);
    h.states.length = 0;
    await vi.advanceTimersByTimeAsync(34_000);
    expect(h.states).toEqual([]);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(h.states).toEqual(['reconnecting', 'connecting']);
    expect(FakeSocket.all).toHaveLength(2);
    expect(socket(0).readyState).toBe(2);
    socket().open();
    await flush();
    expect(subscribed(socket())).toEqual([channelOf(CID)]);
    // The browser gives the dead one up much later.
    h.states.length = 0;
    socket(0).closed();
    expect(h.states).toEqual([]);
  });

  it('a message is as good as a ping', async () => {
    pings(25);
    const h = start();
    await online(h);
    for (let i = 0; i < 6; i++) {
      await vi.advanceTimersByTimeAsync(20_000);
      socket().push({ push: { channel: channelOf(CID), pub: { data: { type: 'message', payload: { id: `m${i}` } } } } });
    }
    expect(FakeSocket.all).toHaveLength(1);
    expect(h.messages).toHaveLength(6);
  });

  it('a server that does not ping is never taken for a silent one, and a disconnected driver waits for nothing', async () => {
    pings(undefined);
    const quiet = start();
    await online(quiet);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(FakeSocket.all).toHaveLength(1);
    quiet.driver.disconnect();

    FakeSocket.all = [];
    pings(25);
    const h = start();
    await online(h);
    h.driver.disconnect();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(h.states[h.states.length - 1]).toBe('idle');
    expect(FakeSocket.all).toHaveLength(1);
  });
});
