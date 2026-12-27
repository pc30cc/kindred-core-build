/**
 * The chat's own window, the tabs in step and the printed document in
 * WebKitGTK, over TLS (docs/visitor-widget/P6.md §7, §8): what Chromium's
 * specs (widgetChatWindow, widgetChatPrint) prove in full, once more in the
 * other engine family. This browser keeps no third party's cookie, as Safari
 * does not, so the visitor is told by the credential loader.js keeps.
 *
 * WebKitGTK is not Safari (harness/webkitDriver.ts): a Mac and an iPhone, and
 * their print windows, are looked at by a person.
 *
 *   WIDGET_WEBKIT=1 npx playwright test e2e/webkitChatWindow.spec.ts   (SHOTS_DIR=<dir> keeps the pictures)
 */
import { test, expect, type Page } from '@playwright/test';
import path from 'node:path';
import { buildWidgets, CID, controlWords, ControlsSite, said, TlsSite, type ControlsOptions, type LanguageBuild } from './harness/chatControlsSite';
import { startDisplay, WebKit } from './harness/webkitDriver';

const HOST = 'gs-widget';
const F5 = '\uE035';
const W = controlWords('en');

test.describe('WebKitGTK (not Safari)', () => {
  test.skip(process.env.WIDGET_WEBKIT !== '1', 'needs WIDGET_WEBKIT=1 and WebKitGTK (e2e/harness/webkitDriver.ts)');

  let display: Awaited<ReturnType<typeof startDisplay>>;
  let build: LanguageBuild;
  let server: TlsSite;
  let w: WebKit;
  test.beforeAll(async () => { display = await startDisplay(); build = buildWidgets('iran'); });
  test.afterAll(() => { display?.stop(); build?.cleanup(); });
  test.afterEach(async () => {
    const { status, expectedStatus, title } = test.info();
    if (process.env.SHOTS_DIR && status !== expectedStatus) await w?.screenshot(path.join(process.env.SHOTS_DIR, `webkit-failed-${title.slice(0, 12)}.png`)).catch(() => undefined);
    await w?.stop();
    server?.stop();
  });

  async function site(options: Partial<ControlsOptions> = {}): Promise<ControlsSite> {
    server = await TlsSite.start();
    w = await WebKit.start(display.name, [1280, 900], { acceptInsecureCerts: true });
    const s = new ControlsSite({ on() { /* its errors are looked for below */ } } as unknown as Page, build, server, {
      template: 'default', offered: ['en'], controls: { window: true, export: true }, thread: [said('m1', 'visitor', 'Hello, where is my order?', 9), said('m2', 'agent', 'It left this morning.', 8)],
      head: `<script>window.__errors=[];addEventListener('error',function(e){__errors.push(String(e.message))});addEventListener('unhandledrejection',function(e){__errors.push('rejection: '+String(e.reason))})</script>`, ...options,
    });
    await s.serve();
    await visit(s);
    return s;
  }
  const has = (selector: string) => w.until(selector, ({ h, s }) => {
    const el = document.querySelector(h)?.shadowRoot?.querySelector(s);
    return !!el && el.checkVisibility({ visibilityProperty: true });
  }, { h: HOST, s: selector });
  const hasNo = (selector: string) => w.until(`no ${selector}`, ({ h, s }) => {
    const root = document.querySelector(h)?.shadowRoot;
    const el = root?.querySelector(s);
    return !!root && !(el && el.checkVisibility({ visibilityProperty: true }));
  }, { h: HOST, s: selector });
  const text = (selector: string) => w.evaluate(({ h, s }) => [...document.querySelector(h)!.shadowRoot!.querySelectorAll<HTMLElement & { value?: string }>(s)].map((e) => e.value ?? e.textContent!.trim()), { h: HOST, s: selector });
  const press = (selector: string) => w.press(HOST, selector);
  const errors = () => w.evaluate(() => (window as unknown as { __errors: string[] }).__errors);

  async function visit(s: ControlsSite): Promise<void> {
    await w.goto(s.home);
    await has('.launcher:not(.pending)');
  }
  async function open(): Promise<void> {
    await press('.launcher');
    await has('.panel.visible');
    await w.evaluate(() => { (window as unknown as { __gs_runtime: { _instance: { setTab(id: string): void } } }).__gs_runtime._instance.setTab('chat'); });
    await has('[data-msg-input]');
    // (A press goes to where a thing was a moment ago.)
    await w.until('the panel at rest', (h) => {
      const at = window as unknown as { __at?: string };
      const { x, y, width, height } = document.querySelector(h)!.shadowRoot!.querySelector('.panel')!.getBoundingClientRect();
      const was = at.__at;
      at.__at = [x, y, width, height].join();
      return was === at.__at;
    }, HOST);
  }
  const messages = (n: number) => w.until(`${n} messages`, ({ h, n }) => document.querySelector(h)!.shadowRoot!.querySelectorAll('.msg-row').length === n, { h: HOST, n });
  async function choose(id: string): Promise<void> {
    await press('[data-chat-menu-toggle]');
    await has(`[data-chat-menu-action="${id}"]`);
    await press(`[data-chat-menu-action="${id}"]`);
  }
  /** The chat in the window `win` has stood up in a frame of its own; what follows is said to it. */
  async function stands(win: string): Promise<void> {
    await w.use(win);
    await w.until('one chat in its window, ready', () => window.frames.length === 1 && (window.frames[0] as unknown as { __gs_window?: { state: string } }).__gs_window?.state === 'ready');
    await w.use(win, 0);
  }
  /** The item pressed, and the window it opened. */
  async function popOut(): Promise<string> {
    const before = await w.windows();
    await choose('window');
    let more: string[] = [];
    await expect.poll(async () => (more = (await w.windows()).filter((x) => !before.includes(x))).length).toBe(1);
    await stands(more[0]);
    return more[0];
  }

  test('the same visitor\'s chat, which goes on after its page was left and begins again by F5', async () => {
    test.setTimeout(120_000);
    const s = await site();
    const page = await w.window();
    await open();
    await press('[data-msg-input]');
    await w.type('Half a sentence');
    const from = s.asked.length;
    const win = await popOut();
    await messages(2);
    if (process.env.SHOTS_DIR) await w.screenshot(path.join(process.env.SHOTS_DIR, 'webkit-window.png'));
    expect(new Set(s.asked.slice(from).filter((a) => a.method !== 'OPTIONS').map((a) => a.visitor))).toEqual(new Set([s.owner]));
    expect(await text('[data-msg-input]')).toEqual(['Half a sentence']);
    expect(await w.evaluate(() => [window.top!.document.title, location.href === window.top!.location.href, isSecureContext])).toEqual([W.windowTitle.replace('{name}', 'Nilufar'), true, true]);

    // Sent there, it is in the page too, whose panel had given way.
    await press('[data-msg-input]');
    await w.type(' and the rest');
    await press('[data-send-btn]');
    await expect.poll(() => s.messages.map((m) => m.message)).toEqual(['Half a sentence and the rest']);
    await w.use(page);
    await hasNo('.panel.visible');
    expect(await errors()).toEqual([]);
    await open();
    await w.until('the message in the page', (h) => document.querySelector(h)!.shadowRoot!.textContent!.includes('and the rest'), HOST);
    expect(await text('[data-msg-input]')).toEqual(['']);

    // The site is left; the window is still the visitor's chat, and stays it by F5.
    await w.goto('about:blank');
    await w.use(win, 0);
    await press('[data-msg-input]');
    await w.type('Still here?');
    await w.type(F5);
    await w.use(win);
    await w.until('the new one', () => window.frames.length === 2 || (window.frames[0] as unknown as { __gs_window?: { root: unknown } }).__gs_window?.root);
    await stands(win);
    expect(await text('[data-msg-input]')).toEqual(['Still here?']);
    await press('[data-send-btn]');
    await expect.poll(() => s.messages.length).toBe(2);
    expect(s.messages[1]).toMatchObject({ conversation_id: CID, message: 'Still here?' });
    expect(new Set(s.asked.filter((a) => a.path.endsWith('/message') && a.method === 'POST').map((a) => a.visitor))).toEqual(new Set([s.owner]));

    await press('[data-panel-close]');
    await expect.poll(async () => (await w.windows()).length).toBe(1);
    expect(s.asked.filter((a) => /close|end$/.test(a.path))).toEqual([]);
  });

  test('two tabs ring once for one message, and a refused window leaves the chat where it is', async () => {
    test.setTimeout(120_000);
    const s = await site();
    const one = await w.window();
    const two = await w.another();
    const listen = () => w.evaluate(() => {
      const at = window as unknown as { __notes: number };
      at.__notes = 0;
      const start = OscillatorNode.prototype.start;
      OscillatorNode.prototype.start = function (this: OscillatorNode, ...args: [number?]) { at.__notes += 1; return start.apply(this, args); };
    });
    await w.use(two);
    await visit(s);
    for (const tab of [two, one]) {
      await w.use(tab);
      await open();
      await press('[data-panel-close]');
      await hasNo('.panel.visible');
      await listen();
    }
    s.thread!.push(said('m3', 'agent', 'One more thing.'));
    const notes: number[] = [];
    for (const tab of [one, two]) {
      await w.use(tab);
      await w.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });
    }
    for (const tab of [one, two]) {
      await w.use(tab);
      await has('.launcher .badge');
      await new Promise((r) => { setTimeout(r, 600); });
      notes.push(await w.evaluate(() => (window as unknown as { __notes: number }).__notes));
      expect(await errors()).toEqual([]);
    }
    expect(notes.sort()).toEqual([0, 2]);

    await w.evaluate(() => { window.open = () => null; });
    await open();
    await choose('window');
    await w.until('the word of it', ({ h, t }) => document.querySelector(h)!.shadowRoot!.querySelector('[data-chat-note]')?.textContent === t, { h: HOST, t: W.windowBlocked });
    await has('.panel.visible');
  });

  test('the printed document stands with its faces and goes without a trace', async () => {
    const rows = [
      { at: '2026-12-20T06:10:00.000Z', who: 'visitor' as const, name: null, text: 'سلام، سفارش من با شماره‌ی WY-4100 هنوز نرسیده است.', file: null },
      { at: '2026-12-20T06:12:00.000Z', who: 'team' as const, name: 'Sara', text: Array.from({ length: 30 }, (_, n) => `Line ${n + 1}`).join('\n'), file: 'receipt.pdf' },
    ];
    await site({ offered: ['fa'], exported: { started_at: rows[0].at, ended_at: null, truncated: false, rows } });
    await open();
    // (The browser's print window cannot be driven: the document is looked at when it is asked for.)
    await w.evaluate(() => {
      const at = window as unknown as { __printed?: unknown };
      new MutationObserver(() => {
        const frame = document.querySelector<HTMLIFrameElement>('iframe[data-gs-print]');
        if (!frame || at.__printed !== undefined) return;
        at.__printed = null;
        frame.addEventListener('load', () => {
          const win = frame.contentWindow!;
          win.print = () => {
            const doc = win.document;
            at.__printed = {
              titles: [doc.title, document.title], dir: doc.documentElement.dir, who: [...doc.querySelectorAll('[data-who]')].map((e) => e.className),
              face: getComputedStyle(doc.body).fontFamily.split(',')[0].replace(/['"]/g, ''), loaded: [...doc.fonts].some((f) => /IRANSans/.test(f.family) && f.status === 'loaded'), sheets: doc.styleSheets.length,
            };
            win.dispatchEvent(new Event('afterprint'));
          };
        });
      }).observe(document.body, { childList: true });
    });
    await choose('pdf');
    await w.until('the document', () => !!(window as unknown as { __printed?: unknown }).__printed);
    const title = controlWords('fa').docTitle.replace('{name}', 'Nilufar');
    expect(await w.evaluate(() => (window as unknown as { __printed: unknown }).__printed)).toEqual({ titles: [title, title], dir: 'rtl', who: ['gs-doc-row', 'gs-doc-row gs-doc-long'], face: 'IRANSansWY', loaded: true, sheets: 2 });
    expect(await w.evaluate(() => [document.title, document.querySelectorAll('iframe[data-gs-print]').length])).toEqual(['Shoes & bags', 1]);
    await press('[data-msg-input]');
    expect(await w.evaluate(() => document.querySelectorAll('iframe[data-gs-print]').length)).toBe(0);
    expect(await errors()).toEqual([]);
  });
});
