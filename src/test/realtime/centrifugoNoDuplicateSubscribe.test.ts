/**
 * One `subscribe` frame per channel per socket.
 *
 * The operator panel subscribes its channels before the shared socket has
 * finished its CONNECT. openSocket's resubscribeAll then subscribed every
 * placeholder, and each subscribe() call sent its own frame on top, so
 * Centrifugo answered every channel a second time with 105 "already
 * subscribed" (seen in production: four 105s per operator connection). A
 * second subscribe() for the same channel while the first was still in
 * flight (two hooks on the inbox) did the same.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/supabase', () => ({
  supabase: { rpc: async () => ({ data: null, error: null }) },
}));
vi.mock('@/realtime/resolveClientRealtimeProvider', () => ({
  invalidateClientRealtimeCache: vi.fn(),
}));

const WS = 'ws-2222-2222-2222-2222-222222222222';

class MockSocket {
  static instances: MockSocket[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev?: unknown) => void) | null = null;
  onerror: (() => void) | null = null;
  private listeners: Record<string, Array<() => void>> = {};
  sent: Array<{ connect?: unknown; subscribe?: { channel: string }; unsubscribe?: unknown; id?: number }> = [];
  held = new Set<string>();
  alreadySubscribed = 0;
  constructor(public url: string) {
    MockSocket.instances.push(this);
  }
  addEventListener(type: string, cb: () => void): void {
    (this.listeners[type] ||= []).push(cb);
  }
  removeEventListener(): void {}
  private reply(frame: unknown): void {
    queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(frame) }));
  }
  send(data: string): void {
    const frame = JSON.parse(data);
    this.sent.push(frame);
    if (frame.connect) {
      this.reply({ id: frame.id, connect: { client: 'c1' } });
    } else if (frame.subscribe) {
      const channel = frame.subscribe.channel as string;
      if (this.held.has(channel)) {
        this.alreadySubscribed += 1;
        this.reply({ id: frame.id, error: { code: 105, message: 'already subscribed' } });
      } else {
        this.held.add(channel);
        this.reply({ id: frame.id, subscribe: {} });
      }
    } else if (frame.unsubscribe) {
      this.reply({ id: frame.id, unsubscribe: {} });
    }
  }
  triggerOpen(): void {
    this.readyState = 1;
    this.onopen?.();
    (this.listeners.open || []).forEach((cb) => cb());
  }
  close(): void {
    this.readyState = 3;
    this.onclose?.({ code: 1000, reason: 'manual_close' });
  }
}

function channelFor(url: string): string {
  if (url.includes('operator-inbox-subscribe')) return `ws:${WS}:inbox`;
  if (url.includes('operator-presence-subscribe')) return `ws:${WS}:operators`;
  if (url.includes('operator-user-subscribe')) return `ws:${WS}:user:u1`;
  return `ws:${WS}:visitors`;
}

async function flush(times = 40): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
}

describe('CentrifugoClientProvider — no duplicate subscribe frames', () => {
  beforeEach(() => {
    MockSocket.instances = [];
    vi.stubGlobal('WebSocket', MockSocket as unknown as typeof WebSocket);
    vi.stubGlobal('fetch', vi.fn(async (url: RequestInfo | URL) => {
      const u = String(url);
      if (/operator-(inbox|presence|user|visitors)-subscribe/.test(u)) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ vendor: 'centrifugo', channel: channelFor(u), token: 'sub-token', expires_at: Date.now() + 30 * 60_000 }),
        } as unknown as Response;
      }
      return { ok: true, status: 200, json: async () => ({}) } as unknown as Response;
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('subscribes each channel once when they are requested before the socket opens', async () => {
    const { CentrifugoClientProvider } = await import('@/realtime/providers/centrifugo');
    const provider = new CentrifugoClientProvider({
      vendor: 'centrifugo',
      ws_url: 'wss://test.invalid/connection/websocket',
      token: 'initial-token',
      expires_at: Date.now() + 30 * 60_000,
      capabilities: {},
    } as ConstructorParameters<typeof CentrifugoClientProvider>[0]);

    const statuses: Record<string, string> = {};
    type Handlers = Parameters<InstanceType<typeof CentrifugoClientProvider>['subscribe']>[1];
    const handlers = (name: string): Handlers => ({ onStatus: (s: string) => { statuses[name] = s; } }) as Handlers;

    const pending = Promise.all([
      provider.subscribe(`ws:${WS}:inbox`, handlers('inboxA')),
      provider.subscribe(`ws:${WS}:inbox`, handlers('inboxB')),
      provider.subscribe(`ws:${WS}:operators`, handlers('operators')),
      provider.subscribe(`ws:${WS}:user:u1`, handlers('user')),
    ]);
    await flush();
    const socket = MockSocket.instances[0];
    socket.triggerOpen();
    await pending;
    await flush();

    // Remount after the socket is up: reuses the subscription, no frame.
    await provider.subscribe(`ws:${WS}:inbox`, handlers('inboxC'));
    await flush();

    const frames = socket.sent.filter((f) => f.subscribe).map((f) => f.subscribe!.channel).sort();
    expect(frames).toEqual([`ws:${WS}:inbox`, `ws:${WS}:operators`, `ws:${WS}:user:u1`].sort());
    expect(socket.alreadySubscribed).toBe(0);
    expect(statuses).toEqual({ inboxA: 'open', inboxB: 'open', operators: 'open', user: 'open', inboxC: 'open' });
  });
});
