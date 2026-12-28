/**
 * The visitor's language in the shipped loader.js (docs/visitor-widget/P2A.md
 * §5.2, §7.2): the pick of an earlier page goes with the first request, so
 * the first paint is in it; the button and the loader's own words follow
 * `config.language`; and a switch in the page reaches the shell. Without
 * `config.language` nothing of it exists.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const LOADER_SRC = readFileSync(resolve(process.cwd(), 'public/widget/loader.js'), 'utf8');
const KEY = 'gs:lang:ws-test';
type Dict = Record<string, unknown>;
const win = () => window as unknown as Dict;
const OPTIONS = [{ id: 'fa', name: 'فارسی', dir: 'rtl' }, { id: 'de', name: 'Deutsch', dir: 'ltr' }, { id: 'ar', name: 'العربية', dir: 'rtl' }];
const german = (extra: Dict = {}) => ({
  id: 'de', dir: 'ltr', intl: 'de-DE',
  loader: { openChat: 'Chat öffnen', closeChat: 'Chat schließen' },
  ...extra,
});
const CONFIG = { enabled: true, features: { chat: true }, primaryColor: '#123456', templateId: 'default', locale: 'fa' };

const ASSETS = {
  runtimeUrl: 'https://app.test/widget/runtime-de.0123456789ab.js',
  styleUrl: 'https://app.test/widget/runtime.0123456789ab.css',
  presentationRegistryUrl: 'https://app.test/widget/presentation-registry.0123456789ab.js',
  presentationUrl: 'https://app.test/widget/presentation-default.0123456789ab.js',
  presentationStyleUrl: 'https://app.test/widget/presentation-default.0123456789ab.css',
};

const flush = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0)); };
const answer = (payload: unknown) => ({ ok: true, status: 200, json: () => Promise.resolve(payload), text: () => Promise.resolve(JSON.stringify(payload)), headers: { get: () => null } });
let fetchMock: ReturnType<typeof vi.fn>;
const calls = (part: string) => fetchMock.mock.calls.filter((c) => String(c[0]).includes(part));
const bootBody = () => JSON.parse(String((calls('/api/widget/boot')[0][1] as { body: string }).body)) as Dict;
const shell = () => document.querySelector('gs-widget')!.shadowRoot!.querySelector<HTMLElement>('.shell')!;
const launcher = () => document.querySelector('gs-widget')!.shadowRoot!.querySelector<HTMLElement>('.launcher')!;
let mounted: Dict | null = null;

/** `inline: false` = the config is asked for on its own (GET /config). */
async function boot(config: Dict, { inline = true } = {}) {
  document.head.innerHTML = '';
  document.body.innerHTML = '';
  for (const k of ['__gs', '__gs_id', '__gs_api_base', '__gs_loaded', '__gs_loader_injected', '__gs_token', '__gs_runtime', '__gs_policy', '__gs_call_url']) delete win()[k];
  const el = document.createElement('script');
  el.setAttribute('src', 'https://app.test/widget/loader.js');
  document.head.appendChild(el);
  win().__gs_id = 'ws-test';
  win().__gs_api_base = 'https://api.test';
  mounted = null;
  win().__gs_runtime = {
    VERSION: 'test',
    init: (config: Dict, shell: Dict) => { mounted = { config, shell }; return { destroy() {}, open() {}, close() {}, isOpen: () => false }; },
  };
  // jsdom loads no file: every script and stylesheet (the shadow root's too) answers "loaded".
  const real = Node.prototype.appendChild;
  vi.spyOn(Node.prototype, 'appendChild').mockImplementation(function <T extends Node>(this: Node, node: T): T {
    const tag = node as unknown as HTMLElement;
    if (tag.tagName === 'SCRIPT' || tag.tagName === 'LINK') setTimeout(() => tag.dispatchEvent(new Event('load')), 0);
    return real.call(this, node) as T;
  });
  fetchMock = vi.fn((url: string) => {
    if (String(url).includes('/api/widget/boot')) {
      return Promise.resolve(answer({ session_token: 'tok', workspace_id: 'ws-test', availability: { state: 'online' }, protocol: 2, ...(inline ? { config } : {}) }));
    }
    return Promise.resolve(answer(String(url).includes('/api/widget/config') ? config : {}));
  });
  win().fetch = fetchMock;
  new Function(LOADER_SRC).call(window);
  await flush();
}

beforeEach(() => { window.localStorage.clear(); window.sessionStorage.clear(); });
afterEach(() => { vi.restoreAllMocks(); });

describe('the pick of an earlier page', () => {
  it('goes with the bootstrap, and with GET /config when that is asked for', async () => {
    window.localStorage.setItem(KEY, 'de');
    await boot({ ...CONFIG, locale: 'en', language: german({ options: OPTIONS }) }, { inline: false });
    expect(bootBody().ui_language).toBe('de');
    expect(String(calls('/api/widget/config')[0][0])).toBe('https://api.test/api/widget/config?workspace_id=ws-test&ui_language=de');
    expect(window.localStorage.getItem(KEY)).toBe('de');
  });

  it('without one the requests are what they were', async () => {
    await boot(CONFIG, { inline: false });
    expect(bootBody()).not.toHaveProperty('ui_language');
    expect(String(calls('/api/widget/config')[0][0])).toBe('https://api.test/api/widget/config?workspace_id=ws-test');
  });

  it('is forgotten when the widget answers in another language (it is no longer offered)', async () => {
    window.localStorage.setItem(KEY, 'ja');
    await boot({ ...CONFIG, locale: 'en', language: german({ options: OPTIONS }) });
    expect(bootBody().ui_language).toBe('ja');
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  it('is kept while the workspace offers no choice (a fixed language, or the feature off): it may come back', async () => {
    window.localStorage.setItem(KEY, 'ar');
    await boot({ ...CONFIG, language: german() });
    expect(window.localStorage.getItem(KEY)).toBe('ar');
    await boot(CONFIG);
    expect(window.localStorage.getItem(KEY)).toBe('ar');
  });

  it('a browser that refuses storage boots as if there were none', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('denied', 'SecurityError'); });
    await boot({ ...CONFIG, locale: 'en', language: german({ options: OPTIONS }) });
    expect(bootBody()).not.toHaveProperty('ui_language');
    expect(launcher().getAttribute('aria-label')).toBe('Chat öffnen');
  });
});

