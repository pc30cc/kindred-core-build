/**
 * Smart Engagement's loop on the visitor's page, over time: the SHIPPED
 * public/widget/smart-engine.js (the engine and, after it,
 * src/lib/widget/smartClient.js) started with a host, on a clock the test
 * moves.
 *
 *   - an AI nudge request that failed waits like an answered one, it is not
 *     sent again on the next pass;
 *   - a message meant for the panel is shown once, however long the runtime
 *     takes, and only on the page it was picked for;
 *   - a new page is a new address, not every history call;
 *   - a page is scrolled by the visitor, or short once it has settled, not
 *     short while it still loads;
 *   - a card in the open panel holds the others back while the panel is open,
 *     a message the panel refused does not;
 *   - a tablet is a tablet, whatever its browser calls itself;
 *   - "once a day" is the visitor's own day, as the week is;
 *   - an event outlives the page it happened on: a rule's button may open
 *     the next one;
 *   - a browser that keeps nothing of the site's still runs the messages.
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

interface Visit {
  rules?: Dict[]; ai?: boolean; aiConfig?: Dict; answer?: () => Promise<unknown>; url?: string;
  /** When the page opened (UTC ms), if not now. */
  at?: number;
  /** Before the engine starts: the browser this page runs in. */
  browser?: (win: Window & typeof globalThis) => void;
  /** The runtime is there when the engine starts, and reports this. */
  runtime?: { widgetOpen?: boolean; conversationActive?: boolean };
}
function visit(opts: Visit = {}) {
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
  const PageDate = win.Date as DateConstructor;
  const opened = opts.at ?? Date.now();
  win.Date = class extends PageDate {
    constructor(...at: [] | [string]) { super(at.length ? at[0] : opened + now); }
    static now() { return opened + now; }
  };
  opts.browser?.(dom.window as unknown as Window & typeof globalThis);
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

  const posts: Array<{ url: string; body: Dict; keepalive: boolean }> = [];
  win.fetch = (url: string, init: { body: string; keepalive?: boolean }) => {
    posts.push({ url, body: JSON.parse(init.body), keepalive: init.keepalive === true });
    if (/nudge\/evaluate$/.test(url)) return (opts.answer || (() => Promise.resolve({ ok: true, json: () => Promise.resolve({ decision: 'suppress' }) })))();
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  };
  win.eval(BUNDLE);
  const shell = win.document.createElement('div');
  win.document.body.appendChild(shell);
  const listeners: Array<() => void> = [];
  let loaded = false;
  let online = false;
  let asked = 0;
  const surfaces: Surface[] = [];
  let state = { widgetOpen: false, conversationActive: false, callActive: false, prechatOpen: false, visitorTyping: false, visitorReplied: false, ...opts.runtime };
  let onChange: (s: typeof state) => void = () => {};
  const host: Dict = {
    startedAt: opened - 60_000,
    configData: { _apiBase: 'https://api.test', locale: 'fa', position: 'bottom-right', templateId: 'default', brandName: 'نیلوفر' },
    workspaceId: 'ws-1', isOpen: () => state.widgetOpen, runtimeLoaded: () => loaded, sessionToken: () => 'tok-1',
    shellContentEl: () => shell, visitorIsNew: () => false, online: () => online,
    warn: vi.fn(), log: () => {}, tracks: () => true, vh: (h: Dict) => h,
    recoverPost: vi.fn(() => Promise.resolve({ ok: true })),
    lt: (k: string) => k, widgetLang: () => 'fa', detectBrowser: () => 'Chrome', detectOS: () => 'macOS',
    injectPresentationFonts: () => {}, onOpenIntent: () => {}, isPhoneViewport: () => false,
    preloadRuntimeForSmart: vi.fn(), triggerOpen: vi.fn(),
    onHistoryChange: (cb: () => void) => { listeners.push(cb); },
  };
  /** The runtime's files are in: it takes surfaces from now on. */
  function runtimeArrives() {
    loaded = true;
    win.__gs_runtime = { _instance: {
      // As runtime.js: never over a conversation, a call or a form.
      showSmart: (s: Surface) => {
        asked++;
        if (state.conversationActive || state.callActive || state.prechatOpen) return false;
        surfaces.push(s);
        return true;
      },
      hideSmart: () => {},
      getSmartInteractionState: () => state,
      onSmartInteractionChange: (cb: typeof onChange) => { onChange = cb; return () => {}; },
    } };
  }
  if (opts.runtime) runtimeArrives();
  win.__gs_smart_start(host, { smart: { rules: opts.rules || [], aiProactive: { enabled: !!opts.ai, mode: 'active', ...opts.aiConfig } } });
  return {
    advance, flush, posts,
    /** The computer sleeps: time passes, no timer runs meanwhile. */
    asleep(ms: number) { now += ms; for (const t of timers.values()) t.at += ms; },
    evaluations: () => posts.filter((p) => /nudge\/evaluate$/.test(p.url)),
    shownEvents: () => posts.filter((p) => p.body.event_type === 'shown'),
    bubbles: () => Array.from(shell.querySelectorAll('.smart-nudge:not(.leaving)')) as HTMLElement[],
    surfaces,
    session: () => JSON.parse(win.sessionStorage.getItem(SESSION)!) as { pages: number; rules: Record<string, number> },
    runtimeArrives,
    /** How often the runtime was asked to show something, refusals included. */
    asked: () => asked,
    /** What the runtime reports: the panel opened or closed, a conversation began. */
    reports(next: Partial<typeof state>) { state = { ...state, ...next }; onChange(state); },
    /** A router's or a script's history call, as the loader's shared patch reports it. */
    history(fn: 'pushState' | 'replaceState', address?: string) {
      win.history[fn]({ k: Math.random() }, '', address);
      listeners.forEach((l) => l());
    },
    /** The team is there: a rule waiting for it matches from the next pass. */
    teamComesOnline() { online = true; },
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
    // Another page is another context, asked about on its own, once too.
    page.history('pushState', '/shoes/red');
    await page.advance(60_000);
    expect(page.evaluations()).toHaveLength(2);
    // The wait is five minutes, not for good.
    await page.advance(5 * 60_000);
    expect(page.evaluations()).toHaveLength(3);
  });

  it('an answered one is asked once, as before', async () => {
    const page = visit({ ai: true });
    await page.advance(20_000);
    expect(page.evaluations()).toHaveLength(1);
  });
});

