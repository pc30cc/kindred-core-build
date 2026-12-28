/**
 * What a browser gives the tabs of one site to speak with
 * (docs/visitor-widget/P6.md §7), for jsdom, which has neither: a
 * BroadcastChannel, and navigator.locks. Every channel of a name hears the
 * others, never itself, a moment later.
 */
import { vi } from 'vitest';

export class FakeChannel {
  static all: FakeChannel[] = [];
  /** Everything said on any channel, in order. */
  static said: unknown[] = [];
  onmessage: ((e: { origin: string; data: unknown }) => void) | null = null;
  closed = false;
  constructor(readonly name: string) { FakeChannel.all.push(this); }
  postMessage(data: unknown): void {
    if (this.closed) throw new DOMException('closed', 'InvalidStateError');
    FakeChannel.said.push(structuredClone(data));
    const others = FakeChannel.all.filter((c) => c !== this && c.name === this.name);
    void Promise.resolve().then(() => { for (const c of others) if (!c.closed) c.onmessage?.({ origin: location.origin, data: structuredClone(data) }); });
  }
  close(): void { this.closed = true; }
  static reset(): void { FakeChannel.all = []; FakeChannel.said = []; }
  static open(name: string): FakeChannel[] { return FakeChannel.all.filter((c) => c.name === name && !c.closed); }
}

/** One holder at a time for each name, in the order they asked. */
export function fakeLocks() {
  const queue = new Map<string, Promise<unknown>>();
  const asked: string[] = [];
  return {
    asked,
    request(name: string, fn: () => unknown): Promise<unknown> {
      asked.push(name);
      const turn = (queue.get(name) ?? Promise.resolve()).then(() => fn());
      queue.set(name, turn.catch(() => undefined));
      return turn;
    },
  };
}

const listeners: Array<Parameters<typeof window.addEventListener>> = [];
/** Both of them in this page. What the widgets of the test listen to on `window` is kept, for leave(). */
export function withTabs(): { locks: ReturnType<typeof fakeLocks> } {
  FakeChannel.reset();
  vi.stubGlobal('BroadcastChannel', FakeChannel);
  const locks = fakeLocks();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: locks });
  const add = window.addEventListener.bind(window);
  vi.spyOn(window, 'addEventListener').mockImplementation((...args: Parameters<typeof window.addEventListener>) => { listeners.push(args); add(...args); });
  return { locks };
}
export function withoutTabs(): void {
  vi.stubGlobal('BroadcastChannel', undefined);
  Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
}
/** The end of a test: its widgets are on a page that is gone, and no bell of theirs is still to ring. */
export async function leave(): Promise<void> {
  vi.useRealTimers();
  await new Promise((r) => setTimeout(r, 210));
  for (const args of listeners.splice(0)) window.removeEventListener(...(args as Parameters<typeof window.removeEventListener>));
  for (const channel of FakeChannel.all) channel.close();
  withoutTabs();
  delete (window as unknown as Record<string, unknown>).AudioContext;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
}
