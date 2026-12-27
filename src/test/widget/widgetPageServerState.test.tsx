/**
 * WidgetPage over the real settings hooks and a small server that answers
 * late, or not at all:
 *
 *   - the domain list a save sends starts from the list the server holds: a
 *     second change waits for the first, and none is sent without a list;
 *   - settings that could not be read are said, with a way to try again,
 *     never drawn as an empty form;
 *   - the install code is offered only once the platform's API address is
 *     known;
 *   - a change waiting for its delay is saved to the workspace it was typed
 *     for, also when the page moves on to another one.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import { resolveWidgetUrls, widgetCspLines } from '@/lib/widgetEmbed';

const WS = { id: 'ws-1', name: 'Acme', slug: 'acme' };
const active = { workspace: WS };

vi.mock('@/features/phone-verification/PhoneVerificationGate', () => ({ PhoneVerificationGate: ({ children }: { children: unknown }) => children }));
vi.mock('@/hooks/useWorkspace', () => ({
  useCurrentWorkspace: () => active.workspace,
  useActiveWorkspace: () => active,
  useWorkspacePath: () => (path: string) => `/acme${path}`,
}));
vi.mock('@/hooks/useEntitlements', () => ({
  useWorkspaceEffectiveEntitlements: () => ({ data: { features: {}, modules: {}, limits: {} }, loading: false, error: null, reload: vi.fn() }),
}));
vi.mock('@/features/branding/BrandingContext', () => ({ useBrandingContext: () => ({ branding: null, platformName: 'WebYar' }) }));
vi.mock('@/hooks/useWidgetCatalog', () => ({
  useWorkspaceWidgetCatalog: () => ({ data: undefined, refetch: vi.fn() }),
  effectiveWorkspaceTemplate: () => ({ id: 'default', options: {} }),
  templateCardVisible: () => false,
}));
vi.mock('@/hooks/useKnowledgeBase', () => ({ useKBArticles: () => ({ data: [] }), useKBCategories: () => ({ data: [] }) }));
vi.mock('@/hooks/useWorkspaceMembers', () => ({ useWorkspaceMembers: () => ({ data: [] }) }));
vi.mock('@/hooks/useWorkspaceDomains', () => ({ useWorkspaceDomains: () => ({ data: [] }) }));
vi.mock('@/hooks/useTeamPresence', () => ({ useTeamPresence: () => ({ data: undefined }) }));
vi.mock('@/hooks/useWidgetIdentity', () => ({ useWidgetPrechatSettings: () => ({ data: undefined }) }));
vi.mock('@/hooks/usePlatformRegion', () => ({
  usePlatformRegion: () => ({ mode: 'single', allowedLocales: ['en'], canSwitchLanguage: false, currency: 'USD' }),
}));
vi.mock('@/hooks/useEdition', () => ({
  useEdition: () => ({ edition: 'iran', isInternational: false, ready: true }),
  useKnownEdition: () => 'iran',
}));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));
vi.mock('@/components/app/widget/WidgetLivePreview', () => ({ WidgetLivePreview: () => <div data-stub="preview" />, FAB_ICONS: {} }));
vi.mock('@/components/app/widget/smart/SmartRulesTab', () => ({ SmartRulesTab: () => <div data-stub="smart" /> }));
vi.mock('@/components/app/widget/PrechatSection', () => ({ PrechatSection: () => <div data-stub="prechat" /> }));
vi.mock('@/components/app/widget/LauncherStylePicker', () => ({ LauncherStylePicker: () => <div data-stub="launcher" /> }));

const { default: WidgetPage } = await import('@/pages/app/WidgetPage');

const PLATFORM = {
  id: 'p', widget_loader_base_url: 'https://cdn.test', widget_asset_base_url: 'https://cdn.test',
  widget_public_base_url: 'https://cdn.test', widget_api_base_url: 'https://api.test',
};
const server = {
  row: {} as Record<string, unknown>,
  /** ws-2's settings, and the saves it was sent. */
  other: { row: {} as Record<string, unknown>, patches: [] as unknown[] },
  patches: [] as Array<Record<string, unknown>>,
  settingsDown: false,
  refusePatch: false,
  /** Answers held back until release(). */
  hold: { patch: false, read: false },
  held: [] as Array<{ kind: 'patch' | 'read'; go: () => void }>,
  platform: 'ok' as 'ok' | 'down' | 'html' | 'unset',
};
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