describe('when an AI nudge is asked for', () => {
  it('in a conversation only when the workspace lets it (its "stop once a conversation starts" is off)', async () => {
    const runtime = { conversationActive: true };
    const stops = visit({ ai: true, runtime });
    await stops.advance(20_000);
    expect(stops.evaluations()).toHaveLength(0);
    const goesOn = visit({ ai: true, aiConfig: { duringConversation: true }, runtime });
    await goesOn.advance(20_000);
    expect(goesOn.evaluations()).toHaveLength(1);
  });

  it('not while the panel is open, and again once it was closed', async () => {
    const page = visit({ ai: true, runtime: { widgetOpen: true } });
    await page.advance(20_000);
    expect(page.evaluations()).toHaveLength(0);
    page.reports({ widgetOpen: false });
    await page.advance(20_000);
    expect(page.evaluations()).toHaveLength(1);
  });
});

describe('the limits of an AI nudge, page after page', () => {
  const nudge = (n: number) => () => Promise.resolve({ ok: true, json: () => Promise.resolve({ decision: 'show', nudgeId: `n-${n}`, message: 'سوالی هست؟', topic: 'shoes', cta: { label: '', action: 'open_chat' } }) });
  const LIMITS = { maxPerSession: 1, cooldownSeconds: 120, stopAfterDismiss: true };
  /** The next page of the site in the same tab, `ms` after the one before it. */
  const nextPage = (from: ReturnType<typeof visit>, at: number, aiConfig: Dict = LIMITS) => {
    const kept = JSON.stringify(from.session());
    return visit({ ai: true, aiConfig, at, url: 'https://shop.example/bags', browser: (win) => win.sessionStorage.setItem(SESSION, kept) });
  };

  it('once the visit had its nudge the next page does not ask again', async () => {
    const first = visit({ ai: true, aiConfig: LIMITS, at: 1e12, answer: nudge(1) });
    await first.advance(20_000);
    expect(first.bubbles()).toHaveLength(1);
    const second = nextPage(first, 1e12 + 5 * 60_000);
    await second.advance(60_000);
    expect(second.evaluations()).toHaveLength(0);
  });

  it('the gap between two of them holds on the next page too', async () => {
    const limits = { maxPerSession: 3, cooldownSeconds: 120, stopAfterDismiss: false };
    const first = visit({ ai: true, aiConfig: limits, at: 1e12, answer: nudge(1) });
    await first.advance(20_000);
    const second = nextPage(first, 1e12 + 40_000, limits);
    await second.advance(60_000);
    expect(second.evaluations()).toHaveLength(0);
    await second.advance(60_000);
    expect(second.evaluations()).toHaveLength(1);
  });

  it('half an hour later it is another visit: the page asks, and the server judges', async () => {
    const first = visit({ ai: true, aiConfig: LIMITS, at: 1e12, answer: nudge(1) });
    await first.advance(20_000);
    const second = nextPage(first, 1e12 + 31 * 60_000);
    await second.advance(20_000);
    expect(second.evaluations()).toHaveLength(1);
  });
});

