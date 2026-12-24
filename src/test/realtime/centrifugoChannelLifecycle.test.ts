/**
 * The life of a channel on the panel's Centrifugo connection: every new
 * socket joins with a new channel token, a channel the server takes away or
 * that could not be joined is joined again while the socket lives, 'open' is
 * said only for a channel that is really held, a 403 is final, one socket at a
 * time, and a refresh that failed is tried again before the token runs out.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RealtimeHandlers, RealtimeNegotiation } from '@/realtime/types';

vi.mock('@/realtime/resolveClientRealtimeProvider', () => ({ invalidateClientRealtimeCache: vi.fn() }));

const WS = '11111111-1111-4111-8111-111111111111';
const INBOX = `ws:${WS}:inbox`;
const VISITORS = `ws:${WS}:visitors`;
const TTL = 30 * 60_000;
const ROTATION = TTL - 120_000;

interface Frame {
  id: number;
  connect?: { token: string };
  subscribe?: { channel: string; token: string };
  unsubscribe?: { channel: string };
}

class FakeSocket {
  static all: FakeSocket[] = [];
  static refuseSubscribe: { code: number; message: string } | null = null;
  readyState = 0;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev?: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  sent: Frame[] = [];
  private openers: Array<() => void> = [];
  constructor(public url: string) { FakeSocket.all.push(this); }
  addEventListener(type: string, cb: () => void) { if (type === 'open') this.openers.push(cb); }
  removeEventListener() {}
  private say(frame: unknown) { queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(frame) })); }
  send(raw: string) {
    const frame = JSON.parse(raw) as Frame;
    this.sent.push(frame);
    if (frame.connect) this.say({ id: frame.id, connect: {} });
    else if (frame.subscribe) {
      const error = FakeSocket.refuseSubscribe;
      this.say(error ? { id: frame.id, error } : { id: frame.id, subscribe: {} });
    } else if (frame.unsubscribe) this.say({ id: frame.id, unsubscribe: {} });
  }
  open() { this.readyState = 1; this.openers.forEach((cb) => cb()); }
  close() { this.lost(1000); }
  lost(code = 1006) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ code });
  }
  push(push: unknown) { this.onmessage?.({ data: JSON.stringify({ push }) }); }
  joins(channel: string) { return this.sent.filter((f) => f.subscribe?.channel === channel).map((f) => f.subscribe!.token); }
}

type Route = 'operator-connect' | 'operator-inbox-subscribe' | 'operator-visitors-subscribe' | 'operator-user-subscribe';
let asked: Array<{ route: string; at: number }>;
let status: Partial<Record<Route, number>>;
let hold: Partial<Record<Route, Promise<void>>>;
let minted: number;

const askedFor = (route: Route) => asked.filter((a) => a.route === route).length;
const sockets = () => FakeSocket.all;
const last = () => FakeSocket.all[FakeSocket.all.length - 1];

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, 'random').mockReturnValue(0.5); // no jitter
  FakeSocket.all = [];
  FakeSocket.refuseSubscribe = null;
  asked = [];
  status = {};
  hold = {};
  minted = 0;
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const route = String(url).split('/').pop() as Route;
    asked.push({ route, at: Date.now() });
    const code = status[route] ?? 200;
    await hold[route];
    minted += 1;
    const channel = route === 'operator-inbox-subscribe' ? INBOX
      : route === 'operator-user-subscribe' ? `ws:${WS}:user:me` : VISITORS;
    const body = route === 'operator-connect'
      ? { vendor: 'centrifugo', ws_url: `wss://node-${minted}.invalid/c`, token: `conn-${minted}`, expires_at: Date.now() + TTL }
      : { vendor: 'centrifugo', channel, token: `channel-${minted}`, expires_at: Date.now() + TTL };
    return { ok: code < 300, status: code, json: async () => body };
  }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

async function panel() {
  const { CentrifugoClientProvider } = await import('@/realtime/providers/centrifugo');
  const provider = new CentrifugoClientProvider({
    vendor: 'centrifugo', ws_url: 'wss://node-0.invalid/c', token: 'conn-0', expires_at: Date.now() + TTL,
  } as RealtimeNegotiation);
  const listen = async (channel: string, handlers: RealtimeHandlers = {}) => {
    const said: string[] = [];
    const joined = provider.subscribe(channel, {
      ...handlers,
      onStatus: (s, info) => said.push(info?.reason === 'refused' ? 'refused' : s),
    });
    await vi.advanceTimersByTimeAsync(0);
    if (last().readyState === 0) last().open();
    await vi.advanceTimersByTimeAsync(0);
    return { said, sub: await joined };
  };
  return { provider, listen };
}

/** Let the planned rotation happen and open the socket it moves to. */
async function rotate() {
  const before = sockets().length;
  await vi.advanceTimersByTimeAsync(ROTATION + 1_000);
  expect(sockets().length).toBe(before + 1);
  last().open();
  await vi.advanceTimersByTimeAsync(0);
}