async function serve(input: unknown, init?: RequestInit): Promise<Response> {
  const url = String(input);
  // What the server does, it does on arrival; the answer may take its time.
  let kind: 'patch' | 'read' | null = null;
  let res = answer({});
  if (url.includes('/platform/public')) {
    if (server.platform === 'down') return Promise.reject(new TypeError('Failed to fetch'));
    res = server.platform === 'html' ? new Response('<!doctype html>')
      : answer({ settings: server.platform === 'unset' ? { ...PLATFORM, widget_api_base_url: null } : PLATFORM });
  } else if (/\/api\/widget-settings\/ws-1$/.test(url)) {
    kind = init?.method === 'PATCH' ? 'patch' : 'read';
    if (init?.method === 'PATCH') {
      const patch = JSON.parse(String(init.body)) as Record<string, unknown>;
      server.patches.push(patch);
      if (server.refusePatch) res = answer({ error: 'busy' }, 500);
      else {
        server.row = { ...server.row, ...patch };
        res = answer({ settings: server.row });
      }
    } else res = server.settingsDown ? answer({ error: 'busy' }, 500) : answer({ settings: server.row });
  } else if (url.endsWith('/api/widget-settings/ws-2')) {
    if (init?.method === 'PATCH') server.other.patches.push(JSON.parse(String(init.body)));
    res = answer({ settings: server.other.row });
  }
  if (kind && server.hold[kind]) await new Promise<void>((go) => { server.held.push({ kind: kind!, go }); });
  return res;
}

beforeAll(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
});
beforeEach(() => {
  active.workspace = WS;
  Object.assign(server, {
    other: { row: { enabled: true, chat_enabled: true, allowed_domains: [], brand_name: 'Beta', locale: 'en' }, patches: [] },
    row: { enabled: true, chat_enabled: true, allowed_domains: ['a.com', 'b.com', 'c.com'], allow_subdomains: false, locale: 'en' },
    patches: [], settingsDown: false, refusePatch: false, hold: { patch: false, read: false }, held: [], platform: 'ok',
  });
  vi.stubGlobal('fetch', vi.fn(serve));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const page = () => (
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <I18nProvider initialLocale="en" initialTranslations={en}><WidgetPage /></I18nProvider>
      </QueryClientProvider>
    </MemoryRouter>
  );
  const view = render(page());
  return Object.assign(view, { again: () => view.rerender(page()) });
}
/** The roles of a whole page are slow to compute: plain selectors, and time for a busy machine. */
const until = (check: () => void) => waitFor(check, { timeout: 10_000 });
const tabs = () => [...document.querySelectorAll<HTMLElement>('[role="tab"]')];
async function open(name: string) {
  await until(() => expect(tabs().length).toBeGreaterThan(0));
  fireEvent.mouseDown(tabs().find((el) => el.textContent?.includes(name))!, { button: 0 });
}
const D = en.widgetPage.domains;
const buttons = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].filter((b) => b.textContent === name);
const listed = () => [...document.querySelectorAll('span.font-mono')].map((el) => el.textContent).filter((d) => /^[a-z]\.com$/.test(d ?? ''));
const removeDomain = (domain: string) => fireEvent.click(buttons(D.remove)[listed().indexOf(domain)]);
/** No save on its way: the buttons may be used. */
const idle = () => until(() => expect(buttons(D.add)[0].disabled).toBe(false));
/** Saves the server has seen. */
const saved = (n: number) => until(() => expect(server.patches).toHaveLength(n));
const release = async (kind: 'patch' | 'read') => {
  server.hold[kind] = false;
  await act(async () => { for (const h of server.held.filter((x) => x.kind === kind)) h.go(); });
};
function add(domain: string) {
  fireEvent.change(screen.getByPlaceholderText('example.com'), { target: { value: domain } });
  fireEvent.click(buttons(D.add)[0]);
}

// Whole pages, each rendered several times.
vi.setConfig({ testTimeout: 30_000 });

describe('Domains: every change starts from the list the server holds', () => {
  it('a removal asked for while another is being saved does not bring the first one back', async () => {
    mount();
    await open(en.widgetPage.tabs.domains);
    server.hold.patch = true;
    removeDomain('a.com');
    await saved(1);
    expect(buttons(D.remove).every((b) => b.disabled)).toBe(true);
    expect(buttons(D.add)[0].disabled).toBe(true);
    removeDomain('b.com');
    await release('patch');
    await idle();
    expect(server.patches).toEqual([{ allowed_domains: ['b.com', 'c.com'] }]);
    // Once the first is stored, the next one goes out, on top of it.
    removeDomain('b.com');
    await saved(2);
    expect(server.row.allowed_domains).toEqual(['c.com']);
  });

  it('the saved answer is on the page before its re-read, so a change right after builds on it', async () => {
    mount();
    await open(en.widgetPage.tabs.domains);
    server.hold.read = true;
    add('d.com');
    await idle();
    await until(() => expect(listed()).toEqual(['a.com', 'b.com', 'c.com', 'd.com']));
    add('e.com');
    await saved(2);
    expect(server.row.allowed_domains).toEqual(['a.com', 'b.com', 'c.com', 'd.com', 'e.com']);
    await release('read');
    await until(() => expect(listed()).toEqual(['a.com', 'b.com', 'c.com', 'd.com', 'e.com']));
  });

  it('after a refused change the buttons work again', async () => {
    mount();
    await open(en.widgetPage.tabs.domains);
    server.refusePatch = true;
    removeDomain('a.com');
    await saved(1);
    await idle();
    server.refusePatch = false;
    removeDomain('b.com');
    await saved(2);
    expect(server.row.allowed_domains).toEqual(['a.com', 'c.com']);
  });
});

