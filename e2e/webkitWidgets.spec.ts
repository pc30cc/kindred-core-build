/**
 * Both widgets' main flows in WebKitGTK, for a visitor on a desktop and on a
 * narrow window: opened, a language chosen (left to right, right to left,
 * wide letters), the help, a thread, a message sent, closed and opened again
 * by the next page. WebKitGTK is not Safari (e2e/harness/webkitDriver.ts says
 * what it cannot show): this finds what WebKit refuses or lays out otherwise,
 * and a real iPhone is still looked at by a person.
 *
 *   WIDGET_WEBKIT=1 npx playwright test e2e/webkitWidgets.spec.ts   (SHOTS_DIR=<dir> keeps the pictures)
 *
 * CI: .github/workflows/widget-language-matrix.yml.
 */
import { test, expect, type Browser, type BrowserContext, type Route } from '@playwright/test';
import path from 'node:path';
import { chatWidgetTemplate } from '../shared/widgetTemplates';
import { visitorLanguage, VISITOR_LANGUAGE_IDS } from '../shared/visitorLanguages';
import { API, buildWidgets, cutWords, demoThread, FILES, LanguageSite, SITE, wordsOf, type LanguageBuild } from './harness/languageWidget';
import { BRAND_INFO, SITE_ORIGIN, WIDGET_ORIGIN, type Brand, type JsonObject } from './harness/callScreensFixture';
import { CallSession } from './harness/callSession';
import { pageOf, RouteServer, startDisplay, WebKit } from './harness/webkitDriver';

/** The windows: a desktop, and one under the widgets' phone width (640 px; no phone is emulated). */
const WINDOWS = { desktop: [1280, 900], narrow: [420, 800] } as const;
const LANGUAGES = ['de', 'ar', 'zh-Hans'];
const CHAT = 'gs-widget';
const CALL = '#call-center-widget-host';