describe('a message meant for the panel, while the runtime loads', () => {
  for (const mode of ['announcement', 'home_card', 'chat_message'] as const) {
    it(`${mode}: one surface, one bubble, one "shown", however long it takes`, async () => {
      const page = visit({ rules: [rule(mode)] });
      await page.advance(3_500);
      expect(page.surfaces).toHaveLength(0);
      page.runtimeArrives();
      await page.advance(400);
      expect(page.surfaces).toHaveLength(1);
      expect(page.bubbles()).toHaveLength(1);
      expect(page.shownEvents()).toHaveLength(1);
      expect(page.session().rules.r1).toBe(1);
      // Its X takes it away, and nothing is left under it.
      (page.bubbles()[0].querySelector('[data-smart-dismiss]') as HTMLElement).click();
      expect(page.bubbles()).toHaveLength(0);
    });
  }

  it('is not shown on the next page when the visitor moved on before it could be', async () => {
    const page = visit({ rules: [rule('announcement', { audience_config: { match: 'all', conditions: [{ field: 'page_path', operator: 'equals', value: '/shoes' }] } })] });
    await page.advance(1_500);
    page.history('pushState', '/cart');
    await page.advance(1_500);
    page.runtimeArrives();
    await page.advance(1_000);
    expect(page.surfaces).toHaveLength(0);
    expect(page.bubbles()).toHaveLength(0);
    expect(page.shownEvents()).toHaveLength(0);
    // Back on its page, it is still due.
    page.history('pushState', '/shoes');
    await page.advance(1_000);
    expect(page.surfaces).toHaveLength(1);
    expect(page.bubbles()).toHaveLength(1);
  });

  it('an AI answer that comes meanwhile does not add a second bubble', async () => {
    let answer: (v: unknown) => void = () => {};
    const page = visit({
      ai: true,
      answer: () => new Promise((r) => { answer = r; }),
      rules: [rule('announcement', { audience_config: { match: 'all', conditions: [{ field: 'availability', operator: 'equals', value: 'online' }] } })],
    });
    expect(page.evaluations()).toHaveLength(1);
    page.teamComesOnline();
    await page.advance(1_000);
    answer({ ok: true, json: () => Promise.resolve({ decision: 'show', nudgeId: 'n1', message: 'کمک؟', topic: 'shoes' }) });
    await page.flush();
    page.runtimeArrives();
    await page.advance(1_000);
    expect(page.surfaces).toHaveLength(1);
    expect(page.bubbles().map((b) => b.querySelector('.smart-body')!.textContent)).toEqual(['ارسال رایگان']);
  });

  it('dismissed inside the panel, it takes its bubble beside the launcher with it', async () => {
    const page = visit({ rules: [rule('home_card')] });
    page.runtimeArrives();
    await page.advance(400);
    expect(page.bubbles()).toHaveLength(1);
    page.surfaces[0].onDismiss();
    expect(page.bubbles()).toHaveLength(0);
  });
});

describe('a new page is a new address', () => {
  it('history calls on the same address leave the message and the page\'s signals alone', async () => {
    const page = visit({ rules: [rule('launcher_nudge')] });
    expect(page.bubbles()).toHaveLength(1);
    page.history('replaceState');
    page.history('replaceState', '/shoes');
    page.history('replaceState', '/shoes#sizes'); // a menu that follows the scroll
    page.history('pushState', '/shoes#reviews');
    page.popstate();
    await page.advance(1_000);
    expect(page.bubbles()).toHaveLength(1);
    expect(page.session().pages).toBe(1);
  });

  it.each([
    ['another path', '/cart'],
    ['another query', '/shoes?color=red'],
    ['a hash route', '/shoes#/cart'],
    ['a hash-bang route', '/shoes#!cart'],
  ])('%s is a new page', async (_name, address) => {
    const page = visit({ rules: [rule('launcher_nudge')] });
    page.history('pushState', address);
    await page.advance(1_000);
    expect(page.bubbles()).toHaveLength(0);
    expect(page.session().pages).toBe(2);
    // The same address again: still that page.
    page.history('replaceState', address);
    page.popstate();
    expect(page.session().pages).toBe(2);
  });
});

