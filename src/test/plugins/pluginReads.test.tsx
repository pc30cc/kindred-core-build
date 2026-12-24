/**
 * The plugin pages, the plugins' panels and the Super Admin's plugin cards: a
 * read that failed says so and is asked again on request. It is never drawn as
 * nothing connected, not configured, an unknown plugin or no workers.
 */
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import { MessagingPanel } from '@/features/plugins/messaging/MessagingPanel';
import type { PluginPanelSection } from '@/features/plugins/panel';
import type { BotProviderId } from '../../../shared/channels/botProviders';
import { statusOf } from './messengerStatus';
import { labelled } from './messengerPages';
import { plugin } from './pluginsPages';

vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));
vi.mock('@/hooks/useWorkspace', () => ({
  useWorkspacePath: () => (p: string) => `/shop${p}`,
  useActiveWorkspace: () => ({ workspace: { id: 'ws-1', slug: 'shop', name: 'Shop' }, workspaces: [] }),
}));
vi.mock('@/hooks/usePlatformRegion', () => ({ usePlatformRegion: () => ({ allowedLocales: ['en', 'fa', 'tr'] }) }));
vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ edition: 'international' }) }));
vi.mock('@/themes/usePanelTheme', () => ({ usePanelTheme: () => ({ theme: 'default' }) }));

const { WooCommerceConfigPanel } = await import('@/components/plugins/WooCommerceConfigPanel');
const { WhmcsConfigPanel } = await import('@/components/plugins/WhmcsConfigPanel');
const { OpenCartConfigPanel } = await import('@/components/plugins/OpenCartConfigPanel');
const { GmailAdminSetupCard } = await import('@/components/plugins/GmailAdminSetupCard');
const { YahooAdminSetupCard } = await import('@/components/plugins/YahooAdminSetupCard');
const { ChannelsRuntimePanel } = await import('@/components/plugins/ChannelsRuntimePanel');
const { ChannelsWorkerStatus } = await import('@/components/plugins/ChannelsWorkerStatus');
const { PluginLogsTable } = await import('@/components/plugins/PluginLogsTable');
const { default: PluginsPage } = await import('@/pages/app/PluginsPage');
const { default: PluginDetailPage } = await import('@/pages/app/PluginDetailPage');

const Messenger = ({ id = 'telegram', section = 'setup' }: { id?: BotProviderId; section?: PluginPanelSection }) => (
  <MessagingPanel workspaceId="ws-1" plugin={plugin(id, 'setup')} section={section} canSetUp finishing={false} onChanged={async () => {}} />
);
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

const READS: Array<[name: string, node: () => ReactNode, reads: number, at?: string]> = [
  ['the plugins page', () => <PluginsPage />, 1],
  ['a plugin\'s page', () => <PluginDetailPage />, 1],
  ['the bot panel\'s connection', () => <Messenger />, 1],
  ['the bot panel\'s messages', () => <Messenger section="messages" />, 1],
  ['the WooCommerce panel', () => <WooCommerceConfigPanel workspaceId="ws-1" />, 1],
  ['the WHMCS panel', () => <WhmcsConfigPanel workspaceId="ws-1" />, 1],
  ['the OpenCart panel', () => <OpenCartConfigPanel workspaceId="ws-1" />, 1],
  // A mailbox's panel is drawn from the plugin's own page, which reads it.
  ['the Gmail page', () => <PluginDetailPage />, 1, '/shop/plugins/gmail'],
  ['the Yahoo page', () => <PluginDetailPage />, 1, '/shop/plugins/yahoomail'],
  ['the Gmail setup card', () => <GmailAdminSetupCard />, 1],
  ['the Yahoo setup card', () => <YahooAdminSetupCard />, 1],
  ['the activity log', () => <PluginLogsTable pluginId="telegram" scope="admin" />, 1],
  // Its health and its integrations are two reads.
  ['the channels runtime panel', () => <ChannelsRuntimePanel />, 2],
];

