/**
 * The chat in a window of its own and the visitor's tabs in step
 * (docs/visitor-widget/P6.md §7), real Chromium: the files a build ships, the
 * real loader, menu, Core and templates, the server's part in memory over TLS
 * on this machine (harness/chatControlsSite.ts), the visitor's cookie a third
 * party's as on a customer's site.
 *
 *  - the window is the same visitor's chat, and has what was typed; the page
 *    it came from goes on, may be left, and takes back what is not sent;
 *  - refused, not started, or another visitor's: the chat stays where it is;
 *  - a strict page policy, a reload in the window, a second window;
 *  - one ring for one message, reads and the sound's choice shared, a call
 *    known in the other tab; and with the switch off nothing of all that.
 *
 * WebKit: e2e/webkitChatWindow.spec.ts. Firefox and Safari: by a person.
 * SHOTS_DIR=<folder> keeps a picture of the window in each template.
 */
import { test, expect, type Browser, type BrowserContext, type Frame, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  buildWidgets, chatOf, choose, controlWords, ControlsSite, CID, inChat, itemOf, openChat, openMenu, popOut, said, STRICT, TlsSite, WS, type ControlsOptions, type LanguageBuild, type Shown,
} from './harness/chatControlsSite';
import { cutWords } from './harness/languageWidget';
import { resolveChromium } from './harness/widgetHarness';

test.use({ launchOptions: { executablePath: resolveChromium(), args: ['--ignore-certificate-errors'] } });

const builds = new Map<string, LanguageBuild>();
/** The edition's own build (the `intl` skins are RESPOK's), made once. */
function buildFor(template: string): LanguageBuild {
  const brand = template.includes('intl') ? 'respok' : 'iran';
  if (!builds.has(brand)) builds.set(brand, buildWidgets(brand));
  return builds.get(brand)!;
}
test.afterAll(() => { for (const b of builds.values()) b.cleanup(); });

let server: TlsSite;
let context: BrowserContext;
test.beforeEach(async () => { server = await TlsSite.start(); });
test.afterEach(async () => { await context?.close(); server.stop(); });

const W = controlWords('en');
const THREAD = () => [said('m1', 'visitor', 'Hello, where is my order?', 9), said('m2', 'agent', 'It left this morning.', 8)];

async function site(browser: Browser, options: Partial<ControlsOptions> = {}, before?: (page: Page) => Promise<void>): Promise<ControlsSite> {
  context = await browser.newContext({ viewport: { width: 1100, height: 760 }, reducedMotion: 'reduce', ignoreHTTPSErrors: true });
  context.setDefaultTimeout(10_000);
  const page = await context.newPage();
  const s = new ControlsSite(page, buildFor(options.template ?? 'default'), server, { template: 'default', offered: ['en'], controls: { window: true }, thread: THREAD(), ...options });
  await s.serve();
  await before?.(page);
  await s.visit();
  return s;
}
const composer = (at: Shown) => inChat(at, '[data-msg-input]');
const note = (at: Shown) => inChat(at, '[data-chat-note]');
const badge = (at: Shown) => inChat(at, '.launcher .badge');
const label = (at: Shown, id: string) => itemOf(at, id).locator('span').first();
/** The panel closed by its ×. */
const shut = (at: Shown) => inChat(at, '[data-panel-close]').click();
/** The window closed by it. (It goes while the press is still being answered.) */
async function shutWindow(win: Page, chat: Frame): Promise<void> {
  const closed = win.waitForEvent('close');
  await shut(chat).catch(() => undefined);
  await closed;
}
/** The chat opened, read and closed again: the tab has it from its own asking too, as after a few seconds of looking at it. */
async function read(s: ControlsSite, page: Page): Promise<void> {
  await openChat(page);
  await expect(inChat(page, '.msg-row')).toHaveCount(s.thread!.length);
  const answer = page.waitForResponse((r) => r.url().includes('/api/widget/poll'));
  await s.ask(page);
  await (await answer).finished();
  await page.waitForTimeout(150);
  await shut(page);
}
async function shot(page: Page, name: string) {
  if (process.env.SHOTS_DIR) await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
}
type Mark = { state: string; gone: boolean };
const markOf = (win: Page) => win.evaluate(() => { const { state, gone } = (window as unknown as { __gs_window: Mark }).__gs_window; return { state, gone }; });

