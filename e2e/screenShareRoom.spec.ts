/**
 * One call with a screen in it, seen from both of its ends at once
 * (docs/visitor-widget/P7.md §7.3, §9), in two browsers: the visitor in the
 * shipped call widget on a customer's page (harness/callSession.ts), the
 * operator in the panel's own console (harness/operatorConsole.tsx), in
 * Persian and in English.
 *
 * Made up here, so that it runs anywhere: the server, which is the few rules
 * in `Call` below, the room between the two, whose events this file carries
 * from one page to the other in LiveKit's own names, the pictures (canvas) and
 * the browser's own question. It proves what each end does and says when the
 * other one does something. That a screen really reaches the other browser,
 * and really stops when the right goes, is proven in rooms of the real media
 * server: e2e/callActionsFullStack.spec.ts with LIVEKIT_REAL=1. The six looks
 * of the chat are e2e/widgetCalls.spec.ts's, the call widget's own
 * e2e/callWidgetShare.spec.ts's.
 */
import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import en from '../src/i18n/locales/en';
import fa from '../src/i18n/locales/fa';
import type { ScreenShareView } from '../shared/callScreenShare';
import { inCall, live, openCallSession, shareWordsOf, type CallSession, type CallWin } from './harness/callSession';
import { resolveCallChromium } from './harness/callReference';
import type { OperatorRoom } from './harness/operatorConsole';

test.use({ launchOptions: { executablePath: resolveCallChromium(), args: ['--autoplay-policy=no-user-gesture-required'] } });

const OPERATOR = 'operator:ref-a';
const START = '.gs-share [data-share-start]', BAR = '.gs-share-bar', THEIRS = '.gs-share [data-share-video]', PREVIEW = '.gs-share [data-share-preview]';
type Side = 'visitor' | 'operator';

let vite: ViteDevServer;
let cache = '';
let origin = '';
test.beforeAll(async () => {
  test.setTimeout(120_000);
  cache = mkdtempSync(path.join(tmpdir(), 'operator-console-'));
  vite = await createServer({ root: process.cwd(), cacheDir: cache, logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false, watch: null, open: false } });
  await vite.listen();
  origin = `http://127.0.0.1:${(vite.httpServer!.address() as { port: number }).port}`;
});
test.afterAll(async () => {
  await vite?.close();
  if (cache) rmSync(cache, { recursive: true, force: true });
});

/** The call's two pages, the server's rules on who shows, and the room between them. */
class Call {
  holder: Side | null = null;
  recorded = false;
  readonly errors: string[] = [];
  /** What each end asked of the server about a screen, in order. */
  readonly asked: string[] = [];
  private shown: Record<Side, boolean> = { visitor: false, operator: false };
  private heard: Record<Side, number> = { visitor: 0, operator: 0 };
  visitor!: CallSession;
  operator!: Page;
  private context!: BrowserContext;

  view(side: Side): ScreenShareView {
    const other = this.holder !== null && this.holder !== side;
    return { holder: this.holder, mine: this.holder === side, blocked: this.recorded ? 'call_recording' : other ? 'screen_share_busy' : null };
  }
  /** GET, claim and stop, as server/routes/callScreenShare.ts answers them. */
  private answer(side: Side, method: string, stop: boolean, body: unknown): { status: number; json: Record<string, unknown> } {
    if (method !== 'GET') this.asked.push(`${side}: ${stop ? `stop, ${(body as { reason: string }).reason}` : 'claim'}`);
    if (method === 'POST' && !stop) {
      const why = this.view(side).blocked;
      if (why) return { status: 409, json: { error: why, code: why } };
      this.holder = side;
      this.right(side, true);
    } else if (method === 'POST' && this.holder && (side === 'operator' || this.holder === side)) {
      this.right(this.holder, false);
      this.holder = null;
    }
    return { status: 200, json: { screen_share: this.view(side), ...(side === 'visitor' && method === 'GET' ? { words: shareWordsOf(this.locale), language: this.locale } : {}) } };
  }
  private right(side: Side, given: boolean): void {
    setTimeout(() => {
      const told = side === 'visitor' ? this.visitor.page.evaluate((on) => (window as unknown as CallWin).__lk.right(on), given) : this.room((r, on) => r.right(on), given);
      void told.catch(() => undefined);
    }, 30);
  }

  constructor(readonly locale: 'fa' | 'en') {}