describe('the button and the shell', () => {
  it('the button\'s name comes with the language', async () => {
    await boot({ ...CONFIG, locale: 'en', language: german() });
    expect(launcher().getAttribute('aria-label')).toBe('Chat öffnen');
  });

  it.each([
    ['ar', { id: 'ar', dir: 'rtl', intl: 'ar-u-nu-latn' }, 'rtl'],
    ['de', german(), 'ltr'],
    ['no language object (fa)', undefined, 'rtl'],
  ])('an animated launcher lies in the language\'s direction: %s', async (_label, language, dir) => {
    await boot({ ...CONFIG, ...(language ? { locale: 'en', language } : {}), fabStyleUrl: 'https://app.test/widget/runtime-fab.css', fab: { icon: 'orb', shape: 'pill', label: 'Hi' } });
    expect(launcher().className).toContain('fx-pill');
    expect(launcher().dir).toBe(dir);
  });

  it('a switch in the page: the shell\'s language and the button\'s name follow at once', async () => {
    const config: Dict = { ...CONFIG, locale: 'en', fabStyleUrl: 'https://app.test/widget/runtime-fab.css', fab: { icon: 'orb', shape: 'circle' }, ...ASSETS, language: german({ options: OPTIONS }) };
    await boot(config);
    launcher().click();
    for (let i = 0; i < 40 && !mounted; i++) await flush();
    expect(mounted, 'the runtime was mounted').not.toBeNull();
    // The call module's address comes from the runtime's, whatever its language's name.
    expect(win().__gs_call_url).toBe('https://app.test/widget/runtime-call.js');
    const { config: live, shell: api } = mounted! as { config: { language: Dict }; shell: { onLanguage(): void } };
    live.language = { id: 'ar', dir: 'rtl', intl: 'ar-u-nu-latn', options: OPTIONS, loader: { openChat: 'فتح المحادثة', closeChat: 'إغلاق المحادثة' } };
    api.onLanguage();
    expect(shell().lang).toBe('ar');
    expect(launcher().dir).toBe('rtl');
    expect(launcher().getAttribute('aria-label')).toMatch(/المحادثة/);
    live.language = { id: 'tr', dir: 'ltr', intl: 'tr-TR', options: OPTIONS };
    api.onLanguage();
    expect(launcher().dir).toBe('ltr');
    expect(launcher().getAttribute('aria-label')).toMatch(/^Sohbeti/);
  });

  it.each([
    ['inside the button', { icon: 'orb', shape: 'pill' }, () => launcher().getAttribute('data-fx')],
    ['on the card beside it', { icon: 'chat', shape: 'circle' }, () => document.querySelector('gs-widget')!.shadowRoot!.querySelector('.gs-fab-label .label-title')?.textContent],
  ])('a switch in the page: the owner\'s own text %s follows; without one there is none', async (_where, fab, shown) => {
    const config: Dict = { ...CONFIG, locale: 'en', fabStyleUrl: 'https://app.test/widget/runtime-fab.css', ...ASSETS, fab: { ...fab, label: 'Ask us' }, language: german({ options: OPTIONS }) };
    await boot(config);
    expect(shown()).toBe('Ask us');
    launcher().click();
    for (let i = 0; i < 40 && !mounted; i++) await flush();
    const { config: live, shell: api } = mounted! as { config: Dict; shell: { onLanguage(): void } };
    const card = document.querySelector('gs-widget')!.shadowRoot!.querySelector('.gs-fab-label');
    live.fab = { ...fab, label: 'Fragen Sie uns' };
    api.onLanguage();
    if (card) expect(card.querySelector('.label-title')!.textContent).toBe('Fragen Sie uns');
    else expect(shown()).toBe('Fragen Sie uns');
  });

  it('the count on the local kit\'s button is in the digits of the language spoken now, and nobody is told of a new one', async () => {
    const persian = { id: 'fa', dir: 'rtl', intl: 'fa-IR', options: OPTIONS };
    await boot({ ...CONFIG, edition: 'iran', ...ASSETS, language: persian });
    expect(launcher().classList.contains('lk-kit')).toBe(true);
    launcher().click();
    for (let i = 0; i < 40 && !mounted; i++) await flush();
    const { config: live, shell: api } = mounted! as { config: { language: Dict }; shell: { onLanguage(): void; setUnread(n: number): void } };
    const badge = () => launcher().querySelector('.badge')?.textContent ?? null;
    api.setUnread(2);
    expect(badge()).toBe('۲');
    const told = vi.fn();
    (win().__gs as { push(c: unknown[]): void }).push(['onUnreadChange', told]);
    live.language = german({ options: OPTIONS }); api.onLanguage();
    expect(badge()).toBe('2');
    live.language = persian; api.onLanguage();
    expect(badge()).toBe('۲');
    api.setUnread(0); api.onLanguage();
    expect(badge()).toBeNull();
    expect(told.mock.calls).toEqual([[0]]);
  });
});