/** Counts every ring of the page or frame from now on (a ring is two notes). */
const listen = (at: Shown) => at.evaluate(() => {
  const w = window as unknown as { __notes: number };
  w.__notes = 0;
  const start = OscillatorNode.prototype.start;
  OscillatorNode.prototype.start = function (this: OscillatorNode, ...args: [number?]) { w.__notes += 1; return start.apply(this, args); };
});
const rings = async (...at: Shown[]) => (await Promise.all(at.map((a) => a.evaluate(() => (window as unknown as { __notes: number }).__notes / 2))));

test('it is the same visitor\'s chat with what was typed in it, and the page goes on beside it', async ({ browser }) => {
  const s = await site(browser, { config: { features: { chat: true, knowledgeBase: true, visitorTracking: true } } });
  await openChat(s.page);
  await composer(s.page).fill('Half a sentence');
  const from = s.asked.length;
  const { win, chat } = await popOut(s.page);

  // The same visitor by the server's own cookie, and each thing asked once.
  const asked = s.asked.slice(from).filter((a) => !a.path.endsWith('/poll'));
  expect(new Set(asked.map((a) => a.visitor))).toEqual(new Set([s.owner]));
  expect(s.count('/boot', from)).toBe(1);
  expect(s.count('/history', from)).toBe(1);
  // It is the page's address, with nothing about the visitor in it, and no visit of its own.
  expect(await win.evaluate(() => [location.href, origin])).toEqual([s.home, s.home.slice(0, -1)]);
  expect(await chat.evaluate(() => [location.href, origin, isSecureContext])).toEqual([s.home, s.home.slice(0, -1), true]);
  await win.waitForTimeout(2500);
  expect(s.asked.slice(from).filter((a) => /track|presence|smart|commerce/.test(a.path))).toEqual([]);
  expect(await win.title()).toBe(W.windowTitle.replace('{name}', 'Nilufar'));

  await expect(composer(chat)).toHaveValue('Half a sentence');
  await expect(inChat(chat, '.msg-row')).toHaveCount(2);
  await expect(inChat(chat, '.launcher')).toBeHidden();
  await expect(inChat(s.page, '.panel.visible')).toHaveCount(0);
  await expect(inChat(s.page, '.launcher')).toBeVisible();

  // Written there, it is in the page too, sent from the page it belongs to.
  await composer(chat).fill('Is it with the courier?');
  await composer(chat).press('Enter');
  await expect.poll(() => s.messages.length).toBe(1);
  expect(s.messages[0]).toMatchObject({ conversation_id: CID, message: 'Is it with the courier?', page_context: { currentPageUrl: s.home, currentPageTitle: 'Shoes & bags' } });
  await openChat(s.page);
  await expect(inChat(s.page, '.msg-row').last()).toContainText('Is it with the courier?');
  await expect(composer(s.page)).toHaveValue('');

  // The item now goes to it.
  await openMenu(s.page);
  await expect(label(s.page, 'window')).toHaveText(W.windowGo);
  const boots = s.boots.length;
  await itemOf(s.page, 'window').click();
  await s.page.waitForTimeout(600);
  expect([context.pages().length, s.boots.length]).toEqual([2, boots]);
  await expect(inChat(chat, '.msg-row')).toHaveCount(3);
  expect(s.errors).toEqual([]);
});

test('where the browser keeps no cookie of the server\'s (Safari), it is the same visitor\'s by the credential the loader keeps', async ({ browser }) => {
  const s = await site(browser, { cookieless: true });
  await openChat(s.page);
  const from = s.asked.length;
  const { chat } = await popOut(s.page);
  await expect(inChat(chat, '.msg-row')).toHaveCount(2);
  expect(s.count('/boot', from)).toBe(1);
  expect(new Set(s.asked.slice(from).map((a) => a.visitor))).toEqual(new Set([s.owner]));
  await composer(chat).fill('Is it with the courier?');
  await composer(chat).press('Enter');
  await expect.poll(() => s.asked.filter((a) => a.path.endsWith('/message')).map((a) => a.visitor)).toEqual([s.owner]);
});