describe('a message shown once a day', () => {
  const daily = rule('launcher_nudge', { frequency_config: { mode: 'max_per_day', count: 1 } });
  /** A computer whose clock is on Tehran's time, 3 h 30 min ahead of UTC. */
  const inTehran: Visit['browser'] = (win) => {
    const local = (d: Date) => new Date(d.getTime() + 210 * 60_000);
    const proto = win.Date.prototype;
    proto.getFullYear = function () { return local(this).getUTCFullYear(); };
    proto.getMonth = function () { return local(this).getUTCMonth(); };
    proto.getDate = function () { return local(this).getUTCDate(); };
  };

  it('the day is the visitor\'s own: it ends at their midnight, not at UTC\'s', async () => {
    // 02:00 in Tehran on 3 June, 22:30 UTC on the 2nd.
    const page = visit({ rules: [daily], at: Date.UTC(2026, 5, 2, 22, 30), browser: inTehran });
    expect(page.shownEvents()).toHaveLength(1);
    await page.advance(31_000); // it closes on its own
    // 04:00, the same day there and the next one in UTC.
    page.asleep(2 * 3_600_000);
    page.history('pushState', '/shoes/red');
    await page.advance(2_000);
    expect(page.shownEvents()).toHaveLength(1);
    // Past their midnight it is due again.
    page.asleep(20 * 3_600_000);
    await page.advance(2_000);
    expect(page.shownEvents()).toHaveLength(2);
  });
});

describe('how far the page was scrolled', () => {
  const deep = rule('launcher_nudge', { trigger_config: { type: 'scroll_depth', percent: 70 } });
  function sized(height: number) {
    const size = { height, y: 0 };
    const browser: Visit['browser'] = (win) => {
      Object.defineProperty(win.document.documentElement, 'scrollHeight', { get: () => size.height });
      Object.defineProperty(win, 'pageYOffset', { get: () => size.y });
      Object.defineProperty(win, 'innerHeight', { value: 800 });
    };
    return { size, browser };
  }

  it('a page still loading is short, and is not one that was read to its end', async () => {
    const { size, browser } = sized(5_000);
    const page = visit({ rules: [deep], browser });
    await page.advance(2_000);
    size.height = 600; // the route's spinner
    page.history('pushState', '/shoes/red');
    await page.advance(1_500);
    size.height = 5_000;
    await page.advance(10_000);
    expect(page.bubbles()).toHaveLength(0);
    // Scrolled there by the visitor, it is due; and it stays so after a scroll back up.
    size.y = 3_500;
    await page.advance(1_000);
    expect(page.bubbles()).toHaveLength(1);
  });

  it('the first page loading is no different', async () => {
    const { size, browser } = sized(600);
    const page = visit({ rules: [deep], browser });
    await page.advance(1_000);
    size.height = 5_000;
    await page.advance(10_000);
    expect(page.bubbles()).toHaveLength(0);
  });

  it('a page that fits the window is seen whole, once it has settled', async () => {
    const { browser } = sized(600);
    const page = visit({ rules: [deep], browser });
    expect(page.bubbles()).toHaveLength(0);
    await page.advance(3_000);
    expect(page.bubbles()).toHaveLength(1);
  });
});

describe('a card shown inside the open panel', () => {
  const card = rule('home_card', { priority: 9 });
  const nudge = rule('launcher_nudge', { id: 'r2' });

  it('left untouched, it lets go once the panel closes', async () => {
    const page = visit({ rules: [card, nudge], runtime: { widgetOpen: true } });
    await page.advance(1_000);
    expect(page.surfaces.map((s) => s.id)).toEqual(['r1']);
    expect(page.bubbles()).toHaveLength(0);
    page.reports({ widgetOpen: false });
    // Behind the pause between two messages, as any other.
    await page.advance(10_000);
    expect(page.bubbles()).toHaveLength(0);
    await page.advance(12_000);
    expect(page.bubbles()).toHaveLength(1);
    expect(page.session().rules).toEqual({ r1: 1, r2: 1 });
    // The card's own X, on the next open, takes only the card.
    page.surfaces[0].onDismiss();
    expect(page.bubbles()).toHaveLength(1);
  });

  it('while the panel is open it stays the one, however long', async () => {
    const page = visit({ rules: [rule('home_card', { frequency_config: { mode: 'always' } }), rule('home_card', { id: 'r2' })], runtime: { widgetOpen: true } });
    await page.advance(120_000);
    expect(page.surfaces).toHaveLength(1);
  });
});