  async open(browser: Browser, o: { old?: boolean; width?: number } = {}): Promise<this> {
    const options = inCall(this.locale === 'fa' ? 'webyar' : 'respok', 'voice', {
      share: {}, clock: 'real',
      intercept: (r) => {
        const at = /\/screen-share(\/stop)?$/.exec(r.path);
        return at ? this.answer('visitor', r.method, !!at[1], r.body) : undefined;
      },
    });
    this.visitor = await openCallSession(browser, { ...options, call: { ...options.call!, started_at: new Date().toISOString() } });
    await live(this.visitor, 'voice');
    this.context = await browser.newContext({ viewport: { width: o.width ?? 1440, height: o.width ? 780 : 900 }, reducedMotion: 'reduce' });
    const page = this.operator = await this.context.newPage();
    page.on('pageerror', (e) => this.errors.push(e.message));
    await page.addInitScript((base) => { Object.assign(window, { __APP_RUNTIME_CONFIG__: { apiBaseUrl: base } }); }, origin);
    await page.route(`${origin}/api/**`, (route) => {
      const req = route.request(), at = /\/api\/calls\/call-1\/screen-share(\/stop)?$/.exec(new URL(req.url()).pathname);
      const a = at ? this.answer('operator', req.method(), !!at[1], req.postDataJSON()) : { status: 404, json: { error: 'not_found' } };
      return route.fulfill({ status: a.status, contentType: 'application/json', body: JSON.stringify(a.json) });
    });
    await page.goto(`${origin}/e2e/harness/operatorConsole.html?locale=${this.locale}`);
    await page.waitForFunction(() => (window as unknown as { __room?: OperatorRoom }).__room?.there());
    await this.room((r, old) => r.join(old), !!o.old);
    await this.visitor.w(START).waitFor();
    return this;
  }

  room<A, R>(how: (room: OperatorRoom, arg: A) => R, arg?: A): Promise<R> {
    return this.operator.evaluate(`(${how.toString()})(window.__room, ${JSON.stringify(arg ?? null)})`) as Promise<R>;
  }
  private lk<K extends 'screens'>(what: K): Promise<ReturnType<CallWin['__lk'][K]>> {
    return this.visitor.page.evaluate((k) => (window as unknown as CallWin).__lk[k](), what) as never;
  }
  private said = () => this.visitor.page.evaluate(() => (window as unknown as { __lk: { room(): { said: string[] } } }).__lk.room().said.slice());

  /** What one end has in the room, or said in it, comes to the other: the room's part. */
  private async carry(): Promise<void> {
    const [own, team, said] = [await this.lk('screens'), await this.room((r) => r.state()), await this.said()];
    if (own.shown > 0 !== this.shown.visitor) {
      this.shown.visitor = own.shown > 0;
      await this.room((r, on) => r.theirs(on), this.shown.visitor);
    }
    if (team.shown > 0 !== this.shown.operator) {
      this.shown.operator = team.shown > 0;
      await this.visitor.page.evaluate(({ on, id }) => (window as unknown as CallWin).__lk[on ? 'show' : 'hide'](id), { on: this.shown.operator, id: OPERATOR });
    }
    for (const text of team.said.slice(this.heard.operator)) await this.visitor.page.evaluate(({ id, text: t }) => (window as unknown as CallWin).__lk.say(id, t), { id: OPERATOR, text });
    for (const text of said.slice(this.heard.visitor)) await this.room((r, t) => r.hears(t), text);
    this.heard = { operator: team.said.length, visitor: said.length };
  }
  /** Both ends, once the room has carried everything: who captures, who shows, who sees. */
  async both() {
    await this.carry();
    const [own, team] = [await this.lk('screens'), await this.room((r) => r.state())];
    return {
      visitor: { captured: own.captured, shows: own.shown, sees: await this.visitor.w(`${THEIRS}:visible`).count() },
      operator: { captured: team.captured, shows: team.shown, sees: await this.operator.locator('[data-screen-share-view="visitor"] video').count() },
    };
  }
  async settles(visitor: [number, number, number], operator: [number, number, number]): Promise<void> {
    const of = ([captured, shows, sees]: number[]) => ({ captured, shows, sees });
    await expect.poll(() => this.both(), { timeout: 15_000 }).toEqual({ visitor: of(visitor), operator: of(operator) });
  }
  nobody = () => this.settles([0, 0, 0], [0, 0, 0]);
  share(what: string) { return this.operator.locator(`[data-screen-share-${what}]`).first(); }

  async shot(name: string): Promise<void> {
    if (!process.env.SHOTS_DIR) return;
    await this.visitor.page.screenshot({ path: path.join(process.env.SHOTS_DIR, `room-${this.locale}-${name}-visitor.png`) });
    await this.operator.screenshot({ path: path.join(process.env.SHOTS_DIR, `room-${this.locale}-${name}-operator.png`) });
  }
  async close(): Promise<void> {
    expect([...this.errors, ...this.visitor.log.errors.filter((e) => !/409/.test(e))]).toEqual([]);
    await this.context.close();
    await this.visitor.close();
  }
}