test.describe('WebKitGTK (not Safari)', () => {
  test.skip(process.env.WIDGET_WEBKIT !== '1', 'needs WIDGET_WEBKIT=1 and WebKitGTK (e2e/harness/webkitDriver.ts)');

  let display: Awaited<ReturnType<typeof startDisplay>>;
  const builds = new Map<string, LanguageBuild>();
  const buildFor = (brand: 'iran' | 'respok') => {
    if (!builds.has(brand)) builds.set(brand, buildWidgets(brand));
    return builds.get(brand)!;
  };
  test.beforeAll(async () => { display = await startDisplay(); });
  test.afterAll(() => {
    display?.stop();
    for (const build of builds.values()) build.cleanup();
  });

  /** A picture when asked for, the page's own errors, the frame inside the window, and no word cut off. */
  async function look(w: WebKit, name: string, [host, frame]: [string, string]) {
    if (process.env.SHOTS_DIR) await w.screenshot(path.join(process.env.SHOTS_DIR, `webkit-${name}.png`));
    expect(await w.evaluate(() => (window as unknown as { __errors: string[] }).__errors), name).toEqual([]);
    const box = await w.evaluate(({ h, f }) => {
      const r = document.querySelector(h)!.shadowRoot!.querySelector(f)!.getBoundingClientRect();
      return { left: r.left >= -1, top: r.top >= -1, right: r.right <= innerWidth + 1, bottom: r.bottom <= innerHeight + 1 };
    }, { h: host, f: frame });
    expect(box, `${name}: inside the window`).toEqual({ left: true, top: true, right: true, bottom: true });
    expect((await cutWords(pageOf(w, null as never), name, [host, frame])).map((c) => `${c.view} "${c.text}" +${c.over} ${c.what}`)).toEqual([]);
  }
  const shown = (w: WebKit, host: string, selector: string) => w.until(selector, ({ h, s }) => {
    const el = document.querySelector(h)?.shadowRoot?.querySelector(s);
    return !!el && el.checkVisibility({ visibilityProperty: true }) && !el.getAnimations({ subtree: false }).some((a) => a.playState === 'running');
  }, { h: host, s: selector });
  const says = (w: WebKit, host: string, text: string) => w.until(`"${text}"`, ({ h, t }) => document.querySelector(h)!.shadowRoot!.textContent!.includes(t), { h: host, t: text });
  /** The panel has stopped moving. */
  const still = (w: WebKit, host: string) => w.until('the widget at rest', (h) => {
    const root = document.querySelector(h)!.shadowRoot!;
    return !root.getAnimations().some((a) => a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity);
  }, host);

  for (const template of ['default', 't1', 't2', 'intl', 't1-intl', 't2-intl']) {
    for (const [size, window] of Object.entries(WINDOWS)) {
      test(`chat ${template}, ${size}: opens, speaks, helps, sends, and comes back as it was`, async () => {
        test.setTimeout(120_000);
        expect(chatWidgetTemplate(template)).toBeTruthy();
        const intl = template.includes('intl');
        const server = new RouteServer();
        const w = await WebKit.start(display.name, window);
        try {
          await server.start([SITE, FILES, API]);
          const site = new LanguageSite(pageOf(w, server), buildFor(intl ? 'respok' : 'iran'), {
            template, offered: [...VISITOR_LANGUAGE_IDS], spoken: intl ? 'en' : 'fa',
            conversations: [{ id: 'c1', status: 'open', preview: 'x', createdAt: new Date().toISOString(), hasVisitorMessage: true }], threads: { c1: demoThread() },
          });
          await site.route({ route: async (_all: string, handler: (r: Route) => Promise<unknown>) => { server.handler = handler; } } as unknown as BrowserContext);
          await site.startAt(null);
          const name = (view: string) => `${template}-${size}-${view}`;
          const panel: [string, string] = [CHAT, '.panel'];
          const tab = (id: string) => w.evaluate((t) => { (window as unknown as { __gs_runtime: { _instance: { setTab(t: string): void } } }).__gs_runtime._instance.setTab(t); }, id);
          const visit = async () => {
            await w.goto(server.url(SITE));
            await w.until('the launcher', (h) => document.querySelector(h)?.shadowRoot?.querySelector('.launcher:not(.pending)'), CHAT);
            await shown(w, CHAT, '.launcher');
            await still(w, CHAT);
            await w.press(CHAT, '.launcher');
            await shown(w, CHAT, '.panel.visible');
            await shown(w, CHAT, '.home-root:not(.wy-skeleton)');
            await still(w, CHAT);
          };
          await visit();
          await look(w, name('home'), panel);

          for (const id of LANGUAGES) {
            await w.press(CHAT, '.gs-lang-btn');
            await shown(w, CHAT, '.gs-lang-list');
            await w.press(CHAT, `.gs-lang-list [data-lang="${id}"]`);
            await w.until(`the panel in ${id}`, ({ h, l, d }) => {
              const p = document.querySelector(h)!.shadowRoot!.querySelector('.panel')!;
              return p.getAttribute('lang') === l && getComputedStyle(p).direction === d;
            }, { h: CHAT, l: id, d: visitorLanguage(id)!.dir });
            await shown(w, CHAT, '.home-root:not(.wy-skeleton)');
            await still(w, CHAT);
            await look(w, name(id), panel);
          }

          await tab('help');
          await says(w, CHAT, 'Article 1');
          await still(w, CHAT);
          await look(w, name('help'), panel);
          await tab('chat');
          await shown(w, CHAT, '[data-msg-input]');
          await still(w, CHAT);
          await w.press(CHAT, '[data-msg-input]');
          await w.type('Hello سلام 你好');
          await w.press(CHAT, '[data-send-btn]');
          await says(w, CHAT, 'Hello سلام 你好');
          await expect.poll(() => site.messages.map((m) => m.message)).toEqual(['Hello سلام 你好']);
          await still(w, CHAT);
          await look(w, name('thread'), panel);

          await w.press(CHAT, '[data-panel-close], .panel-close, [data-close]');
          await w.until('the panel closed', (h) => !document.querySelector(h)!.shadowRoot!.querySelector('.panel.visible'), CHAT);
          await visit();
          expect(await w.evaluate((h) => document.querySelector(h)!.shadowRoot!.querySelector('.panel')!.getAttribute('lang'), CHAT)).toBe('zh-Hans');
          expect(site.foreign).toEqual([]);
        } finally { await w.stop(); server.stop(); }
      });
    }
  }

  const i18n = (id: string): JsonObject => {
    const ids = [id, ...['en', 'fa'].filter((x) => x !== id)];
    return { default_locale: id, available_locales: ids, languages: ids.map((x) => { const { name, short, dir, intl } = visitorLanguage(x)!; return { id: x, name, short, dir, intl }; }) };
  };
  for (const brand of ['webyar', 'respok'] as Brand[]) {
    for (const [size, window] of Object.entries(WINDOWS)) {
      test(`call ${brand}, ${size}: opens in each language and offers its ways to be reached`, async () => {
        test.setTimeout(120_000);
        const { dist } = buildFor(BRAND_INFO[brand].build);
        const w = await WebKit.start(display.name, window);
        const server = new RouteServer();
        try {
          await server.start([SITE_ORIGIN, WIDGET_ORIGIN]);
          server.init.push('try{sessionStorage.clear();localStorage.clear()}catch(_){}');
          for (const id of ['fa', 'en', ...LANGUAGES]) {
            const session = new CallSession(null as unknown as Browser, { brand, mode: 'built', dist, boot: { i18n: i18n(id) } });
            server.handler = (route) => session.serve(route);
            await w.goto(server.url(SITE_ORIGIN));
            await w.until('the launcher', (h) => document.querySelector(h)?.shadowRoot?.querySelector('.ccw-launcher-btn'), CALL);
            await shown(w, CALL, '.ccw-launcher-btn');
            await still(w, CALL);
            await w.press(CALL, '.ccw-launcher-btn');
            await shown(w, CALL, '.ccw-root.ccw-is-open .scr.on');
            await still(w, CALL);
            expect(await w.evaluate((h) => { const r = document.querySelector(h)!.shadowRoot!.querySelector('.ccw-root')!; return [r.getAttribute('lang'), r.getAttribute('dir')]; }, CALL)).toEqual([id, visitorLanguage(id)!.dir]);
            await says(w, CALL, wordsOf(id, 'call').callback_intro);
            await look(w, `call-${brand}-${size}-${id}`, [CALL, '.ccw-panel']);
            expect([...session.log.foreign, ...session.log.errors]).toEqual([]);
          }
        } finally { await w.stop(); server.stop(); }
      });
    }
  }
});
