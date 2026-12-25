/**
 * The visitor's place in the queue where the template does not have it by
 * itself (the option `queuePlace`, docs/visitor-widget/P1.md §7), with the
 * SHIPPED runtime.js, runtime-queue.js, runtime-late.js and the real renderers
 * and extras (coreFeaturesHarness.ts): `default` through Core's small module,
 * t2 through its extras. Off, nothing is loaded and nothing asked. (t1's:
 * queuePlace.test.ts.)
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, resetWindow, type ApiAnswer, type BootOptions, type Harness } from './coreFeaturesHarness';

let hidden = false;
let booted: Harness[] = [];
beforeEach(() => {
  resetWindow();
  hidden = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  // A widget left open would go on asking through the next test's network.
  booted.forEach((h) => h.runtime.close());
  booted = [];
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (document as unknown as Record<string, unknown>).hidden;
  delete (document as unknown as Record<string, unknown>).visibilityState;
});

const T = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const visitor = { id: 'v1', role: 'visitor', sender_type: 'contact', text: 'سلام', time: T(3), conversation_id: 'c1' };
const queued = (reason?: string) => ({
  id: 'q1', role: 'system', sender_type: 'system', text: 'In the queue.', time: T(2), conversation_id: 'c1',
  metadata: { kind: 'routing_in_queue', ...(reason ? { reason } : {}) },
});
const joined = { id: 'j1', role: 'system', sender_type: 'system', text: 'x', time: T(0), conversation_id: 'c1', metadata: { kind: 'routing_agent_joined', agent_name: 'سارا' } };
const ON: Record<string, Record<string, unknown>> = {
  default: { templateOptions: { queuePlace: true }, modules: { queue: 'https://cdn.test/widget/runtime-queue.12345678.js' } },
  t2: { templateOptions: { queuePlace: true } },
};

function start(renderer: 'default' | 't2', answers: Array<ApiAnswer | 'fail'>, opts: BootOptions = {}): Harness {
  let i = 0;
  const h = boot({
    renderer, realtime: true,
    conversations: [{ id: 'c1' }],
    history: { c1: [visitor, queued()] },
    api: (u) => {
      if (!u.includes('/api/widget/queue?')) return undefined;
      const a = answers[Math.min(i++, answers.length - 1)];
      return a === 'fail' ? Promise.reject(new Error('offline')) as unknown as ApiAnswer : a;
    },
    ...opts,
    config: { ...ON[renderer], ...opts.config },
  });
  booted.push(h);
  return h;
}
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
async function open(h: Harness) {
  await tick(600);
  h.runtime.__test.openConversation('c1');
  await tick(100);
}
const asks = (h: Harness) => h.fetches.filter((u) => u.includes('/api/widget/queue?'));
/** What the visitor reads of their place: default's second line, t2's own row. */
const place = (h: Harness) => h.q('.wy-queue, [data-queue-place]')?.textContent ?? null;

for (const renderer of ['default', 't2'] as const) {
  describe(renderer, () => {
    it('asked at once, then every 30 s; the line says the place and the wait, and follows them', async () => {
      const h = start(renderer, [{ body: { position: 3, wait_minutes: 4 } }, { body: { position: 1, wait_minutes: null } }]);
      await open(h);
      expect(asks(h)).toEqual([expect.stringMatching(/workspace_id=ws-test&conversation_id=c1$/)]);
      expect(place(h)).toBe('نوبت شما در صف: ۳، حدود ۴ دقیقه');
      await tick(29_000);
      expect(asks(h)).toHaveLength(1);
      await tick(1_500);
      expect(asks(h)).toHaveLength(2);
      expect(place(h)).toBe('نوبت شما در صف: ۱');
    });

    it('nobody online: the place without minutes', async () => {
      const h = start(renderer, [{ body: { position: 2, wait_minutes: 5 } }], { history: { c1: [visitor, queued('nobody_online')] } });
      await open(h);
      expect(place(h)).toBe('نوبت شما در صف: ۲');
    });

    it('an operator joins, or the server knows no place: the line goes back, and nothing more is asked', async () => {
      const h = start(renderer, [{ body: { position: 2 } }]);
      await open(h);
      expect(place(h)).not.toBeNull();
      h.emitMessages([joined]);
      await tick(100);
      expect(place(h)).toBeNull();
      await tick(120_000);
      expect(asks(h)).toHaveLength(1);

      resetWindow();
      vi.restoreAllMocks();
      const none = start(renderer, [{ body: { position: null } }]);
      await open(none);
      await tick(120_000);
      expect(asks(none)).toHaveLength(1);
      expect(place(none)).toBeNull();
    });

    it('a closed panel or a hidden page pauses it; back, it asks at once; a failed ask keeps what was shown', async () => {
      const h = start(renderer, [{ body: { position: 2 } }, 'fail']);
      await open(h);
      h.runtime.close();
      await tick(90_000);
      expect(asks(h)).toHaveLength(1);
      h.runtime.open();
      await tick(100);
      expect(asks(h)).toHaveLength(2);
      expect(place(h)).toBe('نوبت شما در صف: ۲');
      hidden = true;
      document.dispatchEvent(new Event('visibilitychange'));
      await tick(90_000);
      const before = asks(h).length;
      hidden = false;
      document.dispatchEvent(new Event('visibilitychange'));
      await tick(100);
      expect(asks(h).length).toBe(before + 1);
    });

    it('off: nothing asked, no module, the line as it was', async () => {
      const h = start(renderer, [{ body: { position: 2 } }], { config: { templateOptions: {}, modules: {} } });
      await open(h);
      await tick(60_000);
      expect(asks(h)).toEqual([]);
      expect(h.scripts.some((s) => s.includes('runtime-queue'))).toBe(false);
      expect(place(h)).toBeNull();
      expect(h.q('.msg-system-pill, .msg-row.system')).not.toBeNull();
    });

    it('no queued line in the thread: nothing asked, no module', async () => {
      const h = start(renderer, [{ body: { position: 2 } }], { history: { c1: [visitor] } });
      await open(h);
      await tick(60_000);
      expect(asks(h)).toEqual([]);
      expect(h.scripts.some((s) => s.includes('runtime-queue'))).toBe(false);
    });
  });
}

it('default: a module that cannot load leaves the line as it was', async () => {
  const h = start('default', [{ body: { position: 2 } }], { queue: 'fail' });
  await open(h);
  await tick(60_000);
  expect(asks(h)).toEqual([]);
  expect(place(h)).toBeNull();
  expect(h.scripts.some((s) => s.includes('runtime-ext'))).toBe(false);
});