describe('settings that could not be read', () => {
  it('are said, with no form to edit, and read again on request', async () => {
    server.settingsDown = true;
    const view = mount();
    await until(() => expect(document.body.textContent).toContain(en.widgetPage.loadFailed.title));
    expect(view.container.querySelector('[data-domains-any]')).toBeNull();
    expect(tabs()).toHaveLength(0);
    expect(server.patches).toEqual([]);
    server.settingsDown = false;
    fireEvent.click(buttons(en.widgetPage.loadFailed.retry)[0]);
    await open(en.widgetPage.tabs.domains);
    expect(listed()).toEqual(['a.com', 'b.com', 'c.com']);
  });
});

describe('Install: the code names the platform\'s API address', () => {
  // The code's own buttons; the workspace ID's carries its label.
  const copies = () => buttons(en.common.copy).filter((b) => !b.getAttribute('aria-label'));
  const snippets = (view: ReturnType<typeof mount>) => [...view.container.querySelectorAll('pre')].map((p) => p.textContent).join('\n');

  it('both versions, once the addresses are known', async () => {
    const view = mount();
    await open(en.widgetPage.tabs.install);
    await until(() => expect(copies()).toHaveLength(3));
    expect(snippets(view)).toContain('https://api.test');
    // Copy stands above its code, never over the first line.
    for (const copy of copies()) {
      expect(copy.className).not.toMatch(/(?:^|\s)absolute(?:\s|$)/);
      expect(copy.parentElement!.nextElementSibling!.tagName).toBe('PRE');
    }
    // What a site with a Content-Security-Policy adds, from the same addresses.
    const csp = screen.getByTestId('widget-csp').textContent!;
    expect(csp).toContain("style-src https://cdn.test 'unsafe-inline';");
    expect(csp).toContain('connect-src https://cdn.test https://api.test ');
  });

  it('the workspace ID beside the code, to copy into the WordPress plugin, even before the code can be offered', async () => {
    server.platform = 'unset';
    mount();
    await open(en.widgetPage.tabs.install);
    await until(() => expect(screen.queryAllByLabelText(en.integrationsPage.websiteId)).toHaveLength(1));
    expect(screen.getByLabelText<HTMLInputElement>(en.integrationsPage.websiteId).value).toBe(active.workspace.id);
    expect(screen.getByRole('button', { name: `${en.plugins.field.copy}: ${en.integrationsPage.websiteId}` })).toBeTruthy();
    expect(screen.getByRole('link', { name: en.integrationsPage.wordpress.plugin.download }).getAttribute('href')).toMatch(/^\/downloads\/[a-z]+-live-chat\.zip$/);
  });

  it.each(['webyar.ai', 'respok.app'])('the Content-Security-Policy lines name the hosts the panel runs with (%s)', (domain) => {
    const urls = resolveWidgetUrls({ widget_loader_base_url: `https://app.${domain}`, widget_api_base_url: `https://api.${domain}/` });
    expect(widgetCspLines(urls).split('\n')).toEqual([
      `script-src https://app.${domain};`,
      `style-src https://app.${domain} 'unsafe-inline';`,
      `font-src https://app.${domain};`,
      'img-src https: data: blob:;',
      'media-src https: blob:;',
      `connect-src https://app.${domain} https://api.${domain} wss://*.${domain};`,
    ]);
  });

  for (const state of ['down', 'html'] as const) {
    it(`not read (${state}): no code to copy, the reason and a retry instead`, async () => {
      server.platform = state;
      const view = mount();
      await open(en.widgetPage.tabs.install);
      // The hook asks twice before it gives up.
      await until(() => expect(screen.queryAllByText(en.widgetPage.install.loadFailed)).toHaveLength(1));
      expect(copies()).toHaveLength(0);
      expect(snippets(view)).not.toContain('example.com');
      server.platform = 'ok';
      fireEvent.click(buttons(en.widgetPage.loadFailed.retry)[0]);
      await until(() => expect(copies()).toHaveLength(3));
    });
  }

  it('not set by the platform: no code to copy, and who can set it', async () => {
    server.platform = 'unset';
    const view = mount();
    await open(en.widgetPage.tabs.install);
    await until(() => expect(screen.queryAllByText(en.widgetPage.install.missingUrls)).toHaveLength(1));
    expect(copies()).toHaveLength(0);
    expect(snippets(view)).not.toContain('example.com');
  });
});

it('another workspace opened on the same page: the waiting save goes to the first one, and nothing of it is drawn', async () => {
  const name = () => document.querySelector<HTMLInputElement>('#widget-brand-name');
  const view = mount();
  await until(() => expect(name()).not.toBeNull());
  fireEvent.change(name()!, { target: { value: 'Alpha' } });
  active.workspace = { id: 'ws-2', name: 'Beta Ltd', slug: 'beta' };
  view.again();
  await saved(1);
  expect(server.patches).toEqual([{ brand_name: 'Alpha' }]);
  await until(() => expect(name()?.value).toBe('Beta'));
  await act(async () => { await new Promise((r) => { setTimeout(r, 700); }); });
  expect(server.other.patches).toEqual([]);
});