test('it is refused: the browser says no, or a blocker closes it at once', async ({ browser }) => {
  const s = await site(browser);
  await openChat(s.page);
  await composer(s.page).fill('Half a sentence');
  await s.page.evaluate(() => { const w = window as unknown as { real: typeof window.open }; w.real = window.open; window.open = () => null; });
  await choose(s.page, 'window');
  await expect(note(s.page)).toHaveText(W.windowBlocked);
  await s.page.evaluate(() => { window.open = (...args) => { const w = (window as unknown as { real: typeof window.open }).real(...args); w?.close(); return w; }; });
  await choose(s.page, 'window');
  await expect(note(s.page)).toHaveText(W.windowBlocked);
  await expect(inChat(s.page, '.panel.visible')).toHaveCount(1);
  await expect(composer(s.page)).toHaveValue('Half a sentence');
  expect(s.boots).toHaveLength(1);
});

test('it does not start, or it is another visitor\'s: it is closed again and the chat stays', async ({ browser }) => {
  const s = await site(browser);
  await openChat(s.page);
  await composer(s.page).fill('Half a sentence');
  const stays = async () => {
    await expect(note(s.page)).toHaveText(W.windowFailed);
    await expect(inChat(s.page, '.panel.visible')).toHaveCount(1);
    await expect(composer(s.page)).toHaveValue('Half a sentence');
    await expect.poll(() => context.pages().length).toBe(1);
  };
  s.failing.set('/api/widget/boot', 403);
  await choose(s.page, 'window');
  await stays();
  s.failing.clear();

  // What the browser knew the visitor by is gone meanwhile: whoever stands in the window is somebody new.
  await context.clearCookies();
  await s.page.evaluate(() => localStorage.clear());
  const from = s.asked.length;
  const popup = s.page.waitForEvent('popup');
  await choose(s.page, 'window');
  const win = await popup;
  await stays();
  expect(win.isClosed()).toBe(true);
  expect(s.asked.slice(from).filter((a) => a.path.includes('/history') && a.visitor !== s.owner)).toEqual([]);
});

test('it stands under a strict policy of the page: a nonce, no frames, no base, an opener policy', async ({ browser }) => {
  const s = await site(browser, STRICT);
  const refused: string[] = [];
  const hear = (page: Page) => page.on('console', (m) => { if (/Content Security Policy|Refused to/.test(m.text())) refused.push(m.text()); });
  hear(s.page);
  context.on('page', hear);
  await openChat(s.page);
  const { win, chat } = await popOut(s.page);
  await expect(inChat(chat, '.msg-row')).toHaveCount(2);
  await composer(chat).fill('Hello from the window');
  await composer(chat).press('Enter');
  await expect.poll(() => s.messages.length).toBe(1);
  // The policy is the window's too, and a reload there still passes it.
  const refusal = () => new Promise<string>((ok) => { document.addEventListener('securitypolicyviolation', (e) => ok(e.effectiveDirective), { once: true }); new Image().src = 'https://elsewhere.test/a.png'; });
  expect([await win.evaluate(refusal), await chat.evaluate(refusal)]).toEqual(['img-src', 'img-src']);
  refused.splice(0);
  await composer(chat).press('F5');
  await expect.poll(() => chat.isDetached()).toBe(true);
  await expect(inChat(await chatOf(win), '.msg-row')).toHaveCount(3);
  expect(refused).toEqual([]);
});