for (const locale of ['fa', 'en'] as const) {
  const words = (locale === 'fa' ? fa : en).callShare as typeof en.callShare;
  const theirs = shareWordsOf(locale);

  test(`${locale}: the visitor shows, the operator sees it and shows nothing meanwhile, and each way of stopping stops both`, async ({ browser }) => {
    const c = await new Call(locale).open(browser);
    await c.nobody();
    expect((await c.room((r) => r.state())).asked, 'to look at the call asks for nothing').toEqual([]);

    await c.visitor.w(START).click();
    await c.settles([1, 1, 0], [0, 0, 1]);
    await expect(c.visitor.w(BAR)).toHaveAttribute('data-mode', 'live');
    await expect(c.operator.locator('[data-screen-share-view]')).toContainText(words.viewing);
    // The operator's own waits, says why, and a press asks nobody for a screen.
    await expect(c.share('start')).toHaveAttribute('aria-disabled', 'true');
    await c.share('start').click({ force: true });
    expect((await c.room((r) => r.state())).asked).toEqual([]);
    await c.shot('visitor-shows');

    await c.visitor.w(`${BAR} [data-share-stop]`).click();
    await c.nobody();
    await c.visitor.w(START).click();
    await c.settles([1, 1, 0], [0, 0, 1]);
    // The browser's own button.
    await c.visitor.page.evaluate(() => (window as unknown as CallWin).__lk.closeScreen());
    await c.nobody();
    // And the operator's.
    await c.visitor.w(START).click();
    await c.settles([1, 1, 0], [0, 0, 1]);
    await c.share('end').click();
    await c.nobody();
    expect(c.asked.filter((a) => a.includes('stop'))).toEqual(['visitor: stop, stopped', 'visitor: stop, source_ended', 'operator: stop, stopped']);
    await c.close();
  });

  test(`${locale}: the operator asks: the question alone shows nothing, and the visitor's answer decides`, async ({ browser }) => {
    const c = await new Call(locale).open(browser);
    await c.share('ask').click();
    await c.both();
    await expect(c.visitor.w(BAR)).toHaveAttribute('data-mode', 'asked');
    await expect(c.visitor.w(BAR)).toContainText(theirs.asked);
    await expect(c.operator.locator('[data-screen-share-said]').first()).toHaveText(words.waiting);
    await c.nobody();
    expect(c.asked).toEqual([]);
    await c.shot('asked');

    await c.visitor.w('[data-share-decline]').click();
    await c.both();
    await expect(c.visitor.w(BAR)).not.toHaveAttribute('data-mode', 'asked');
    await expect(c.operator.locator('[data-screen-share-said]').first()).toHaveText(words.declined);
    await c.nobody();

    // (A question at most every ten seconds.)
    await expect(c.share('ask')).not.toHaveAttribute('aria-disabled', 'true', { timeout: 15_000 });
    await c.share('ask').click();
    await c.both();
    await c.visitor.w('[data-share-accept]').click();
    await c.settles([1, 1, 0], [0, 0, 1]);
    await c.close();
  });

  test(`${locale}: the operator shows: the visitor sees it whole, it is said over the page, and it ends with the browser's button, a lost connection or a recording`, async ({ browser }) => {
    const c = await new Call(locale).open(browser);
    await c.share('start').click();
    await c.settles([0, 0, 1], [1, 1, 0]);
    expect((await c.room((r) => r.state())).asked).toEqual([true]);
    await expect(c.share('live')).toContainText(words.live);
    await expect(c.share('preview')).toBeVisible();
    await expect(c.visitor.w(PREVIEW)).toBeHidden();
    await c.shot('operator-shows');
    await c.room((r) => r.stopNatively());
    await c.nobody();
    await expect(c.share('live')).toHaveCount(0);

    await c.share('start').click();
    await c.settles([0, 0, 1], [1, 1, 0]);
    await c.room((r) => r.emit('reconnecting'));
    await c.nobody();
    await c.room((r) => r.emit('reconnected'));
    // Back, and nothing comes by itself.
    await c.operator.waitForTimeout(1200);
    await c.nobody();

    c.recorded = true;
    await c.visitor.w(START).click();
    await expect(c.visitor.w('.gs-share')).toContainText(theirs.call_recording);
    await c.nobody();
    c.recorded = false;
    expect(c.asked.filter((a) => a.startsWith('operator'))).toEqual(['operator: claim', 'operator: stop, source_ended', 'operator: claim', 'operator: stop, interrupted']);
    await c.close();
  });

  test(`${locale}: a question refused in the browser, and a page from before all this: it is said, and the call goes on`, async ({ browser }) => {
    const c = await new Call(locale).open(browser, { width: 390 });
    await c.room((r) => r.picks('refused'));
    await c.share('start').click();
    await expect(c.operator.locator('[data-screen-share-said]').first()).toHaveText(words.notStarted);
    await c.nobody();
    expect(c.asked, 'nothing was claimed for it').toEqual([]);
    expect(await c.operator.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    await c.shot('refused-390');
    await c.close();

    const old = await new Call(locale).open(browser, { old: true });
    for (const what of ['start', 'ask']) await expect(old.share(what)).toHaveAttribute('aria-disabled', 'true');
    await expect(old.operator.locator('[data-screen-share-reason="viewer_cannot_show"]')).toHaveText(words.why.viewer_cannot_show);
    await old.share('start').click({ force: true });
    expect((await old.room((r) => r.state())).asked).toEqual([]);
    await old.close();
  });
}
