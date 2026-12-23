/**
 * Smart Engagement's loop on the visitor's page, over time: the SHIPPED
 * public/widget/smart-engine.js (the engine and, after it,
 * src/lib/widget/smartClient.js) started with a host, on a clock the test
 * moves.
 *
 *   - an AI nudge request that failed waits like an answered one, it is not
 *     sent again on the next pass.
 *
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { JSDOM } from 'jsdom';

const BUNDLE = readFileSync(resolve(process.cwd(), 'public/widget/smart-engine.js'), 'utf8');
const SESSION = 'gs:smart:v1:ws-1:session';

type Dict = Record<string, unknown>;
type Mode = 'launcher_nudge' | 'open_widget' | 'home_card' | 'chat_message' | 'announcement';
interface Surface { id: string; onDismiss: () => void; onCta: () => void }

function rule(mode: Mode, over: Dict = {}) {
  return {
    id: 'r1', version: 1, status: 'active', priority: 1,
    trigger_config: { type: 'page_load' }, schedule_config: {},
    audience_config: { match: 'all', conditions: [], groups: [] },
    frequency_config: { mode: 'once_per_session' },
    content_config: { default_locale: 'fa', locales: { fa: { title: '', body: 'ارسال رایگان', cta_label: 'گفتگو' } } },
    presentation_config: { mode, dismissible: true, action: 'open_chat' },
    behavior_config: { auto_hide_seconds: 30 },
    ...over,
  };
}

const doms: JSDOM[] = [];
afterEach(() => { while (doms.length) doms.pop()!.window.close(); });

function visit(opts: { rules?: Dict[]; ai?: boolean; answer?: () => Promise<unknown>; url?: string } = {}) {
  const dom = new JSDOM('<!doctype html><title>Shoes</title><body></body>', { url: opts.url || 'https://shop.example/shoes', runScripts: 'outside-only', pretendToBeVisual: true });
  doms.push(dom);
  const win = dom.window as unknown as Dict & {
    eval(src: string): void; document: Document; sessionStorage: Storage; history: History;
    __gs_smart_start: (host: Dict, config: Dict) => void; dispatchEvent(ev: unknown): void; Event: typeof Event;
  };
  // The page's timers, on a clock the test moves.
  let now = 0;
  let seq = 0;
  const timers = new Map<number, { at: number; every: number; fn: () => void }>();
  win.setTimeout = (fn: () => void, ms = 0) => { timers.set(++seq, { at: now + ms, every: 0, fn }); return seq; };
  win.setInterval = (fn: () => void, ms: number) => { timers.set(++seq, { at: now + ms, every: ms, fn }); return seq; };
  win.clearTimeout = win.clearInterval = (id: number) => { timers.delete(id); };
  const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  async function advance(ms: number) {
    const end = now + ms;
    for (;;) {
      let next = 0;
      for (const [id, t] of timers) if (t.at <= end && (!next || t.at < timers.get(next)!.at)) next = id;
      if (!next) break;
      const t = timers.get(next)!;
      now = Math.max(now, t.at);
      if (t.every) t.at += t.every; else timers.delete(next);
      t.fn();
      await flush();
    }
    now = end;
    await flush();
  }

  const posts: Array<{ url: string; body: Dict }> = [];
  win.fetch = (url: string, init: { body: string }) => {
    posts.push({ url, body: JSON.parse(init.body) });
    if (/nudge\/evaluate$/.test(url)) return (opts.answer || (() => Promise.resolve({ ok: true, json: () => Promise.resolve({ decision: 'suppress' }) })))();
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  };
  win.eval(BUNDLE);
  const shell = win.document.createElement('div');
  win.document.body.appendChild(shell);
  const listeners: Array<() => void> = [];
  let loaded = false;
  const surfaces: Surface[] = [];
  const host: Dict = {
    startedAt: Date.now() - 60_000,
    configData: { _apiBase: 'https://api.test', locale: 'fa', position: 'bottom-right', templateId: 'default', brandName: 'نیلوفر' },
    workspaceId: 'ws-1', isOpen: () => false, runtimeLoaded: () => loaded, sessionToken: () => 'tok-1',
    shellContentEl: () => shell, visitorIsNew: () => false, online: () => true,
    warn: vi.fn(), log: () => {}, tracks: () => true, vh: (h: Dict) => h,
    recoverPost: vi.fn(() => Promise.resolve({ ok: true })),
    lt: (k: string) => k, widgetLang: () => 'fa', detectBrowser: () => 'Chrome', detectOS: () => 'macOS',
    injectPresentationFonts: () => {}, onOpenIntent: () => {}, isPhoneViewport: () => false,
    preloadRuntimeForSmart: vi.fn(), triggerOpen: vi.fn(),
    onHistoryChange: (cb: () => void) => { listeners.push(cb); },
  };
  win.__gs_smart_start(host, { smart: { rules: opts.rules || [], aiProactive: { enabled: !!opts.ai, mode: 'active' } } });
  return {
    advance, flush, posts,
    evaluations: () => posts.filter((p) => /nudge\/evaluate$/.test(p.url)),
    shownEvents: () => posts.filter((p) => p.body.event_type === 'shown'),
    bubbles: () => Array.from(shell.querySelectorAll('.smart-nudge:not(.leaving)')) as HTMLElement[],
    surfaces,
    session: () => JSON.parse(win.sessionStorage.getItem(SESSION)!) as { pages: number; rules: Record<string, number> },
    /** The runtime's files are in: it takes surfaces from now on. */
    runtimeArrives() {
      loaded = true;
      win.__gs_runtime = { _instance: {
        showSmart: (s: Surface) => { surfaces.push(s); return true; },
        hideSmart: () => {},
        getSmartInteractionState: () => ({ widgetOpen: false, conversationActive: false, callActive: false, prechatOpen: false, visitorTyping: false, visitorReplied: false }),
        onSmartInteractionChange: () => () => {},
      } };
    },
    /** A router's or a script's history call, as the loader's shared patch reports it. */
    history(fn: 'pushState' | 'replaceState', address?: string) {
      win.history[fn]({ k: Math.random() }, '', address);
      listeners.forEach((l) => l());
    },
    popstate() { win.dispatchEvent(new win.Event('popstate')); },
  };
}

describe('an AI nudge request that failed', () => {
  const FAILURES: Array<[string, () => Promise<unknown>]> = [
    ['never reached the server', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['got a page that is not JSON', () => Promise.resolve({ ok: false, status: 503, json: () => Promise.reject(new SyntaxError('Unexpected token <')) })],
  ];
  it.each(FAILURES)('%s: waits as after an answer, not until the next second', async (_name, answer) => {
    const page = visit({ ai: true, answer });
    await page.advance(20_000);
    expect(page.evaluations()).toHaveLength(1);
    // Another page is another context, asked about once too.
    page.history('pushState', '/shoes/red');
    await page.advance(20_000);
    expect(page.evaluations().length).toBeLessThanOrEqual(2);
  });

  it('an answered one is asked once, as before', async () => {
    const page = visit({ ai: true });
    await page.advance(20_000);
    expect(page.evaluations()).toHaveLength(1);
  });
});