test('a reload begins it again in its place with what was typed, also after the page it came from was left', async ({ browser }) => {
  const s = await site(browser);
  await openChat(s.page);
  const { win, chat: first } = await popOut(s.page);
  await composer(first).fill('Still typing');
  const boots = s.boots.length;
  let go = () => {};
  s.slow.set('/api/widget/boot', new Promise<void>((r) => { go = r; }));
  await composer(first).press('F5');
  await expect.poll(() => s.asked.filter((a) => a.path.endsWith('/boot')).length).toBe(boots + 1);
  // Until the new one stands, the old one is there and takes what is typed.
  await expect(composer(first)).toBeVisible();
  await composer(first).fill('Still typing, and more');
  go();
  s.slow.clear();
  await expect.poll(() => first.isDetached()).toBe(true);
  let chat = await chatOf(win);
  await expect(composer(chat)).toHaveValue('Still typing, and more');
  await expect(inChat(chat, '.msg-row')).toHaveCount(2);
  expect(await win.title()).toBe(W.windowTitle.replace('{name}', 'Nilufar'));
  expect(await markOf(win)).toEqual({ state: 'ready', gone: false });

  // The site is left, in the tab it came from: the window goes on by itself.
  await s.page.goto(`${s.home}next`);
  await composer(chat).fill('Are you there?');
  await composer(chat).press('Enter');
  await expect.poll(() => s.messages.length).toBe(1);
  await composer(chat).press('Control+r');
  await expect.poll(() => chat.isDetached()).toBe(true);
  chat = await chatOf(win);
  await expect(inChat(chat, '.msg-row')).toHaveCount(3);

  // One that cannot start leaves the chat as it is, and says so.
  s.failing.set('/api/widget/boot', 403);
  await composer(chat).press('F5');
  await expect(note(chat)).toHaveText(W.windowStale);
  await expect(composer(chat)).toBeVisible();
  expect(win.frames()).toHaveLength(2);
  expect(s.errors).toEqual([]);
});

