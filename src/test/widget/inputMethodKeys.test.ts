/**
 * The keys of an input method. Japanese, Chinese and Korean are typed through
 * one: Enter ends a word, Escape gives it up. Those presses are never the
 * widget's, in any template: no form goes, nothing closes, nothing is emptied
 * (the SHIPPED runtime.js with its modules). A browser marks such a key with
 * `isComposing`; Safari marks the Enter that ends a word by the code 229
 * alone. The module of the forms by itself is forms/moduleForm.test.ts, the
 * call widget's Escape callWidget/panelLoading.test.ts, and a real composition
 * e2e/widgetInputMethod.spec.ts.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, click, flush, key, resetWindow, typeInto, win, type BootOptions, type Harness } from './coreFeaturesHarness';
import { visitorLanguage } from '../../../shared/visitorLanguages';

/** The loader's part: Core asks it to close the panel. */
const closes = vi.fn();
beforeEach(() => { vi.useRealTimers(); resetWindow(); localStorage.clear(); closes.mockClear(); win.__gs_panel_close = closes; });
afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

const WAYS: Array<[string, KeyboardEventInit]> = [['composing', { isComposing: true }], ['the code 229 alone', { keyCode: 229 }]];
const CDN = 'https://cdn.test/widget/';
const LANGUAGE = {
  id: 'fa', dir: 'rtl', intl: 'fa-IR', packUrl: `${CDN}runtime-i18n-fa.12345678.js`, styleUrl: `${CDN}runtime-lang.12345678.css`,
  options: ['fa', 'ja'].map((id) => { const { name, dir } = visitorLanguage(id)!; return { id, name, dir }; }),
};
const at = new Date().toISOString();
const THREAD: Pick<BootOptions, 'conversations' | 'history'> = {
  conversations: [{ id: 'c1', operatorName: 'سارا', operatorOnline: true }],
  history: { c1: [{ id: 'v1', role: 'visitor', sender_type: 'visitor', text: 'سلام', time: at }, { id: 'a1', role: 'agent', sender_type: 'agent', sender_name: 'سارا', text: 'سلام', time: at }] },
};

describe.each(['default', 't1', 't2'] as const)('%s', (renderer) => {
  /** In the chat, the line up and the focus Core gives itself on opening (200 and 300 ms) behind it. */
  async function chat(opts: BootOptions = {}, cid?: string): Promise<Harness> {
    const h = boot({ renderer, ...opts });
    await flush(30);
    if (cid) h.runtime.__test.openConversation(cid);
    else h.runtime.setTab('chat');
    await flush(20);
    h.runtime.__test.setConnectionState('online');
    await new Promise((r) => setTimeout(r, 320));
    return h;
  }

  it.each(WAYS)('the Enter that ends a word sends no pre-chat, the next one does (%s)', async (_way, how) => {
    const h = await chat({ identity: { identity_state: 'anonymous', contact: null, prechat: { ask_name: true, require_name: true, ask_email: false, require_email: false, ask_phone: false, require_phone: false, timing: 'always' } } });
    const sent = () => h.posts.filter((p) => p.url.endsWith('/identity/prechat')).map((p) => p.body.name);
    typeInto(h.q<HTMLInputElement>('[data-prechat="name"]')!, 'やまだ');
    key(h.q('[data-prechat="name"]')!, 'Enter', how);
    await flush(20);
    expect(sent()).toEqual([]);
    typeInto(h.q<HTMLInputElement>('[data-prechat="name"]')!, '山田');
    key(h.q('[data-prechat="name"]')!, 'Enter');
    await flush(20);
    expect(sent()).toEqual(['山田']);
  });

  it.each(WAYS)('the Escape that gives a word up closes no widget and empties no search (%s)', async (_way, how) => {
    const h = await chat({ config: { helpSearch: true }, kb: { articles: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7'].map((id) => ({ id, slug: id, title: id })) } });
    const heard: KeyboardEvent[] = [];
    h.shadow.addEventListener('keydown', (e) => heard.push(e as KeyboardEvent), true);
    key(h.q('[data-msg-input]')!, 'Escape', how);
    h.runtime.setTab('help');
    await flush(20);
    const field = () => h.q<HTMLInputElement>('.kb-search, [data-kb-search]')!;
    typeInto(field(), 'へんぴん');
    key(field(), 'Escape', how);
    await flush();
    expect(field().value).toBe('へんぴん');
    expect(closes).not.toHaveBeenCalled();
    // The press stays the input method's: nothing took it from the browser.
    expect(heard.map((e) => e.defaultPrevented)).toEqual([false, false]);
    typeInto(field(), '');
    key(field(), 'Escape');
    expect(closes).toHaveBeenCalledTimes(1);
  });

  it.each(WAYS)('nor the open list of languages (%s)', async (_way, how) => {
    const h = boot({ renderer, config: { language: LANGUAGE, modules: { lang: `${CDN}runtime-lang.12345678.js` } } });
    await flush(20);
    h.shadow.querySelectorAll('link[data-gs-lang]').forEach((l) => l.dispatchEvent(new Event('load')));
    await flush(5);
    const button = h.q<HTMLButtonElement>('.gs-lang-btn')!;
    click(button);
    const open = () => button.getAttribute('aria-expanded');
    for (const k of ['ArrowDown', 'Enter', 'Escape']) key(h.shadow.activeElement!, k, how);
    expect([open(), h.shadow.activeElement!.getAttribute('data-lang')]).toEqual(['true', 'fa']);
    key(h.shadow.activeElement!, 'Escape');
    expect(open()).toBe('false');
    expect(closes).not.toHaveBeenCalled();
  });

  if (renderer !== 'default') {
    it.each(WAYS)('nor the chat\'s menu, nor the emoji (%s)', async (_way, how) => {
      const h = await chat(THREAD, 'c1');
      const dots = () => h.q('[data-chat-menu-toggle]')!;
      click(dots());
      await flush(5);
      key(h.q('[data-chat-menu-action]')!, 'Escape', how);
      await flush(5);
      expect(dots().getAttribute('aria-expanded')).toBe('true');
      key(h.q('[data-chat-menu-action]')!, 'Escape');
      await flush(5);
      expect(dots().getAttribute('aria-expanded')).toBe('false');

      click(h.q('[data-emoji-btn]'));
      await flush(10);
      const closed = () => h.q('[data-emoji-picker]')!.hasAttribute('hidden');
      const find = h.q<HTMLInputElement>('[data-emoji-search]');
      expect(!!find).toBe(renderer === 't1');
      if (find) {
        typeInto(find, 'はーと');
        for (const k of ['Escape', 'Enter']) key(find, k, how);
        expect([find.value, h.q<HTMLTextAreaElement>('[data-msg-input]')!.value]).toEqual(['はーと', '']);
        typeInto(find, '');
      }
      key(h.q('[data-msg-input]')!, 'Escape', how);
      expect(closed()).toBe(false);
      key(h.q('[data-msg-input]')!, 'Escape');
      expect(closed()).toBe(true);
      expect(closes).not.toHaveBeenCalled();
    });
  }
});
