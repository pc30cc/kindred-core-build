/**
 * The plugin pages, the plugins' panels and the Super Admin's plugin cards: a
 * read that failed says so and is asked again on request. It is never drawn as
 * nothing connected, not configured, an unknown plugin or no workers.
 */
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));
vi.mock('@/hooks/useWorkspace', () => ({
  useWorkspacePath: () => (p: string) => `/shop${p}`,
  useActiveWorkspace: () => ({ workspace: { id: 'ws-1', slug: 'shop', name: 'Shop' }, workspaces: [] }),
}));
vi.mock('@/hooks/usePlatformRegion', () => ({ usePlatformRegion: () => ({ allowedLocales: ['en', 'fa', 'tr'] }) }));
vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ edition: 'international' }) }));
vi.mock('@/themes/usePanelTheme', () => ({ usePanelTheme: () => ({ theme: 'default' }) }));

const { TelegramConfigPanel } = await import('@/components/plugins/TelegramConfigPanel');
const { WooCommerceConfigPanel } = await import('@/components/plugins/WooCommerceConfigPanel');
const { WhmcsConfigPanel } = await import('@/components/plugins/WhmcsConfigPanel');
const { OpenCartConfigPanel } = await import('@/components/plugins/OpenCartConfigPanel');
const { GmailConfigPanel } = await import('@/components/plugins/GmailConfigPanel');
const { YahooConfigPanel } = await import('@/components/plugins/YahooConfigPanel');
const { GmailAdminSetupCard } = await import('@/components/plugins/GmailAdminSetupCard');
const { YahooAdminSetupCard } = await import('@/components/plugins/YahooAdminSetupCard');
const { ChannelsRuntimePanel } = await import('@/components/plugins/ChannelsRuntimePanel');
const { ChannelsWorkerStatus } = await import('@/components/plugins/ChannelsWorkerStatus');
const { PluginLogsTable } = await import('@/components/plugins/PluginLogsTable');
const { default: PluginsPage } = await import('@/pages/app/PluginsPage');
const { default: PluginDetailPage } = await import('@/pages/app/PluginDetailPage');

const TELEGRAM = {
  id: 'telegram', category: 'channels', version: '1.0.0', status: 'available', rolloutStatus: 'ga',
  installed: true, planAllowed: true, installable: true, maintenanceMode: false,
};
/** What each address answers; every other one fails. */
let answers: Array<[RegExp, unknown]>;
const posts: Array<{ url: string; body: Record<string, unknown> }> = [];

const response = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  answers = [];
  posts.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method && init.method !== 'GET') {
      posts.push({ url: String(url), body: init.body ? JSON.parse(String(init.body)) : {} });
      return response(200, { ok: true });
    }
    const hit = answers.find(([at]) => at.test(String(url)));
    return hit ? response(200, hit[1]) : response(503, { error: 'unavailable' });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function show(node: ReactNode, at = '/shop/plugins/telegram') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="en" initialTranslations={en}>
        <MemoryRouter initialEntries={[at]}>
          <Routes><Route path="/:slug/plugins/:pluginId?" element={node} /></Routes>
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

const READS: Array<[string, () => ReactNode, number]> = [
  ['the plugins page', () => <PluginsPage />, 1],
  ['a plugin\'s page', () => <PluginDetailPage />, 1],
  ['the bot panel\'s connection', () => <TelegramConfigPanel workspaceId="ws-1" section="connection" />, 1],
  ['the bot panel\'s messages', () => <TelegramConfigPanel workspaceId="ws-1" section="messages" />, 1],
  ['the WooCommerce panel', () => <WooCommerceConfigPanel workspaceId="ws-1" />, 1],
  ['the WHMCS panel', () => <WhmcsConfigPanel workspaceId="ws-1" />, 1],
  ['the OpenCart panel', () => <OpenCartConfigPanel workspaceId="ws-1" />, 1],
  ['the Gmail panel', () => <GmailConfigPanel workspaceId="ws-1" />, 1],
  ['the Yahoo panel', () => <YahooConfigPanel workspaceId="ws-1" />, 1],
  ['the Gmail setup card', () => <GmailAdminSetupCard />, 1],
  ['the Yahoo setup card', () => <YahooAdminSetupCard />, 1],
  ['the activity log', () => <PluginLogsTable pluginId="telegram" scope="admin" />, 1],
  // Its health and its integrations are two reads.
  ['the channels runtime panel', () => <ChannelsRuntimePanel />, 2],
];