const RETRY = new RegExp(`^(${en.common.retry}|${en.plugins.list.retry})$`);

describe('a read that failed', () => {
  it.each(READS)('%s says so and asks again', async (_name, node, reads, at) => {
    show(node(), at);
    // Each page has its own words for it; the way to ask again is on every one.
    const again = await screen.findAllByRole('button', { name: RETRY });
    await waitFor(() => expect(screen.getAllByRole('button', { name: RETRY })).toHaveLength(reads));
    // Nothing of an empty state is on the page beside it.
    for (const empty of [
      en.plugins.errors.unknown_plugin.title, en.plugins.errors.not_connected.title, en.plugins.errors.not_configured.title,
      en.plugins.admin.gmailSetup.missing, en.plugins.logs.empty, en.plugins.runtime.noWorkers, en.plugins.runtime.noIntegrations,
      en.plugins.opencart.connect.title,
    ]) expect(screen.queryByText(empty), empty).toBeNull();
    const asked = vi.mocked(fetch).mock.calls.length;
    fireEvent.click(again[0]);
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

describe('removing a plugin', () => {
  it('is offered on its own page only, and asks first', async () => {
    answers = [[/catalog/, { items: [plugin('telegram', 'active')] }], [/status/, statusOf('telegram', true)]];
    show(<PluginsPage />);
    await screen.findByText('Telegram');
    expect(screen.queryByRole('button', { name: en.plugins.remove.action })).toBeNull();
    cleanup();

    show(<PluginDetailPage />);
    const button = await screen.findByRole('button', { name: en.plugins.remove.action });
    fireEvent.click(button);
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: en.plugins.remove.cancel }));
    expect(posts).toEqual([]);
    fireEvent.click(button);
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: en.plugins.remove.confirm }));
    await waitFor(() => expect(posts.map((p) => p.url)).toEqual([expect.stringMatching(/uninstall/)]));
  });
});

describe("a plugin's page on a phone", () => {
  it('scrolls its tab strip alone, and has the tools of its header in their own place', async () => {
    answers = [[/catalog/, { items: [plugin('telegram', 'active')] }], [/status/, statusOf('telegram', true)]];
    show(<PluginDetailPage />);
    expect(await screen.findByRole('tablist')).toHaveClass('w-full', 'overflow-x-auto', 'justify-start');
    expect(document.querySelector('[data-hero-tools]')).not.toBeNull();
  });
});

describe('the Meta app secret', () => {
  const token = 'EAAG'.repeat(8);
  it.each([
    ['whatsapp', { phone_number_id: '123456789012345', business_account_id: '123456789012346', access_token: token }],
    ['instagram', { ig_account_id: '17841405822304914', access_token: token }],
  ] as const)('%s: goes with the connect request when it is given', async (provider, given) => {
    answers = [[/status/, statusOf(provider, false)]];
    show(<Messenger id={provider} />);
    const texts = en.plugins[provider].field as Record<string, { label: string }>;
    const field = (key: string) => screen.findByLabelText<HTMLInputElement>(labelled(texts[key].label));
    const secret = await field('app_secret');
    expect(secret.type).toBe('password');
    for (const [key, value] of Object.entries(given)) fireEvent.change(await field(key), { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: en.plugins.messenger.connect.submit }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].body).not.toHaveProperty('app_secret');

    await waitFor(() => expect(secret).toBeEnabled());
    fireEvent.change(secret, { target: { value: ' 0123abcd0123abcd ' } });
    fireEvent.click(screen.getByRole('button', { name: en.plugins.messenger.connect.submit }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1].body.app_secret).toBe('0123abcd0123abcd');
  });

  it('is not asked of a bot without one', async () => {
    answers = [[/status/, statusOf('telegram', false)]];
    show(<Messenger />);
    await screen.findByLabelText(labelled(en.plugins.telegram.field.bot_token.label));
    expect(screen.queryByLabelText(labelled(en.plugins.whatsapp.field.app_secret.label))).toBeNull();
  });
});
