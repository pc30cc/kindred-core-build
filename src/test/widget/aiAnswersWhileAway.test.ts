/**
 * An AI that answers only while the team is away ("auto-reply when operators
 * are offline"). With the team online the server says it does not answer
 * (/config `aiAgent`), so the visitor is asked for their details first, as
 * with an AI that never answers visitors, and no thinking dots follow. The
 * widget's own refresh of the availability carries the change to a page that
 * is open.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, flush, resetWindow, typeInto, type Harness } from './coreFeaturesHarness';

const ANSWERS = { suppressGreeting: true, visitorFacing: true, introCapable: true };
const SILENT = { suppressGreeting: false, visitorFacing: false, introCapable: false };
const aiAgent = (says: typeof ANSWERS) => ({ enabled: true, mode: 'auto_reply_when_offline', introEnabled: true, providerReady: true, ...says });
const team = (state: 'online' | 'offline') => ({ state, reason: 'x', offline_mode: 'capture_message', labels: {}, next_open_at: null });
const identity = { identity_state: 'anonymous', contact: null, prechat: { ask_name: true, ask_email: true, timing: 'after_handoff' } };
/** The composer is on the screen (the full first form is drawn without it). */
const composes = (h: Harness) => { const bar = h.q('.input-bar'); return !!bar && bar.style.display !== 'none'; };
const intros = (h: Harness) => h.posts.filter((p) => p.url.endsWith('/api/widget/ai-agent/intro')).length;

const START = new Date(2026, 9, 19, 8, 58);
let recheck: (() => void) | null = null;
const later = async (minutes: number) => {
  vi.setSystemTime(new Date(START.getTime() + minutes * 60_000));
  recheck!();
  await flush(20);
};

async function chat(config: Record<string, unknown>, now?: Record<string, unknown>): Promise<Harness> {
  const h = boot({
    renderer: 'default',
    config,
    identity,
    api: (u) => (now && u.includes('/api/widget/availability') ? { body: now } : undefined),
  });
  await flush(20);
  h.runtime.setTab('chat');
  await flush(20);
  return h;
}

beforeEach(() => {
  resetWindow();
  vi.useFakeTimers({ toFake: ['Date'], now: START });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
  // createPresence's 60 s re-check, run by hand.
  const realInterval = globalThis.setInterval;
  vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms === 60_000 && /publish\(\)/.test(String(fn))) { recheck = fn; return 0; }
    return realInterval(fn, ms, ...rest);
  }) as unknown as typeof setInterval);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  recheck = null;
});

describe('an AI that answers only while the team is away', () => {
  it('the team online: the first form at once, no greeting of the AI', async () => {
    const h = await chat({ availability: team('online'), aiAgent: aiAgent(SILENT) });
    expect(h.q('[data-prechat-submit]')).not.toBeNull();
    expect(composes(h)).toBe(false);
    expect(intros(h)).toBe(0);
  });

  it('the last operator leaves while the page is open: the AI speaks first', async () => {
    const h = await chat({ availability: team('online'), aiAgent: aiAgent(SILENT) }, { availability: team('offline'), ai_agent: ANSWERS });
    await later(4);
    expect(h.q('[data-prechat-submit], [data-fb="message"]')).toBeNull();
    expect(composes(h)).toBe(true);
    expect(intros(h)).toBe(1);
  });

  it('the first operator comes while the page is open: the first form, not an AI that is silent now', async () => {
    const h = await chat({ availability: team('offline'), aiAgent: aiAgent(ANSWERS) }, { availability: team('online'), ai_agent: SILENT });
    expect(composes(h)).toBe(true);
    await later(4);
    expect(h.q('[data-prechat-submit]')).not.toBeNull();
    expect(composes(h)).toBe(false);
  });

  it('a first form being filled in stays under the visitor when the team leaves', async () => {
    const h = await chat({ availability: team('online'), aiAgent: aiAgent(SILENT) }, { availability: team('offline'), ai_agent: ANSWERS });
    const name = h.q<HTMLInputElement>('[data-prechat="name"]')!;
    typeInto(name, 'علی');
    await later(4);
    expect(h.q('[data-prechat="name"]')).toBe(name);
    expect(name.value).toBe('علی');
  });

  it('an answer that does not speak of the AI changes nothing about it (an older server, another mode)', async () => {
    const h = await chat({ availability: team('online'), aiAgent: aiAgent(ANSWERS) }, { availability: team('offline') });
    await later(4);
    expect(h.q('[data-prechat-submit], [data-fb="message"]')).toBeNull();
    expect(composes(h)).toBe(true);
  });
});