describe('a message the panel refused', () => {
  const during = { stop_after_conversation: false };
  const notice = rule('announcement', { priority: 9, behavior_config: during });

  it('leaves the turn to the next one', async () => {
    const page = visit({ rules: [notice, rule('launcher_nudge', { id: 'r2', behavior_config: during })], runtime: { conversationActive: true } });
    await page.advance(3_000);
    expect(page.surfaces).toHaveLength(0);
    expect(page.bubbles()).toHaveLength(1);
    expect(page.shownEvents().map((e) => e.body.rule_id)).toEqual(['r2']);
  });

  it('is offered again when what the panel shows has changed, or on another page', async () => {
    const page = visit({ rules: [notice], runtime: { conversationActive: true } });
    await page.advance(20_000);
    expect(page.asked()).toBe(1);
    page.history('pushState', '/cart');
    await page.advance(5_000);
    expect(page.asked()).toBe(2);
    page.reports({ conversationActive: false });
    await page.advance(1_000);
    expect(page.surfaces).toHaveLength(1);
    expect(page.shownEvents()).toHaveLength(1);
  });

  it('is offered as soon as the runtime is there, when that took too long', async () => {
    const page = visit({ rules: [notice] });
    await page.advance(12_000);
    page.runtimeArrives();
    await page.advance(1_000);
    expect(page.surfaces).toHaveLength(1);
  });

  it('nor does one whose panel never loads hold the others back', async () => {
    const page = visit({ rules: [notice, rule('launcher_nudge', { id: 'r2' })] });
    await page.advance(12_000);
    expect(page.bubbles()).toHaveLength(1);
    expect(page.shownEvents().map((e) => e.body.rule_id)).toEqual(['r2']);
  });
});

describe('the visitor\'s device', () => {
  const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
  it.each([
    ['an iPad, which asks for the desktop site as a Mac', MAC, 5, 'tablet'],
    ['an iPad on the mobile site', 'Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1', 5, 'tablet'],
    ['an Android tablet', 'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 5, 'tablet'],
    ['Firefox on an Android tablet', 'Mozilla/5.0 (Android 14; Tablet; rv:133.0) Gecko/133.0 Firefox/133.0', 5, 'tablet'],
    ['a Mac', MAC, 0, 'desktop'],
    ['a Windows laptop with a touch screen', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 10, 'desktop'],
    ['an Android phone', 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36', 5, 'mobile'],
    ['an iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1', 5, 'mobile'],
  ])('%s', (_name, userAgent, maxTouchPoints, device) => {
    const page = visit({
      rules: ['desktop', 'mobile', 'tablet'].map((value) => rule('launcher_nudge', {
        id: value, audience_config: { match: 'all', conditions: [{ field: 'device', operator: 'equals', value }] },
      })),
      browser: (win) => {
        Object.defineProperty(win.navigator, 'userAgent', { value: userAgent });
        Object.defineProperty(win.navigator, 'maxTouchPoints', { value: maxTouchPoints });
      },
    });
    expect(page.shownEvents().map((e) => e.body.rule_id)).toEqual([device]);
  });
});

describe('a browser that keeps nothing of the site\'s', () => {
  const BLOCKED: Array<[string, (win: Window & typeof globalThis) => unknown]> = [
    ['reading the storage throws', (win) => { throw new win.DOMException('The operation is insecure.', 'SecurityError'); }],
    ['there is no storage', () => null],
  ];
  it.each(BLOCKED)('%s: the message shows, and once dismissed it is gone from the page', async (_name, get) => {
    const page = visit({
      rules: [rule('launcher_nudge', { frequency_config: { mode: 'always' } })],
      browser: (win) => {
        for (const kind of ['sessionStorage', 'localStorage']) Object.defineProperty(win, kind, { get: () => get(win) });
      },
    });
    expect(page.bubbles()).toHaveLength(1);
    (page.bubbles()[0].querySelector('[data-smart-dismiss]') as HTMLElement).click();
    await page.advance(60_000);
    expect(page.shownEvents()).toHaveLength(1);
  });
});

describe('a click that leaves the page', () => {
  it('is counted: the request goes on without the page', async () => {
    const page = visit({ rules: [rule('launcher_nudge', { presentation_config: { mode: 'launcher_nudge', dismissible: true, action: 'open_url', url: 'https://shop.example/shoes#sale', open_in_new_tab: false } })] });
    await page.advance(1000);
    page.bubbles()[0].querySelector<HTMLElement>('[data-smart-cta]')!.click();
    const clicks = page.posts.filter((p) => p.body.event_type === 'cta_clicked');
    expect(clicks).toHaveLength(1);
    expect(clicks[0].keepalive).toBe(true);
  });
});
