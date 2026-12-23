/**
 * WidgetPage over the real settings hooks and a small server that answers
 * late, or not at all:
 *
 *   - the domain list a save sends starts from the list the server holds: a
 *     second change waits for the first, and none is sent without a list;
 *   - settings that could not be read are said, with a way to try again,
 *     never drawn as an empty form;
 *   - the install code is offered only once the platform's API address is
 *     known.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

const WS = { id: 'ws-1', name: 'Acme', slug: 'acme' };

vi.mock('@/features/phone-verification/PhoneVerificationGate', () => ({ PhoneVerificationGate: ({ children }: { children: unknown }) => children }));
vi.mock('@/hooks/useWorkspace', () => ({
  useCurrentWorkspace: () => WS,
  useActiveWorkspace: () => ({ workspace: WS }),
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
  }
  if (kind && server.hold[kind]) await new Promise<void>((go) => { server.held.push({ kind: kind!, go }); });
  return res;
}

beforeAll(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
});
beforeEach(() => {
  Object.assign(server, {
    row: { enabled: true, chat_enabled: true, allowed_domains: ['a.com', 'b.com', 'c.com'], allow_subdomains: false, locale: 'en' },
    patches: [], settingsDown: false, refusePatch: false, hold: { patch: false, read: false }, held: [], platform: 'ok',
  });
  vi.stubGlobal('fetch', vi.fn(serve));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <I18nProvider initialLocale="en" initialTranslations={en}><WidgetPage /></I18nProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}
const open = async (name: string) => fireEvent.mouseDown(await screen.findByRole('tab', { name: new RegExp(name) }), { button: 0 });
const D = en.widgetPage.domains;
const buttons = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].filter((b) => b.textContent === name);
const listed = () => [...document.querySelectorAll('span.font-mono')].map((el) => el.textContent).filter((d) => /^[a-z]\.com$/.test(d ?? ''));
const removeDomain = (domain: string) => fireEvent.click(buttons(D.remove)[listed().indexOf(domain)]);
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
const release = async (kind: 'patch' | 'read') => {
  server.hold[kind] = false;
  for (const h of server.held.filter((x) => x.kind === kind)) h.go();
  await settle();
};
function add(domain: string) {
  fireEvent.change(screen.getByPlaceholderText('example.com'), { target: { value: domain } });
  fireEvent.click(buttons(D.add)[0]);
}

describe('Domains: every change starts from the list the server holds', () => {
  it('a removal asked for while another is being saved does not bring the first one back', async () => {
    mount();
    await open(en.widgetPage.tabs.domains);
    server.hold.patch = true;
    removeDomain('a.com');
    await settle();
    expect(buttons(D.remove).every((b) => b.disabled)).toBe(true);
    expect(buttons(D.add)[0].disabled).toBe(true);
    removeDomain('b.com');
    await release('patch');
    expect(server.row.allowed_domains).toEqual(['b.com', 'c.com']);
    // Once the first is stored, the next one goes out, on top of it.
    removeDomain('b.com');
    await settle();
    expect(server.row.allowed_domains).toEqual(['c.com']);
  });

  it('the saved answer is on the page before its re-read, so a change right after builds on it', async () => {
    mount();
    await open(en.widgetPage.tabs.domains);
    server.hold.read = true;
    add('d.com');
    await settle();
    expect(listed()).toEqual(['a.com', 'b.com', 'c.com', 'd.com']);
    add('e.com');
    await settle();
    expect(server.row.allowed_domains).toEqual(['a.com', 'b.com', 'c.com', 'd.com', 'e.com']);
    await release('read');
    expect(listed()).toEqual(['a.com', 'b.com', 'c.com', 'd.com', 'e.com']);
  });

  it('after a refused change the buttons work again', async () => {
    mount();
    await open(en.widgetPage.tabs.domains);
    server.refusePatch = true;
    removeDomain('a.com');
    await settle();
    server.refusePatch = false;
    removeDomain('b.com');
    await settle();
    expect(server.row.allowed_domains).toEqual(['a.com', 'c.com']);
  });
});

describe('settings that could not be read', () => {
  it('are said, with no form to edit, and read again on request', async () => {
    server.settingsDown = true;
    const view = mount();
    expect(await screen.findByText(en.widgetPage.loadFailed.title)).toBeTruthy();
    expect(view.container.querySelector('[data-domains-any]')).toBeNull();
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    expect(server.patches).toEqual([]);
    server.settingsDown = false;
    fireEvent.click(screen.getByRole('button', { name: en.widgetPage.loadFailed.retry }));
    await open(en.widgetPage.tabs.domains);
    expect(screen.getByText('a.com')).toBeTruthy();
  });
});

describe('Install: the code names the platform\'s API address', () => {
  const copies = () => buttons(en.common.copy);
  const snippets = (view: ReturnType<typeof mount>) => [...view.container.querySelectorAll('pre')].map((p) => p.textContent).join('\n');

  it('both versions, once the addresses are known', async () => {
    const view = mount();
    await open(en.widgetPage.tabs.install);
    await waitFor(() => expect(copies()).toHaveLength(2));
    expect(snippets(view)).toContain('https://api.test');
  });

  for (const state of ['down', 'html'] as const) {
    it(`not read (${state}): no code to copy, the reason and a retry instead`, async () => {
      server.platform = state;
      const view = mount();
      await open(en.widgetPage.tabs.install);
      // The hook asks twice before it gives up.
      await waitFor(() => expect(screen.queryAllByText(en.widgetPage.install.loadFailed)).toHaveLength(1), { timeout: 4000 });
      expect(copies()).toHaveLength(0);
      expect(snippets(view)).not.toContain('example.com');
      server.platform = 'ok';
      fireEvent.click(screen.getByRole('button', { name: en.widgetPage.loadFailed.retry }));
      await waitFor(() => expect(copies()).toHaveLength(2));
    });
  }

  it('not set by the platform: no code to copy, and who can set it', async () => {
    server.platform = 'unset';
    const view = mount();
    await open(en.widgetPage.tabs.install);
    await waitFor(() => expect(screen.queryAllByText(en.widgetPage.install.missingUrls)).toHaveLength(1));
    expect(copies()).toHaveLength(0);
    expect(snippets(view)).not.toContain('example.com');
  });
});
