/**
 * What the tests of the Plugins pages share: a small in-memory
 * /api/plugins (install, switch, remove change what the next read answers,
 * by the server's own rule) and the pages in their router and language.
 */
import type { ReactNode } from 'react';
import { render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation, useNavigate, type NavigateFunction } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import type { Locale } from '@/i18n/config';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import type { PluginCatalogItem, PluginLogEntry } from '@/lib/plugins-api';
import type { PluginAccount, PluginState } from '../../../shared/plugins/state';

export const TRANSLATIONS = { en, fa, tr };
export const WS = 'ws-1';

const KIND: Record<string, Pick<PluginCatalogItem, 'category' | 'planKeys'>> = {
  telegram: { category: 'channels', planKeys: { channel: 'telegram', modules: [] } },
  bale: { category: 'channels', planKeys: { channel: 'bale', modules: [] } },
  whatsapp: { category: 'channels', planKeys: { channel: 'whatsapp', modules: [] } },
  instagram: { category: 'channels', planKeys: { channel: 'instagram', modules: [] } },
  x: { category: 'channels', planKeys: { channel: 'x', modules: [] } },
  gmail: { category: 'email', planKeys: { channel: 'gmail', modules: ['email_inbox'] } },
  yahoomail: { category: 'email', planKeys: { channel: 'yahoomail', modules: ['email_inbox'] } },
  woocommerce: { category: 'commerce', planKeys: { channel: null, modules: ['commerce'] } },
  whmcs: { category: 'commerce', planKeys: { channel: null, modules: ['commerce'] } },
  opencart: { category: 'commerce', planKeys: { channel: null, modules: ['commerce'] } },
};

const CONNECTED: readonly PluginState[] = ['active', 'attention', 'paused', 'stopped'];

const BLOCKED: Partial<Record<PluginState, PluginCatalogItem['blockedReason']>> = {
  coming_soon: 'coming_soon',
  unavailable: 'not_configured',
  maintenance: 'maintenance_mode',
  locked: 'plan_locked',
  stopped: 'plan_locked',
};

export function account(over: Partial<PluginAccount> = {}): PluginAccount {
  return { connectionId: 'c1', label: 'example', name: null, connectedAt: '2026-12-01T10:00:00Z', lastActivityAt: null, paused: false, problem: null, ...over };
}

/** A catalog item in this state, as GET /api/plugins/catalog sends it. */
export function plugin(id: string, state: PluginState, over: Partial<PluginCatalogItem> = {}): PluginCatalogItem {
  const connected = CONNECTED.includes(state);
  return {
    id, slug: id, version: '1.2.3', status: state === 'coming_soon' ? 'coming_soon' : 'available', capabilities: [],
    workspaceInstallable: true, hasSettings: true, supportsInbox: true, supportsAI: true, supportsMedia: true,
    planModuleKey: null, planChannelKey: null, enabled: true, marketplaceVisible: true, installable: true,
    maintenanceMode: state === 'maintenance', featured: false, sortOrder: 100, rolloutStatus: 'public',
    planAllowed: state !== 'locked' && state !== 'stopped', installed: connected || state === 'setup',
    installationStatus: null, installationId: null, stopped: state === 'stopped', state, blockedReason: BLOCKED[state] ?? null,
    accounts: connected ? [account({ label: `@${id}`, paused: state === 'paused', problem: state === 'attention' ? 'webhook_not_confirmed' : null })] : [],
    ...KIND[id], ...over,
  };
}

/** The same plugin from the API before this panel's: what it is in the workspace is not said. */
export const fromOldCore = (item: PluginCatalogItem): PluginCatalogItem =>
  ({ ...item, state: undefined, blockedReason: undefined, accounts: undefined, planKeys: undefined });

export interface FakeApi {
  plugins: PluginCatalogItem[];
  logs: PluginLogEntry[];
  /** Every request that changes something: `POST install telegram`. */
  writes: string[];
  /** Answers the next request whose path ends so with this error. */
  refuse: Record<string, { status: number; body: unknown }>;
}

export const api: FakeApi = { plugins: [], logs: [], writes: [], refuse: {} };

export const PLANS = [
  { id: 'p1', name: 'Startup', slug: 'startup', localized: { fa: { name: 'استارتاپ', description: '' } }, entitlements: { telegram: true, gmail: true, commerce: true } },
  { id: 'p2', name: 'Pro', slug: 'pro', localized: { fa: { name: 'حرفه‌ای', description: '' } }, entitlements: { telegram: true, whatsapp: true, gmail: true, email_inbox: true } },
  { id: 'p3', name: 'Business', slug: 'business', localized: { fa: { name: 'تجاری', description: '' } }, entitlements: { telegram: true, whatsapp: true, gmail: true, email_inbox: true } },
];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** What a plugin is after each of the panel's writes. */
const AFTER: Record<string, PluginState> = { install: 'setup', uninstall: 'available', enable: 'active', disable: 'paused' };

/** The server's side of the few calls the shared pages make. */
export async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input), 'http://localhost');
  const path = url.pathname;
  const refusal = Object.keys(api.refuse).find((end) => path.endsWith(end));
  if (refusal) return json(api.refuse[refusal].body, api.refuse[refusal].status);
  if (path === '/api/plans') return json({ plans: PLANS });
  if (path.endsWith('/effective')) return json({ modules: {}, channels: {}, limits: {}, features: {} });
  if (path === '/api/plugins/catalog') return json({ items: api.plugins });
  if (path === '/api/plugins/logs') return json({ items: api.logs });

  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
  const id = String(body.plugin_id ?? '');
  const action = path.split('/').pop() ?? '';
  api.writes.push(`${action} ${id}`);
  const next = AFTER[action];
  if (next) api.plugins = api.plugins.map((item) => (item.id === id ? plugin(id, next) : item));
  return json({ ok: true });
}

/** Goes elsewhere the way the menu and the browser's own buttons do. */
export const browser: { go: NavigateFunction } = { go: () => {} };

/** The pages at their own addresses, opened at `path`, in the element the layout scrolls them in. */
export function renderPages(path: string, pages: { list?: ReactNode; detail?: ReactNode }, locale: Locale = 'en') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Address() {
    browser.go = useNavigate();
    const { pathname, search } = useLocation();
    return <output data-testid="address">{pathname + search}</output>;
  }
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale={locale} initialTranslations={TRANSLATIONS[locale]}>
        <MemoryRouter initialEntries={[path]}>
          <Address />
          <main>
            <Routes>
              <Route path="/:slug/plugins" element={pages.list ?? <p>the list</p>} />
              <Route path="/:slug/plugins/:pluginId" element={pages.detail ?? <p>the plugin's page</p>} />
              <Route path="/:slug/billing" element={<p>the plans</p>} />
            </Routes>
          </main>
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}
