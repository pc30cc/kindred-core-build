/**
 * The chat in a window of its own (docs/visitor-widget/P6.md §7.3, §7.4), with
 * the SHIPPED runtime-window.js in both of its places: in a page of the site,
 * under the shipped Core and its menu, and in the frame the chat stands in. A
 * window is an <iframe> here (jsdom opens none), with the document the module
 * writes into it; the loader's script tag is read, never run, and what would
 * have come of it is said by the test on `__gs_window`, as the window's own
 * module says it. The two together, for real: e2e/widgetChatWindow.spec.ts.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { click, flush, typeInto, win, type Dict, type Harness } from '../coreFeaturesHarness';
import { CONTROL_WORDS } from '../../../../shared/widgetControlsWords';
import { CID, SIX, chat, fresh, ids, input, item, hintOf, labelOf, partIsIn, styled, toggle, wait } from './chatControls';
import { FakeChannel, leave, withTabs } from './fakeTabs';

const W = CONTROL_WORDS.fa;
const T0 = SIX[0];
const MODULE = readFileSync(resolve(process.cwd(), 'public/widget/runtime-window.js'), 'utf8');
const LOADER = { src: 'https://app.test/widget/loader.js?v=1', nonce: '' };
const CHANNEL = 'gs:chat:ws-test';
type Draft = { cid: string | null; text: string } | null;
interface Begun { v: number; cid: string | null; draft: Draft; stale: string; fonts: string; state: string; gone: boolean; root: Begun | null; take?: (draft: Draft) => void }
type Popup = Window & { __gs_window?: Begun; closed: boolean };

let opened: Array<{ url: string; name: string; size: string; win: Popup; focused: number; shut: () => void }>;
/** window.open as a browser answers it: a window of that name again, or a new one. */
function windows(): void {
  opened = [];
  vi.spyOn(window, 'open').mockImplementation((url, name, size) => {
    const again = opened.find((o) => o.name === name && !o.win.closed);
    if (again) return again.win;
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    const w = frame.contentWindow as Popup;
    let closed = false;
    const entry = { url: String(url), name: String(name), size: String(size), win: w, focused: 0, shut: () => { closed = true; } };
    Object.defineProperty(w, 'closed', { configurable: true, get: () => closed });
    w.close = entry.shut;
    w.focus = () => { entry.focused += 1; };
    opened.push(entry);
    return w;
  });
}
const media = (phone: boolean) => vi.stubGlobal('matchMedia', (q: string) => ({ matches: phone && q.includes('640px'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));

beforeEach(() => { vi.useRealTimers(); fresh(); withTabs(); windows(); media(false); });
afterEach(leave);

const page = (over: Dict = {}, config: Dict = {}): Promise<Harness> =>
  chat(T0, { on: { window: true }, ...over, config: { _loader: LOADER, _assetBase: 'https://cdn.test', _apiBase: 'https://api.test', workspaceName: 'نیلوفر', presentationFontsUrl: 'https://cdn.test/widget/fonts.abc.css', ...config } });
/** The item pressed. */
async function press(h: Harness): Promise<void> {
  click(toggle(h));
  await flush(3);
  click(item(h, 'window'));
}
/** The menu's own answer for the item, with the list open. */
async function offered(h: Harness): Promise<{ label: string; hint: string | null; disabled: boolean } | null> {
  click(toggle(h));
  await flush(3);
  const el = item(h, 'window');
  const said = el ? { label: labelOf(el), hint: hintOf(el), disabled: el.getAttribute('aria-disabled') === 'true' } : null;
  click(toggle(h));
  await flush(3);
  return said;
}
const note = (h: Harness) => h.panel.querySelector('[data-chat-note]')?.textContent || '';
const begun = () => opened[0].win.__gs_window!;
const frameIn = (w: Window) => w.document.querySelector('iframe')!;
const tag = (w: Window) => (frameIn(w).contentWindow as Window).document.querySelector('script')!;

describe('the item', () => {
  it('opens a window inside the press, in it one frame with the site\'s own loader, and nothing of the visitor in the tag', async () => {
    const h = await page();
    typeInto(input(h), 'متن نیمه‌کاره');
    expect(ids(h)).toEqual(['window']);
    expect(labelOf(item(h, 'window'))).toBe(W.window);
    click(toggle(h));
    await flush(3);
    let inside = 0;
    vi.mocked(window.open).mockClear();
    item(h, 'window')!.click();
    inside = vi.mocked(window.open).mock.calls.length;
    expect(inside).toBe(1); // (a moment later a browser would refuse it)
    expect(opened[0]).toMatchObject({ url: '', name: 'gs-chat-ws-test', size: 'popup,width=420,height=680' });

    const w = opened[0].win;
    expect(w.document.title).toBe('گفتگو با نیلوفر');
    expect([w.document.documentElement.lang, w.document.documentElement.dir]).toEqual(['fa', 'rtl']);
    expect(w.document.querySelectorAll('script, style, link')).toHaveLength(0);
    expect(w.document.compatMode).toBe('CSS1Compat');
    const frame = frameIn(w);
    expect(frame.title).toBe('گفتگو با نیلوفر');
    const inner = frame.contentWindow as Popup;
    expect([inner.document.documentElement.lang, inner.document.documentElement.dir]).toEqual(['fa', 'rtl']);
    expect(inner.document.querySelector('meta[charset]')).not.toBeNull();
    expect(inner.document.querySelector('base')!.target).toBe('_blank');
    const script = tag(w);
    expect(script.src).toBe(LOADER.src);
    expect(script.getAttributeNames().sort()).toEqual(['charset', 'data-api-base', 'data-asset-base', 'data-workspace-id', 'src']);
    expect([script.dataset.workspaceId, script.dataset.assetBase, script.dataset.apiBase]).toEqual(['ws-test', 'https://cdn.test', 'https://api.test']);
    // What the two know of each other is in memory, the same object in both.
    expect(inner.__gs_window).toBe(w.__gs_window);
    expect(begun()).toEqual({ v: 1, cid: CID, draft: { cid: CID, text: 'متن نیمه‌کاره' }, stale: W.windowStale, fonts: 'https://cdn.test/widget/fonts.abc.css', state: '', gone: false, root: null });
    expect(w.document.documentElement.outerHTML + inner.document.documentElement.outerHTML).not.toContain(CID);
    expect(w.document.documentElement.outerHTML + inner.document.documentElement.outerHTML).not.toContain('نیمه‌کاره');
  });

  it('is offered once its file is in, though nothing else happens then', async () => {
    const begins = page({ open: false });
    // (The widget is there, its panel not open yet.)
    const append = vi.mocked(document.head.appendChild);
    const load = append.getMockImplementation()!;
    let late: HTMLScriptElement | null = null;
    append.mockImplementation(((node: HTMLScriptElement) => (/\/runtime-window\b/.test(node.src || '') ? (late = node) : load(node))) as never);
    const h = await begins;
    h.runtime.open();
    await styled(h);
    await wait(50);
    expect([!!late, partIsIn(), toggle(h)]).toEqual([true, true, null]);
    new Function(MODULE).call(window);
    late!.onload!(new Event('load'));
    await flush(3);
    expect(ids(h)).toEqual(['window']);
  });

  it('gives the page\'s nonce to the tag, and whom the site said the visitor is in memory only', async () => {
    const h = await page({}, { _loader: { src: LOADER.src, nonce: 'r4nd0m' } });
    win.__gs_identify_data = { name: 'Sara', email: 'sara@example.com' };
    await press(h);
    expect(tag(opened[0].win).nonce).toBe('r4nd0m');
    expect((frameIn(opened[0].win).contentWindow as unknown as Dict).__gs_identify_data).toEqual({ name: 'Sara', email: 'sara@example.com' });
    expect(opened[0].win.document.documentElement.outerHTML + frameIn(opened[0].win).contentWindow!.document.documentElement.outerHTML).not.toContain('sara@');
  });

  it('leaves the panel until the window stands, then goes from the page with the text it took along', async () => {
    const h = await page();
    typeInto(input(h), 'یک');
    await press(h);
    expect(h.runtime.isOpen()).toBe(true);
    typeInto(input(h), 'یک دو'); // (typed on while the window starts)
    await wait(300);
    expect(begun().draft).toEqual({ cid: CID, text: 'یک دو' });
    expect(h.runtime.isOpen()).toBe(true);
    begun().state = 'ready';
    await wait(300);
    expect(h.runtime.isOpen()).toBe(false);
    expect(input(h).value).toBe('');
    expect(begun().draft).toBeNull();
    expect(h.posts.filter((p) => !/\/read$|\/realtime\/connect$/.test(p.url))).toEqual([]); // no request ended, moved or marked anything
    // Again: it only comes to the front.
    h.runtime.open();
    await flush(10);
    expect((await offered(h))!.label).toBe(W.windowGo);
    const { win: w } = opened[0];
    const at = w.document.body.firstElementChild;
    const focused = opened[0].focused;
    await press(h);
    expect(opened).toHaveLength(1);
    expect(opened[0].focused).toBe(focused + 1);
    expect(w.document.body.firstElementChild).toBe(at);
    expect(h.runtime.isOpen()).toBe(true);
  });

  it('loses nothing typed, and brings back nothing sent, in the moment between the window\'s look and the page\'s', async () => {
    for (const [last, handed] of [['یک دو', { cid: CID, text: 'یک دو' }], ['', null]] as const) {
      const h = await page();
      typeInto(input(h), 'یک');
      await press(h);
      await wait(300);
      const take = vi.fn();
      Object.assign(begun(), { state: 'ready', take });
      typeInto(input(h), last);
      await wait(300);
      expect(take.mock.calls).toEqual([[handed]]);
      expect([h.runtime.isOpen(), input(h).value]).toEqual([false, '']);
      await leave();
      fresh(); withTabs(); windows(); media(false);
    }
  });

  it('a second press while it starts does not begin it again', async () => {
    const h = await page();
    await press(h);
    const at = begun();
    await press(h);
    expect(begun()).toBe(at);
    expect(opened).toHaveLength(1);
  });

  it('writes a window again that the visitor\'s own reload left blank', async () => {
    const h = await page();
    await press(h);
    begun().state = 'ready';
    await wait(300);
    const w = opened[0].win;
    w.document.body.innerHTML = '';
    delete w.__gs_window;
    h.runtime.open();
    await flush(10);
    await press(h);
    expect(begun()).toMatchObject({ v: 1, cid: CID, state: '' });
    expect(tag(w).src).toBe(LOADER.src);
  });

  it('is not there on a phone, in a browser with an older loader, or while a call is live', async () => {
    const h = await page();
    expect(await offered(h)).not.toBeNull();
    media(true);
    expect(await offered(h).catch(() => null)).toBeNull();
    media(false);
    h.runtime.__test.callSurface({ phase: 'connecting' });
    await flush(5);
    expect(h.panel.querySelector('[data-chat-menu-action="window"]')).toBeNull();
    h.runtime.__test.callSurface({ phase: 'ended' });
    await flush(5);
    await leave();
    fresh(); withTabs(); windows(); media(false);
    const old = await page({}, { _loader: undefined });
    expect(ids(old)).toEqual([]);
  });

  it('says what has to go first: a quote, or a file, would be left behind without a word', async () => {
    const h = await page();
    click(h.q('[data-msg-reply="m2"]'));
    await flush(3);
    expect(await offered(h)).toEqual({ label: W.window, hint: W.windowHolds, disabled: true });
    await press(h);
    expect(opened).toEqual([]);
    click(h.q('[data-reply-cancel]'));
    await flush(3);
    expect(await offered(h)).toEqual({ label: W.window, hint: null, disabled: false });
  });

  it('one picked while the window was starting stays in sight in the page, and is said', async () => {
    const h = await page();
    typeInto(input(h), 'یک');
    await press(h);
    click(h.q('[data-msg-reply="m2"]'));
    begun().state = 'ready';
    await wait(300);
    expect([h.runtime.isOpen(), input(h).value, h.q('[data-reply-preview]')!.hidden, note(h)]).toEqual([true, '', false, W.windowHolds]);
  });

  it('says why it cannot while something is uploaded or recorded', async () => {
    const h = await page({ media: true }, { attachments: { enabled: true, voiceNotesEnabled: true, allowedMimes: ['image/png'], maxSizeMb: 1 } });
    click(h.q('[data-mic-btn]'));
    await flush(20);
    expect(await offered(h)).toEqual({ label: W.window, hint: W.windowBusy, disabled: true });
    click(toggle(h));
    await flush(3);
    click(item(h, 'window'));
    expect(opened).toEqual([]);
  });
});

describe('a window that does not come', () => {
  it('is said when the browser refuses it, and the chat stays as it is', async () => {
    for (const refuse of [() => null, () => { throw new Error('refused'); }]) {
      const h = await page();
      typeInto(input(h), 'متن');
      vi.mocked(window.open).mockImplementation(refuse as never);
      await press(h);
      await flush(5);
      expect(note(h)).toBe(W.windowBlocked);
      expect([h.runtime.isOpen(), input(h).value]).toEqual([true, 'متن']);
      await leave();
      fresh(); withTabs(); windows(); media(false);
    }
  });

  it('is said when a blocker closes it again at once, not when the visitor closes it', async () => {
    const h = await page();
    await press(h);
    opened[0].shut();
    await wait(300);
    expect(note(h)).toBe(W.windowBlocked);
    await leave();
    fresh(); withTabs(); windows(); media(false);
    const later = await page();
    await press(later);
    await wait(800);
    opened[0].shut();
    await wait(300);
    expect(note(later)).toBe('');
    expect(later.runtime.isOpen()).toBe(true);
  });

  it('is closed and said when it is another visitor\'s, or could not start', async () => {
    for (const state of ['other', 'failed']) {
      const h = await page();
      typeInto(input(h), 'متن');
      await press(h);
      begun().state = state;
      await wait(300);
      expect([state, opened[0].win.closed, note(h), h.runtime.isOpen(), input(h).value]).toEqual([state, true, W.windowFailed, true, 'متن']);
      expect((await offered(h))!.label).toBe(W.window);
      await leave();
      fresh(); withTabs(); windows(); media(false);
    }
  });

  it('is closed and said when the loader\'s file does not come, or nothing is heard for fifteen seconds', async () => {
    const h = await page();
    await press(h);
    tag(opened[0].win).dispatchEvent(new Event('error'));
    await wait(300);
    expect([opened[0].win.closed, note(h)]).toEqual([true, W.windowFailed]);
    await leave();
    fresh(); withTabs(); windows(); media(false);
    const slow = await page();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    click(toggle(slow));
    click(item(slow, 'window'));
    await vi.advanceTimersByTimeAsync(14_500);
    expect(opened[0].win.closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect([opened[0].win.closed, slow.runtime.isOpen()]).toEqual([true, true]);
    expect(note(slow)).toBe(W.windowFailed);
  });

  it('is not taken from somebody else\'s page of that name', async () => {
    const h = await page();
    const theirs = { closed: false, close: vi.fn(), focus: vi.fn(), get __gs_window(): never { throw new DOMException('cross-origin', 'SecurityError'); } };
    vi.mocked(window.open).mockReturnValue(theirs as never);
    await press(h);
    await flush(5);
    expect(theirs.close).toHaveBeenCalled();
    expect(note(h)).toBe(W.windowFailed);
  });
});

describe('a window that goes', () => {
  it('gives back what was typed in it and not sent, unless the page has a text of its own', async () => {
    for (const [here, after] of [['', 'از پنجره'], ['متن صفحه', 'متن صفحه']]) {
      const h = await page();
      await press(h);
      begun().state = 'ready';
      await wait(300);
      const other = new FakeChannel(CHANNEL);
      other.postMessage({ v: 1, t: 'win', s: 'open' });
      await flush();
      h.runtime.open();
      await flush(10);
      if (here) typeInto(input(h), here);
      expect((await offered(h))!.label).toBe(W.windowGo);
      Object.assign(begun(), { gone: true, draft: { cid: CID, text: 'از پنجره' } });
      opened[0].shut();
      other.postMessage({ v: 1, t: 'win', s: 'closed' });
      await flush(10);
      expect(input(h).value).toBe(after);
      expect((await offered(h))!.label).toBe(W.window);
      expect(h.posts.filter((p) => /close|end|leave/.test(p.url))).toEqual([]);
      await leave();
      fresh(); withTabs(); windows(); media(false);
    }
  });

  it('is known in a tab that did not open it, a new one too', async () => {
    const h = await page();
    const other = new FakeChannel(CHANNEL);
    expect((await offered(h))!.label).toBe(W.window);
    other.postMessage({ v: 1, t: 'win', s: 'here' });
    await flush();
    expect((await offered(h))!.label).toBe(W.windowGo);
    other.postMessage({ v: 1, t: 'win', s: 'closed' });
    await flush();
    expect((await offered(h))!.label).toBe(W.window);
  });
});

// ── In the frame the chat stands in ──────────────────────────────────────

interface Chat { frame: HTMLIFrameElement; at: Window & Dict; mark: Begun; closes: ReturnType<typeof vi.fn>; ui: { tell: (m: unknown) => void; language: () => void }; lent: Record<string, ReturnType<typeof vi.fn>>; here: Dict; words: Record<string, string> }
/** The module as the chat's own window has it: this page is the window, and the frame its document. */
function stand(over: Partial<Begun> = {}, here: Dict = {}): Chat {
  const frame = document.createElement('iframe');
  document.body.appendChild(frame);
  const at = frame.contentWindow as unknown as Window & Dict;
  at.document.title = 'Shop';
  const mark: Begun = { v: 1, cid: CID, draft: null, stale: '', fonts: '', state: '', gone: false, root: null, ...over };
  at.__gs_window = mark;
  const closes = vi.fn(); // loader.js's
  at.__gs_panel_close = closes;
  at.BroadcastChannel = FakeChannel;
  (at as unknown as { eval: (s: string) => void }).eval(MODULE);
  const state: Dict = { loaded: true, cid: CID, knows: () => true, text: '', call: false, busy: false, ...here };
  const lent = { say: vi.fn(), note: vi.fn(), heard: vi.fn(), draft: vi.fn(), hide: vi.fn(), show: vi.fn() };
  const words = { ...CONTROL_WORDS.en };
  const ui = (at.__gs_mod_window as { create: (l: Dict) => Chat['ui'] }).create({
    ctx: { workspaceId: 'ws-test', config: { _loader: LOADER, _assetBase: 'https://cdn.test', _apiBase: 'https://api.test', workspaceName: 'Nilufar' }, menuItems: [], menuChanged: null },
    conf: () => ({ words }), speaks: () => ({ locale: 'en', dir: 'ltr' }), here: () => state, chimed: { get: () => '', set() {} }, ...lent,
  });
  return { frame, at, mark, closes, ui, lent, here: state, words };
}
const pressKey = (at: Window & Dict, k: string, more: KeyboardEventInit = {}) => {
  const e = new (at as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more });
  at.document.dispatchEvent(e);
  return e;
};

describe('in the window', () => {
  let shut: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    // (What a frame knows as `window.top`: the test's own `window` is another object.)
    const probe = document.body.appendChild(document.createElement('iframe'));
    shut = vi.spyOn(probe.contentWindow!.top!, 'close').mockImplementation(() => {});
    probe.remove();
  });

  it('shows the current conversation once the list is in, with what was typed, and says it is ready', async () => {
    const c = stand({ draft: { cid: CID, text: 'نیمه' } }, { loaded: false });
    await wait(300);
    expect([c.mark.state, c.lent.show.mock.calls.length]).toEqual(['', 0]);
    c.here.loaded = true;
    await wait(300);
    expect(c.mark.state).toBe('ready');
    expect(c.lent.show).toHaveBeenCalledTimes(1);
    expect(c.lent.draft.mock.calls).toEqual([[CID, 'نیمه']]);
    expect((FakeChannel.said as Dict[]).filter((m) => m.t === 'win')).toEqual([{ v: 1, t: 'win', s: 'open' }]);
    // What was typed, or sent, where it came from after it looked.
    c.lent.draft.mockClear();
    c.mark.take!({ cid: CID, text: 'نیمه و بیشتر' });
    c.mark.take!(null);
    expect(c.lent.draft.mock.calls).toEqual([[CID, 'نیمه و بیشتر'], [CID, '']]);
    // It answers a tab that asks.
    const tab = new FakeChannel(CHANNEL);
    tab.postMessage({ v: 1, t: 'hello' });
    await flush();
    expect(FakeChannel.said.at(-1)).toEqual({ v: 1, t: 'win', s: 'here' });
  });

  it('says it is another visitor\'s when the list does not know the page\'s conversation, and shows nothing of it', async () => {
    const c = stand({}, { cid: null, knows: () => false });
    expect(c.mark.state).toBe('other');
    expect(c.lent.show).not.toHaveBeenCalled();
    expect(shut).not.toHaveBeenCalled();
    await wait(1050); // (the page would have closed it by now)
    expect(shut).toHaveBeenCalled();
  });

  it('is the same visitor\'s with an older conversation of the page, or with none', () => {
    expect(stand({}, { cid: 'other', knows: (id: string) => id === CID }).mark.state).toBe('ready');
    expect(stand({ cid: null }, { cid: null, knows: () => false }).mark.state).toBe('ready');
  });

  it('has the chat\'s title, with Core\'s count before it, in the language it speaks', async () => {
    const c = stand();
    expect(document.title).toBe('Chat with Nilufar');
    c.at.document.title = '(3) Shop';
    await flush();
    expect(document.title).toBe('(3) Chat with Nilufar');
    c.at.document.title = '(9+) Shop';
    await flush();
    expect(document.title).toBe('(9+) Chat with Nilufar');
    Object.assign(c.words, CONTROL_WORDS.tr);
    c.ui.language();
    expect(document.title).toBe(`(9+) ${CONTROL_WORDS.tr.windowTitle.replace('{name}', 'Nilufar')}`);
    expect(c.frame.title).toBe(CONTROL_WORDS.tr.windowTitle.replace('{name}', 'Nilufar'));
  });

  it('closes by its ×, not by a stray Escape', async () => {
    const c = stand();
    // Core's: a key that nothing in the panel took, and the header's ×, both call the loader's close.
    const close = () => (c.at.__gs_panel_close as () => void)();
    c.at.document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    pressKey(c.at, 'Escape');
    expect(c.closes).not.toHaveBeenCalled();
    await flush();
    close();
    expect(c.closes).toHaveBeenCalledTimes(1);
  });

  it('makes room for a newer window, but not in the middle of a call, a recording or an upload', async () => {
    const tab = new FakeChannel(CHANNEL);
    const c = stand();
    c.here.busy = true;
    tab.postMessage({ v: 1, t: 'win', s: 'open' });
    await flush();
    expect(shut).not.toHaveBeenCalled();
    c.here.busy = false;
    tab.postMessage({ v: 1, t: 'win', s: 'open' });
    await flush();
    expect(shut).toHaveBeenCalledTimes(1);
    // The newer one is there: nothing says that the window is gone.
    c.here.text = 'typed here';
    c.at.dispatchEvent(new (c.at as unknown as { Event: typeof Event }).Event('pagehide'));
    expect(c.mark).toMatchObject({ gone: true, draft: { cid: CID, text: 'typed here' } });
    expect((FakeChannel.said as Dict[]).filter((m) => m.s === 'closed')).toEqual([]);
  });

  it('leaves what was typed and says it is gone as it goes', () => {
    const c = stand({}, { text: 'typed here' });
    c.at.dispatchEvent(new (c.at as unknown as { Event: typeof Event }).Event('pagehide'));
    expect(c.mark).toMatchObject({ gone: true, draft: { cid: CID, text: 'typed here' } });
    expect(FakeChannel.said.at(-1)).toEqual({ v: 1, t: 'win', s: 'closed' });
  });

  describe('a reload', () => {
    const others = (c: Chat) => Array.from(document.querySelectorAll('iframe')).filter((f) => f !== c.frame);

    it('begins the chat again beside the old one, which stays until the new one stands', async () => {
      const c = stand({}, { text: 'half' });
      const e = pressKey(c.at, 'F5');
      expect(e.defaultPrevented).toBe(true);
      const [next] = others(c);
      expect(next.style.visibility).toBe('hidden');
      expect(c.frame.isConnected).toBe(true);
      const mark = (next.contentWindow as Popup).__gs_window!;
      expect(mark).toMatchObject({ v: 1, cid: null, draft: { cid: CID, text: 'half' }, state: '' });
      expect(mark.root).toBe(c.mark);
      expect((next.contentWindow as Window).document.title).toBe('Shop');
      expect((next.contentWindow as Window).document.querySelector('script')!.src).toBe(LOADER.src);
      pressKey(c.at, 'F5');
      expect(others(c)).toHaveLength(1);
      // What another tab opens meanwhile is not this window's business.
      new FakeChannel(CHANNEL).postMessage({ v: 1, t: 'win', s: 'open' });
      await flush();
      expect(shut).not.toHaveBeenCalled();
      mark.state = 'ready';
      await wait(300);
      expect(c.frame.isConnected).toBe(false);
      expect(next.style.visibility).toBe('');
      expect(c.mark.gone).toBe(false);
    });

    it('takes along what is typed until the new one is there', async () => {
      const c = stand({}, { text: 'half' });
      pressKey(c.at, 'F5');
      const mark = (others(c)[0].contentWindow as Popup).__gs_window!;
      const take = vi.fn();
      Object.assign(mark, { state: 'ready', take });
      c.here.text = 'half and more';
      await wait(300);
      expect(take.mock.calls).toEqual([[{ cid: CID, text: 'half and more' }]]);
      expect(c.frame.isConnected).toBe(false);
    });

    it('is Ctrl+R and ⌘R too, on any keyboard, and no other key', () => {
      const tries: Array<[string, KeyboardEventInit, boolean]> = [
        ['r', { ctrlKey: true, code: 'KeyR' }, true], ['R', { ctrlKey: true, shiftKey: true, code: 'KeyR' }, true], ['r', { metaKey: true, code: 'KeyR' }, true],
        ['ق', { ctrlKey: true, code: 'KeyR' }, true], // a Persian keyboard
        ['r', { ctrlKey: true, code: 'KeyO' }, true], ['p', { ctrlKey: true, code: 'KeyR' }, false], // a keyboard of another order
        ['r', {}, false], ['ق', { code: 'KeyR' }, false], ['r', { ctrlKey: true, altKey: true, code: 'KeyR' }, false], ['F6', {}, false],
      ];
      for (const [k, more, yes] of tries) {
        const c = stand();
        expect([k, more, pressKey(c.at, k, more).defaultPrevented]).toEqual([k, more, yes]);
        document.body.innerHTML = '';
      }
    });

    it('that cannot start leaves the old chat and says so', async () => {
      const c = stand();
      pressKey(c.at, 'F5');
      const [next] = others(c);
      (next.contentWindow as Popup).__gs_window!.state = 'failed';
      await wait(300);
      expect([others(c).length, c.frame.isConnected, c.frame.style.opacity]).toEqual([0, true, '']);
      expect(c.lent.note).toHaveBeenCalledWith(CONTROL_WORDS.en.windowStale);
      pressKey(c.at, 'F5'); // and may be tried again
      expect(others(c)).toHaveLength(1);
    });

    it('waits for a call, a recording or an upload', () => {
      const c = stand({}, { busy: true });
      expect(pressKey(c.at, 'F5').defaultPrevented).toBe(true);
      expect(others(c)).toHaveLength(0);
      expect(c.lent.note).toHaveBeenCalledWith(CONTROL_WORDS.en.windowBusy);
    });

    it('and for a file or a quote that was not sent; a newer window does not take its place either', async () => {
      const c = stand({}, { holds: true });
      pressKey(c.at, 'F5');
      expect(others(c)).toHaveLength(0);
      expect(c.lent.note).toHaveBeenCalledWith(CONTROL_WORDS.en.windowHolds);
    });

    it('that the visitor does not wait for loses nothing: the old chat still has what was typed', async () => {
      const c = stand({}, { text: 'half' });
      pressKey(c.at, 'F5');
      c.at.dispatchEvent(new (c.at as unknown as { Event: typeof Event }).Event('pagehide'));
      expect(c.mark).toMatchObject({ gone: true, draft: { cid: CID, text: 'half' } });
      expect(FakeChannel.said.at(-1)).toEqual({ v: 1, t: 'win', s: 'closed' });
    });
  });
});
