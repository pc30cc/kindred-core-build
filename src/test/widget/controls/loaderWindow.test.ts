/**
 * The SHIPPED loader.js in the chat's own window, and what it hands Core for
 * one (docs/visitor-widget/P6.md §7.3, §7.4). runtime-window.js writes that
 * page and puts `window.__gs_window` on it before the loader runs.
 *
 *  - the panel is open at once and fills the window, there is no launcher to
 *    press, and its × closes the window;
 *  - it is no page of the site: nothing is tracked, no presence, no Smart
 *    Engagement, and a team that is away does not take the widget from it;
 *  - it carries no store's mark, which on a page of the shop means "signed
 *    out": the visitor's link with the shop is left alone;
 *  - whatever fails is told to the page that opened it, and said in the
 *    window itself in the page's words;
 *  - Core gets the loader's own address and nonce only while the workspace
 *    has the window, and on every other page nothing is different.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const LOADER = readFileSync(resolve(process.cwd(), 'public/widget/loader.js'), 'utf8');
const WS = 'ws-test';
const STALE = 'This window has lost its connection to the site.';
type Win = Record<string, unknown>;
const w = window as unknown as Win;
type Mark = { v: number; cid: null; draft: null; stale: string; fonts: string; state: string; root: unknown };
const mark = (over: Partial<Mark> = {}): Mark => ({ v: 1, cid: null, draft: null, stale: STALE, fonts: 'https://cdn.test/widget/fonts.0123abcd.css', state: '', root: null, ...over });

const CONFIG = {
  enabled: true, features: { chat: true, visitorTracking: true }, primaryColor: '#3B82F6', templateId: 'default', locale: 'en',
  styleUrl: 'https://cdn.test/widget/runtime.0123abcd.css', runtimeUrl: 'https://cdn.test/widget/runtime.0123abcd.js',
  presentationRegistryUrl: 'https://cdn.test/widget/presentation-registry.0123abcd.js', presentationUrl: 'https://cdn.test/widget/presentation-default.0123abcd.js',
  presentationStyleUrl: 'https://cdn.test/widget/presentation-default.0123abcd.css', presentationFontsUrl: 'https://cdn.test/widget/fonts.0123abcd.css',
  callRuntimeUrl: 'https://cdn.test/widget/runtime-call.0123abcd.js', loaderVersion: 'lv1',
  controls: { menu: false, window: true, end: false, export: false, words: {}, styleUrl: null },
  smart: { enabled: true, engineUrl: 'https://cdn.test/widget/smart-engine.js', rules: [{ id: 'r1', version: 1, mode: 'bubble', trigger: { type: 'time_on_page', seconds: 999 } }] },
};
interface Opts { config?: Win; boot?: Win; status?: number; failing?: RegExp; attrs?: Record<string, string>; nonce?: string; noRuntime?: boolean }

let requests: string[];
let asked: string[];
let init: ReturnType<typeof vi.fn>;
let open: ReturnType<typeof vi.fn>;
let isOpen: boolean;

async function boot(opts: Opts = {}): Promise<ShadowRoot | null> {
  const script = document.createElement('script');
  script.setAttribute('src', 'https://app.test/widget/loader.js?v=3');
  for (const [k, v] of Object.entries({ 'data-workspace-id': WS, 'data-asset-base': 'https://cdn.test', 'data-api-base': 'https://api.test', ...opts.attrs })) script.setAttribute(k, v);
  if (opts.nonce) script.nonce = opts.nonce;
  document.head.appendChild(script);
  const watch = (target: Node) => {
    const real = target.appendChild.bind(target);
    vi.spyOn(target, 'appendChild').mockImplementation(((node: HTMLElement & { src?: string; href?: string }) => {
      const url = node.src || node.href || '';
      if (node.tagName === 'SCRIPT' || node.tagName === 'LINK') {
        asked.push(url);
        setTimeout(() => node.dispatchEvent(new Event(opts.failing?.test(url) ? 'error' : 'load')), 0);
      }
      return real(node);
    }) as never);
  };
  const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)), clone() { return this; }, headers: { get: () => null } });
  w.fetch = vi.fn((url: string) => {
    requests.push(String(url).replace('https://api.test', ''));
    if (!/\/api\/widget\/boot/.test(String(url))) return Promise.resolve(json({ ok: true, session_id: 's1' }));
    return Promise.resolve(opts.status ? json({ error: 'x' }, opts.status) : json({ session_token: 't', workspace_id: WS, protocol: 3, availability: { state: 'online' }, config: { ...CONFIG, ...opts.config }, ...opts.boot }));
  });
  watch(document.head);
  // The widget's own root, watched from its first child on.
  const attach = Element.prototype.attachShadow;
  vi.spyOn(Element.prototype, 'attachShadow').mockImplementation(function (this: Element, how) {
    const root = attach.call(this, how);
    watch(root);
    return root;
  });
  w.__gs_presentation_default = { prepare: () => Promise.resolve(), create: () => ({}) };
  w.__gs_presentation_registry = { resolve: () => ({ globalKey: '__gs_presentation_default' }) };
  isOpen = false;
  open = vi.fn(() => { isOpen = true; return true; });
  init = vi.fn(() => ({ open, close() { isOpen = false; }, toggle() {}, isOpen: () => isOpen }));
  if (!opts.noRuntime) w.__gs_runtime = { init };
  new Function(LOADER).call(window);
  for (let i = 0; i < 24; i++) await new Promise((r) => setTimeout(r, 0));
  return document.querySelector('gs-widget')?.shadowRoot ?? null;
}
const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));
const shell = (root: ShadowRoot | null) => root!.querySelector<HTMLElement>('.shell')!;

beforeEach(() => {
  document.head.innerHTML = ''; document.body.innerHTML = ''; document.body.removeAttribute('style'); document.documentElement.removeAttribute('style');
  localStorage.clear(); sessionStorage.clear();
  for (const key of Object.keys(w)) if (key.startsWith('__gs')) delete w[key];
  requests = []; asked = [];
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); document.cookie = 'gs_active=; max-age=0; path=/'; });

describe('the loader in the chat\'s own window', () => {
  it('opens the panel by itself, over the whole window, with no launcher to press', async () => {
    w.__gs_window = mark();
    const root = await boot();
    expect(init).toHaveBeenCalledTimes(1);
    expect(open.mock.calls).toEqual([[false]]);
    expect([...shell(root).classList]).toEqual(expect.arrayContaining(['shell', 'gs-window', 'no-anim', 'gs-mobile-open']));
    root!.querySelector<HTMLElement>('.launcher')!.click();
    await settle(20);
    expect(open).toHaveBeenCalledTimes(1);
    expect((w.__gs_window as Mark).state).toBe(''); // (Core's module says "ready", not the loader)
  });

  it('begins quietly when it takes the place of the one before it (a reload): the focus is there', async () => {
    w.__gs_window = mark({ root: mark() });
    await boot();
    expect(open.mock.calls).toEqual([[true]]);
  });

  it('is on no other page: a page of the site waits for the visitor', async () => {
    for (const other of [undefined, {}, { v: 2 }, 'x']) {
      if (other !== undefined) w.__gs_window = other;
      const root = await boot();
      expect(init).not.toHaveBeenCalled();
      expect(shell(root).classList.contains('gs-window')).toBe(false);
      expect(shell(root).classList.contains('gs-mobile-open')).toBe(false);
      vi.restoreAllMocks();
      document.head.innerHTML = ''; document.body.innerHTML = '';
      for (const key of Object.keys(w)) if (key.startsWith('__gs')) delete w[key];
    }
  });

  it('counts as no visit: nothing is tracked, no presence, no rule of the page runs', async () => {
    await boot();
    await settle(2300);
    expect(requests.filter((u) => /\/track|visitor-presence/.test(u)).length).toBeGreaterThan(0); // (a page of the site is one)
    vi.restoreAllMocks();
    document.head.innerHTML = ''; document.body.innerHTML = '';
    for (const key of Object.keys(w)) if (key.startsWith('__gs')) delete w[key];
    requests = []; asked = [];
    w.__gs_window = mark();
    await boot();
    await settle(2300);
    expect(requests).toEqual(['/api/widget/boot']);
    expect(asked.filter((u) => u.includes('smart-engine'))).toEqual([]);
  });

  it('stays while the team is away and the workspace hides its widget then', async () => {
    const away = { availability: { state: 'offline', offline_mode: 'hide_widget' } };
    expect((await boot({ boot: away }))?.querySelector('.shell') ?? null).toBeNull();
    vi.restoreAllMocks();
    document.head.innerHTML = ''; document.body.innerHTML = '';
    for (const key of Object.keys(w)) if (key.startsWith('__gs')) delete w[key];
    w.__gs_window = mark();
    await boot({ boot: away });
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('leaves the visitor\'s link with the shop alone, though it carries no mark of one', async () => {
    const linked = `gs:commerce-linked:${WS}`;
    localStorage.setItem(linked, '1');
    await boot();
    expect(requests).toContain('/api/widget/commerce/identity/unlink'); // (a page of the shop with nobody signed in)
    vi.restoreAllMocks();
    document.head.innerHTML = ''; document.body.innerHTML = '';
    for (const key of Object.keys(w)) if (key.startsWith('__gs')) delete w[key];
    localStorage.setItem(linked, '1');
    requests = [];
    w.__gs_window = mark();
    await boot();
    expect(requests.filter((u) => u.includes('/commerce/'))).toEqual([]);
    expect(localStorage.getItem(linked)).toBe('1');
  });

  it('is closed by its ×', async () => {
    const close = vi.spyOn(window, 'close').mockImplementation(() => {});
    w.__gs_window = mark();
    await boot();
    (w.__gs_panel_close as () => void)();
    expect(close).toHaveBeenCalledTimes(1);
    expect(isOpen).toBe(true); // (nothing of the conversation was closed)
  });

  const failures: Array<[string, Opts]> = [
    ['the widget is turned off', { config: { enabled: false } }],
    ['the server has disabled it', { boot: { disabled: true } }],
    ['the window is turned off meanwhile', { config: { controls: undefined } }],
    ['the site is refused', { status: 403 }],
    ['the runtime does not come', { failing: /runtime\.(0123abcd\.)?js/ }],
    ['the template does not come', { failing: /presentation-default/ }],
    ['a file has no address', { config: { runtimeUrl: null } }],
    ['the runtime is none', { noRuntime: true }],
    ['there is no server', { attrs: { 'data-api-base': '' } }],
  ];
  it.each(failures)('says that it failed when %s: to the page, and in the window in the page\'s words', async (_what, opts) => {
    w.__gs_window = mark();
    await boot(opts);
    await settle(80);
    expect((w.__gs_window as Mark).state).toBe('failed');
    expect(document.body.textContent).toBe(STALE);
    expect(document.querySelector('gs-widget')).toBeNull();
    // In the widget's face, not the browser's.
    expect(document.getElementById('gs-presentation-fonts')?.getAttribute('href') ?? mark().fonts).toBe(mark().fonts);
    expect(document.body.style.font).toContain('var(--gs-presentation-font');
  });
});

describe('what Core gets to begin a window with', () => {
  const given = () => init.mock.calls[0][0] as Win;
  const press = async (root: ShadowRoot | null) => { root!.querySelector<HTMLElement>('.launcher')!.click(); await settle(60); };

  it('is the loader\'s own address and nonce, while the workspace has the window', async () => {
    await press(await boot({ nonce: 'r4nd0m' }));
    expect(given()._loader).toEqual({ src: 'https://app.test/widget/loader.js?v=3', nonce: 'r4nd0m' });
    expect(given()).toMatchObject({ _apiBase: 'https://api.test', _assetBase: 'https://cdn.test' });
  });

  it('and nothing otherwise', async () => {
    for (const controls of [undefined, { ...CONFIG.controls, window: false }]) {
      await press(await boot({ config: { controls } }));
      expect('_loader' in given()).toBe(false);
      vi.restoreAllMocks();
      document.head.innerHTML = ''; document.body.innerHTML = '';
      for (const key of Object.keys(w)) if (key.startsWith('__gs')) delete w[key];
    }
  });
});