describe('a channel follows the socket and the server', () => {
  it('the end of a connection whose person has other rights now has them read again', async () => {
    const { onAccessDoubt } = await import('@/lib/accessWatch');
    const heard = vi.fn();
    const off = onAccessDoubt('rights', heard);
    const { listen } = await panel();
    await listen(INBOX);
    last().lost(1006);
    expect(heard).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    last().open();
    await vi.advanceTimersByTimeAsync(0);
    last().lost(4100);
    expect(heard).toHaveBeenCalledTimes(1);
    off();
  });

  it('is joined with a new token on every new socket', async () => {
    const { listen } = await panel();
    const { said } = await listen(INBOX);
    await rotate();
    const [first] = sockets()[0].joins(INBOX);
    const [second] = sockets()[1].joins(INBOX);
    expect(second).toBeTruthy();
    expect(second).not.toBe(first);
    expect(said).toEqual(['connecting', 'open', 'closed', 'connecting', 'open']);
  });

  it('is joined again, with a new token, when the server takes it away', async () => {
    const { listen } = await panel();
    const { said } = await listen(INBOX);
    const other = await listen(VISITORS);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    said.length = 0;
    other.said.length = 0;
    last().push({ channel: INBOX, unsubscribe: { code: 2501, reason: 'expired' } });
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets()).toHaveLength(1);
    const tokens = last().joins(INBOX);
    expect(tokens).toHaveLength(2);
    expect(tokens[1]).not.toBe(tokens[0]);
    expect(said).toEqual(['closed', 'open']);
    expect(other.said).toEqual([]);
  });

  it('is not joined in a tight loop when it is taken away at once every time', async () => {
    const { listen } = await panel();
    await listen(INBOX);
    for (let s = 0; s < 60; s++) {
      if (last().joins(INBOX).length) last().push({ channel: INBOX, unsubscribe: { code: 2500 } });
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(last().joins(INBOX).length).toBeLessThan(8);
  });

  it('says open only once it is held, and is tried again on a healthy socket', async () => {
    const { listen } = await panel();
    status['operator-inbox-subscribe'] = 503;
    const { said } = await listen(INBOX);
    expect(said).toEqual(['connecting', 'error']);
    status = {};
    await vi.advanceTimersByTimeAsync(3_000);
    expect(sockets()).toHaveLength(1);
    expect(last().joins(INBOX)).toHaveLength(1);
    expect(said).toEqual(['connecting', 'error', 'open']);
  });

  it('is not called open after a reconnect that could not join it', async () => {
    const { listen } = await panel();
    const inbox = await listen(INBOX);
    const visitors = await listen(VISITORS);
    status['operator-inbox-subscribe'] = 503;
    last().lost();
    await vi.advanceTimersByTimeAsync(1_000);
    inbox.said.length = 0;
    visitors.said.length = 0;
    last().open();
    await vi.advanceTimersByTimeAsync(0);
    expect(visitors.said).toEqual(['open']);
    expect(inbox.said).toEqual(['error']);
    status = {};
    await vi.advanceTimersByTimeAsync(3_000);
    expect(inbox.said[inbox.said.length - 1]).toBe('open');
  });

  it('is tried again when the server refuses the subscribe itself, without dropping the socket', async () => {
    const { listen } = await panel();
    const visitors = await listen(VISITORS);
    FakeSocket.refuseSubscribe = { code: 100, message: 'internal server error' };
    const { said } = await listen(INBOX);
    expect(said).toEqual(['connecting', 'error']);
    FakeSocket.refuseSubscribe = null;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(said[said.length - 1]).toBe('open');
    expect(sockets()).toHaveLength(1);
    expect(visitors.said).toEqual(['connecting', 'open']);
  });

  it('refused with "permission denied", negotiates the connection once more, then only tries again', async () => {
    const { listen } = await panel();
    FakeSocket.refuseSubscribe = { code: 103, message: 'permission denied' };
    const { said } = await listen(INBOX);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(askedFor('operator-connect')).toBe(1);
    expect(sockets()).toHaveLength(2);
    // Still refused as the person signed in now: that socket stays.
    last().open();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(last().sent.find((f) => f.connect)!.connect!.token).not.toBe('conn-0');
    expect(askedFor('operator-connect')).toBe(1);
    expect(sockets()).toHaveLength(2);
    expect(last().joins(INBOX).length).toBeGreaterThan(3);
    FakeSocket.refuseSubscribe = null;
    await vi.advanceTimersByTimeAsync(90_000);
    expect(said[said.length - 1]).toBe('open');
  });

  it('takes a 403 as final on that socket, and asks once more on the next one', async () => {
    const { listen } = await panel();
    await listen(VISITORS);
    status['operator-inbox-subscribe'] = 403;
    const { said } = await listen(INBOX);
    expect(said).toEqual(['connecting', 'refused']);
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(askedFor('operator-inbox-subscribe')).toBe(1);
    last().lost();
    await vi.advanceTimersByTimeAsync(1_000);
    last().open();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(askedFor('operator-inbox-subscribe')).toBe(2);
  });

  it('never joins a channel the server named differently from the one asked for', async () => {
    const { listen } = await panel();
    const { said } = await listen(`ws:${WS}:user:someone-else`);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(last().sent.some((f) => f.subscribe)).toBe(false);
    expect(said).toEqual(['connecting', 'refused']);
  });

  it('left while its token was on the way, is not joined', async () => {
    const { provider, listen } = await panel();
    await listen(VISITORS);
    let answer!: () => void;
    hold['operator-inbox-subscribe'] = new Promise((r) => { answer = r; });
    const first = provider.subscribe(INBOX, {});
    await vi.advanceTimersByTimeAsync(0);
    answer();
    (await first).unsubscribe();
    await vi.advanceTimersByTimeAsync(0);
    const frames = last().sent.filter((f) => (f.subscribe ?? f.unsubscribe)?.channel === INBOX);
    // Joined and left, or never joined: not held at the end.
    expect(frames.length === 0 || !!frames[frames.length - 1].unsubscribe).toBe(true);
  });
});