test('it cannot start any more and the page it came from is gone: the window says so itself', async ({ browser }) => {
  const s = await site(browser, { offered: ['fa'], thread: undefined });
  await openChat(s.page);
  let go = () => {};
  s.slow.set('/api/widget/boot', new Promise<void>((r) => { go = r; }));
  const boots = s.asked.filter((a) => a.path.endsWith('/boot')).length;
  const popup = s.page.waitForEvent('popup');
  await choose(s.page, 'window');
  const win = await popup;
  await expect.poll(() => s.asked.filter((a) => a.path.endsWith('/boot')).length).toBe(boots + 1);
  s.failing.set('/api/widget/boot', 403);
  await s.page.goto('about:blank');
  go();
  const body = win.frames()[1].locator('body');
  await expect(body).toHaveText(controlWords('fa').windowStale);
  await win.frames()[1].evaluate(() => document.fonts.ready);
  expect(await body.evaluate((el) => [getComputedStyle(el).direction, getComputedStyle(el).fontFamily.split(',')[0].replace(/['"]/g, '')])).toEqual(['rtl', 'IRANSansWY']);
  expect(await win.frames()[1].evaluate(() => [...document.fonts].some((f) => f.family.includes('IRANSans') && f.status === 'loaded'))).toBe(true);
  await shot(win, 'stale-fa');
});

test('closed with something typed, the page has it again; no request ends the conversation', async ({ browser }) => {
  const s = await site(browser);
  await openChat(s.page);
  const { win, chat } = await popOut(s.page);
  await composer(chat).fill('Not sent yet');
  await composer(chat).press('Escape');
  await win.waitForTimeout(200);
  expect(win.isClosed()).toBe(false); // (a stray key loses no window)
  await shutWindow(win, chat);
  await openChat(s.page);
  await expect(composer(s.page)).toHaveValue('Not sent yet');
  await openMenu(s.page);
  await expect(label(s.page, 'window')).toHaveText(W.window);
  expect(s.asked.filter((a) => /close|end/.test(a.path))).toEqual([]);
  expect(s.messages).toEqual([]);
});

test('the browser\'s own reload leaves it empty; the item writes it again', async ({ browser }) => {
  const s = await site(browser);
  await openChat(s.page);
  const { win } = await popOut(s.page);
  await win.reload();
  await openChat(s.page);
  await openMenu(s.page);
  await expect(label(s.page, 'window')).toHaveText(W.window);
  await itemOf(s.page, 'window').click();
  await expect(inChat(await chatOf(win), '.msg-row')).toHaveCount(2);
  expect(context.pages()).toHaveLength(2);
});

test('there is one window: a tab that did not open it brings a new one, and the old one goes', async ({ browser }) => {
  const s = await site(browser);
  await openChat(s.page);
  const { win: one } = await popOut(s.page);
  const tab = await context.newPage();
  await s.visit(tab);
  await openChat(tab);
  await openMenu(tab);
  await expect(label(tab, 'window')).toHaveText(W.windowGo); // (it asked as it opened)
  await tab.keyboard.press('Escape');
  const gone = one.waitForEvent('close');
  const { chat: two } = await popOut(tab);
  await gone;
  await expect(inChat(two, '.msg-row')).toHaveCount(2);
  await openChat(s.page);
  await openMenu(s.page);
  await expect(label(s.page, 'window')).toHaveText(W.windowGo);
});

test('one message rings once in however many tabs, and nowhere while it is read in the window', async ({ browser }) => {
  const s = await site(browser);
  const tab = await context.newPage();
  await s.visit(tab);
  for (const page of [s.page, tab]) {
    await read(s, page); // (a visitor who touched both pages: a browser rings in no other)
    await listen(page);
  }
  await s.says('m3', 'One more thing.', s.page, tab);
  for (const page of [s.page, tab]) await expect(badge(page)).toHaveText('1');
  await s.page.waitForTimeout(500);
  expect((await rings(s.page, tab)).sort()).toEqual([0, 1]);

  await openChat(s.page);
  const { win, chat } = await popOut(s.page);
  await expect(badge(tab)).toHaveCount(0); // read in the window, so in the other tab too
  await listen(chat);
  const before = await rings(s.page, tab);
  await s.says('m4', 'And another.', win, s.page, tab);
  await expect(inChat(chat, '.msg-row').last()).toContainText('And another.');
  await win.waitForTimeout(1500);
  expect(await rings(s.page, tab, chat)).toEqual([...before, 0]);
  await expect(badge(s.page)).toHaveCount(0);
  await expect(inChat(s.page, '.panel.visible')).toHaveCount(0); // it does not open by itself beside its window
});

/** A call invitation as the thread has it. */
const invitation = (id: string, status: string) => ({
  id: `row-${id}`, role: 'system', sender_type: 'system', text: 'Call', conversation_id: CID, time: new Date().toISOString(),
  metadata: { kind: 'call_invitation', status, invitation_id: id, channel: 'voice', expires_at: new Date(Date.now() + 60_000).toISOString() },
});

test('a call invitation rings in one place, and nowhere once it is answered', async ({ browser }) => {
  const s = await site(browser);
  await openChat(s.page);
  const { win, chat } = await popOut(s.page);
  await composer(chat).click();
  await listen(s.page);
  await listen(chat);
  const id = randomUUID();
  s.thread!.push(invitation(id, 'pending'));
  await Promise.all([s.ask(s.page), s.ask(win)]);
  await win.waitForTimeout(5000);
  // (A ringtone is two of what a message's ring is, every 1.9 s; the row's own chime is one more.)
  const [page, window] = await rings(s.page, chat);
  expect(page).toBeLessThanOrEqual(1);
  expect(window).toBeGreaterThanOrEqual(4);
  Object.assign(s.thread!.at(-1)!, invitation(id, 'declined'));
  await s.ask(win); // (the page has not asked yet: it still has the invitation as open)
  await win.waitForTimeout(1200);
  const over = await rings(s.page, chat);
  await win.waitForTimeout(4000);
  expect(await rings(s.page, chat)).toEqual(over);

  // The window gone, the page rings for the next one by itself.
  await shutWindow(win, chat);
  s.thread!.push(invitation(randomUUID(), 'pending'));
  await s.ask(s.page);
  await s.page.waitForTimeout(2500);
  expect((await rings(s.page))[0]).toBeGreaterThanOrEqual(over[0] + 4);
});

test('a reply read in the window is not new in the page that hears of it later', async ({ browser }) => {
  const s = await site(browser);
  await openChat(s.page);
  const { win, chat } = await popOut(s.page);
  await composer(chat).click();
  const read = win.waitForResponse((r) => r.url().endsWith('/read'));
  await s.says('m4', 'And another.', win);
  await expect(inChat(chat, '.msg-row').last()).toContainText('And another.');
  await (await read).finished();
  await win.waitForTimeout(500);
  const answer = s.page.waitForResponse((r) => r.url().includes('/api/widget/poll'));
  await s.ask(s.page);
  await (await answer).finished();
  await s.page.waitForTimeout(800);
  await expect(badge(s.page)).toHaveCount(0);
  await expect(inChat(s.page, '.gs-toast.visible')).toHaveCount(0);
});

test('the sound\'s choice and a live call are known in the other tab', async ({ browser }) => {
  const s = await site(browser, { controls: { window: true, menu: true } });
  const tab = await context.newPage();
  await s.visit(tab);
  await openChat(s.page);
  await openChat(tab);
  await openMenu(tab);
  await expect(itemOf(tab, 'sound')).toHaveAttribute('aria-checked', 'true');
  await tab.keyboard.press('Escape');
  await choose(s.page, 'sound');
  await expect(itemOf(s.page, 'sound')).toHaveAttribute('aria-checked', 'false');
  await openMenu(tab);
  await expect(itemOf(tab, 'sound')).toHaveAttribute('aria-checked', 'false');
  await expect(itemOf(tab, 'window')).toHaveCount(1);
  const call = (on: boolean) => s.page.evaluate(({ ws, on }) => { const c = new BroadcastChannel(`gs:chat:${ws}`); c.postMessage({ v: 1, t: 'call', on }); c.close(); }, { ws: WS, on });
  await call(true);
  await expect(itemOf(tab, 'window')).toHaveCount(0);
  await call(false);
  await expect(itemOf(tab, 'window')).toHaveCount(1);
});

test('with the switch off each tab is by itself, as before', async ({ browser }) => {
  const s = await site(browser, { controls: { menu: true } }, async (page) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __channels: number; BroadcastChannel: typeof BroadcastChannel };
      w.__channels = 0;
      w.BroadcastChannel = new Proxy(w.BroadcastChannel, { construct(target, args: [string]) { w.__channels += 1; return new target(...args); } });
    });
  });
  await openChat(s.page);
  await openMenu(s.page);
  await expect(itemOf(s.page, 'window')).toHaveCount(0);
  await s.page.keyboard.press('Escape');
  await shut(s.page);
  await read(s, s.page);
  await s.says('m3', 'One more thing.', s.page);
  await expect(badge(s.page)).toHaveText('1');
  expect(s.files().filter((f) => f.startsWith('runtime-window'))).toEqual([]);
  expect(await s.page.evaluate(() => [(window as unknown as { __channels: number }).__channels, Object.keys(localStorage).filter((k) => k.startsWith('gs:chime'))])).toEqual([0, []]);
});

for (const [template, language] of [['default', 'fa'], ['t1', 'fa'], ['t2', 'fa'], ['intl', 'en'], ['t1-intl', 'en'], ['t2-intl', 'ar']] as const) {
  test(`${template} in ${language} fills its window at every size, and its × closes it`, async ({ browser }) => {
    const long = Array.from({ length: 14 }, (_, n) => said(`x${n}`, n % 3 ? 'agent' : 'visitor', n % 2 ? 'It left this morning, and it should be with you tomorrow before noon. If it is not, write to us here and we will look at it at once.' : 'Hello, where is my order?', 30 - n));
    const s = await site(browser, { template, offered: [language], thread: long });
    await openChat(s.page);
    const { win, chat } = await popOut(s.page);
    expect(await win.title()).toBe(controlWords(language).windowTitle.replace('{name}', 'Nilufar'));
    expect(win.viewportSize()).toEqual({ width: 420, height: 680 });
    for (const [width, height] of [[420, 680], [300, 420], [820, 760], [1500, 900]]) {
      await win.setViewportSize({ width, height });
      await win.waitForTimeout(250);
      await shot(win, `${template}-${width}`);
      const box = await inChat(chat, '.panel').evaluate((el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); });
      expect([width, ...box]).toEqual([width, 0, 0, width, height]);
      await expect(composer(chat)).toBeInViewport({ ratio: 1 });
      expect(await chat.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight)).toBe(true);
      expect((await cutWords(chat as unknown as Page, `window-${width}`)).filter((c) => !/^(Nilufar|Sara)$/.test(c.text))).toEqual([]);
    }
    await shutWindow(win, chat);
    expect(s.errors).toEqual([]);
  });
}