describe('a read that failed', () => {
  it.each(READS)('%s says so and asks again', async (_name, node, reads) => {
    show(node());
    const notices = await screen.findAllByRole('alert');
    await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(reads));
    expect(notices[0].textContent).toContain(en.common.loadFailed);
    // Nothing of an empty state is on the page beside it.
    for (const empty of [
      en.plugins.catalogEmpty, en.plugins.error.unknown_plugin, en.plugins.gmail.notConfigured, en.plugins.yahoomail.notConfigured,
      en.plugins.admin.gmailSetup.missing, en.plugins.logs.empty, en.plugins.runtime.noWorkers, en.plugins.runtime.noIntegrations,
      en.plugins.opencart.connect.title,
    ]) expect(screen.queryByText(empty), empty).toBeNull();
    const asked = vi.mocked(fetch).mock.calls.length;
    fireEvent.click(screen.getAllByRole('button', { name: en.common.retry })[0]);
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(asked));
  });

  it('the worker strip says neither online nor offline', async () => {
    show(<ChannelsWorkerStatus />);
    await screen.findByText(en.common.loadFailed);
    expect(screen.queryByText(en.plugins.runtime.offline)).toBeNull();
    expect(screen.queryByText(en.plugins.runtime.online)).toBeNull();
  });

  it('an answer without workers still says there are none', async () => {
    answers = [[/health/, { workersAlive: 0, workers: [], deadLetters: [], queue: {} }], [/integrations/, { items: [] }]];
    show(<ChannelsRuntimePanel />);
    await screen.findByText(en.plugins.runtime.noWorkers);
    await screen.findByText(en.plugins.runtime.noIntegrations);
  });
});

describe('uninstalling a plugin', () => {
  it.each([['the plugins page', () => <PluginsPage />], ['the plugin\'s page', () => <PluginDetailPage />]])('%s asks first', async (_name, node) => {
    answers = [[/catalog|\/plugins(\?|$)/, { items: [TELEGRAM] }], [/status/, { installed: true, hasToken: false, integration: null }]];
    const ask = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    show(node());
    const button = await screen.findByRole('button', { name: en.plugins.action.uninstall });
    fireEvent.click(button);
    expect(ask).toHaveBeenLastCalledWith(en.plugins.confirmUninstall.replace('{{name}}', 'Telegram'));
    expect(posts).toEqual([]);
    fireEvent.click(button);
    await waitFor(() => expect(posts.map((p) => p.url)).toEqual([expect.stringMatching(/uninstall/)]));
  });
});

describe("a plugin's page on a phone", () => {
  it('scrolls its tab strip alone, and puts the button of its header under the text', async () => {
    answers = [[/catalog|\/plugins(\?|$)/, { items: [TELEGRAM] }], [/status/, { installed: true, hasToken: false, integration: null }]];
    show(<PluginDetailPage />);
    const strip = await screen.findByRole('tablist');
    expect(strip).toHaveClass('max-w-full', 'overflow-x-auto', 'justify-start');
    expect(document.querySelector('[data-hero-tools]')).toHaveClass('w-full', 'sm:w-auto');
  });
});

describe('the Meta app secret', () => {
  const token = 'EAAG'.repeat(8);
  it.each([
    ['whatsapp', en.plugins.whatsapp.phoneNumberId, en.plugins.whatsapp.accessToken],
    ['instagram', en.plugins.instagram.accountId, en.plugins.instagram.accessToken],
  ] as const)('%s: goes with the connect request when it is given', async (provider, idLabel, tokenLabel) => {
    answers = [[/status/, { installed: true, hasToken: false, integration: null }]];
    show(<TelegramConfigPanel workspaceId="ws-1" section="connection" provider={provider} />);
    fireEvent.change(await screen.findByLabelText(idLabel), { target: { value: '123456789' } });
    fireEvent.change(screen.getByLabelText(tokenLabel), { target: { value: token } });
    const secret = screen.getByLabelText(en.plugins.whatsapp.appSecret) as HTMLInputElement;
    expect(secret.type).toBe('password');
    fireEvent.click(screen.getByRole('button', { name: en.plugins.action.connect }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].body).not.toHaveProperty('app_secret');
    await waitFor(() => expect((screen.getByLabelText(tokenLabel) as HTMLInputElement).value).toBe(''));

    fireEvent.change(screen.getByLabelText(tokenLabel), { target: { value: token } });
    fireEvent.change(secret, { target: { value: ' 0123abcd ' } });
    fireEvent.click(screen.getByRole('button', { name: en.plugins.action.connect }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1].body.app_secret).toBe('0123abcd');
    // It is a credential like the token: gone from the page once it is stored.
    await waitFor(() => expect(secret.value).toBe(''));
  });

  it('is not asked of a bot without one', async () => {
    answers = [[/status/, { installed: true, hasToken: false, integration: null }]];
    show(<TelegramConfigPanel workspaceId="ws-1" section="connection" />);
    await screen.findByLabelText(en.plugins.telegram.botToken);
    expect(screen.queryByLabelText(en.plugins.whatsapp.appSecret)).toBeNull();
  });
});