describe('the connection', () => {
  it('negotiates afresh and joins with new tokens when the server ends it', async () => {
    const { listen } = await panel();
    await listen(INBOX);
    await vi.advanceTimersByTimeAsync(60_000);
    last().lost(3503);
    await vi.advanceTimersByTimeAsync(1_000);
    last().open();
    await vi.advanceTimersByTimeAsync(0);
    expect(askedFor('operator-connect')).toBe(1);
    expect(last().sent.find((f) => f.connect)!.connect!.token).not.toBe('conn-0');
    expect(last().joins(INBOX)[0]).not.toBe(sockets()[0].joins(INBOX)[0]);
  });

  it('refused after such an end, stops asking and says so', async () => {
    const { listen } = await panel();
    const { said } = await listen(INBOX);
    status['operator-connect'] = 403;
    last().lost(3503);
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(askedFor('operator-connect')).toBe(1);
    expect(sockets()).toHaveLength(1);
    expect(said[said.length - 1]).toBe('refused');
  });

  it('is not made again in a tight loop when the server ends it at once every time', async () => {
    const { listen } = await panel();
    await listen(INBOX);
    for (let s = 0; s < 120; s++) {
      if (last().readyState === 0) { last().open(); await vi.advanceTimersByTimeAsync(0); last().lost(3503); }
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(askedFor('operator-connect')).toBeLessThan(8);
  });

  it('is one socket, whoever subscribes while a reconnect negotiates', async () => {
    const { provider, listen } = await panel();
    const typed: unknown[] = [];
    await listen(INBOX, { onTyping: (p) => typed.push(p) });
    let answer!: () => void;
    hold['operator-connect'] = new Promise((r) => { answer = r; });
    last().lost();
    await vi.advanceTimersByTimeAsync(700);
    const second = provider.subscribe(VISITORS, {});
    await vi.advanceTimersByTimeAsync(2_000);
    answer();
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets()).toHaveLength(2);
    last().open();
    await vi.advanceTimersByTimeAsync(5_000);
    await second;
    expect(sockets()).toHaveLength(2);
    expect(last().joins(INBOX)).toHaveLength(1);
    expect(last().joins(VISITORS)).toHaveLength(1);
    last().push({ channel: INBOX, pub: { data: { type: 'typing', payload: {} } } });
    expect(typed).toHaveLength(1);
  });

  it('is one socket when a new negotiation names another node', async () => {
    const { listen } = await panel();
    await listen(INBOX);
    const { CentrifugoClientProvider } = await import('@/realtime/providers/centrifugo');
    const later = new CentrifugoClientProvider({
      vendor: 'centrifugo', ws_url: 'wss://node-9.invalid/c', token: 'conn-9', expires_at: Date.now() + TTL,
    } as RealtimeNegotiation);
    await later.subscribe(VISITORS, {});
    expect(sockets()).toHaveLength(1);
    expect(last().joins(VISITORS)).toHaveLength(1);
  });

  it('tries a failed refresh again while the old token still holds', async () => {
    const { listen } = await panel();
    const { said } = await listen(INBOX);
    status['operator-connect'] = 503;
    await vi.advanceTimersByTimeAsync(ROTATION + 1);
    expect(askedFor('operator-connect')).toBe(1);
    expect(said).toEqual(['connecting', 'open']);
    status = {};
    await vi.advanceTimersByTimeAsync(31_000);
    expect(askedFor('operator-connect')).toBe(2);
    expect(sockets()).toHaveLength(2);
  });

  it('is closed when the last subscriber leaves, and opens nothing after', async () => {
    const { listen } = await panel();
    const a = await listen(INBOX);
    const b = await listen(VISITORS);
    a.sub.unsubscribe();
    a.sub.unsubscribe();
    expect(last().readyState).toBe(1);
    b.sub.unsubscribe();
    expect(last().readyState).toBe(3);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(sockets()).toHaveLength(1);
    expect(askedFor('operator-connect')).toBe(0);
  });
});
