/**
 * The open conversation over a realtime connection that comes and goes: the
 * shipped runtime.js with the shipped Centrifugo driver, a socket and an API
 * the test answers.
 *
 * The visitor's messages wait while their conversation is being subscribed,
 * and the thread is read from history once: whatever happens on the way,
 * the messages go and every reply ends up in the thread.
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
    shows: (text: string) => (h.panel.textContent || '').split(text).length - 1,
    reads: () => h.historyReads.filter((c) => c === CID).length,
  };
}
const subscribed = (): ApiAnswer => ({ body: { vendor: 'centrifugo', channel: CHANNEL, token: 'sub' } });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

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
