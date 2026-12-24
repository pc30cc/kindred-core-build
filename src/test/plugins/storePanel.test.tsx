/**
 * The connection of a shop (WooCommerce, WHMCS, OpenCart) as the panel shows
 * it: what is said before one is connected, for each trouble a connected one
 * can be in, and what the plan or the owner has switched off. In real words,
 * in the three languages: no raw key and no raw code may reach the page.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { OpenCartConfigPanel } from '@/components/plugins/OpenCartConfigPanel';
import { WhmcsConfigPanel } from '@/components/plugins/WhmcsConfigPanel';
import { WooCommerceConfigPanel } from '@/components/plugins/WooCommerceConfigPanel';
import type { StoreConnection, StoreConnections, StoreProvider } from '@/features/plugins/stores/api';
import type { StorePanelProps } from '@/features/plugins/stores/StorePanel';
import { I18nProvider } from '@/i18n';
import type { Locale } from '@/i18n/config';
import { TRANSLATIONS, WS } from './pluginsPages';

const words = TRANSLATIONS.en.plugins;
const PANELS = { woocommerce: WooCommerceConfigPanel, whmcs: WhmcsConfigPanel, opencart: OpenCartConfigPanel };

function store(provider: StoreProvider, over: Partial<StoreConnection> = {}): StoreConnection {
  return {
    id: `${provider}-1`, provider_type: provider, store_id: `https://${provider}.example.com`, store_name: null, plugin_edition: 'current',
    connector_version: '1.2.0', platform_version: provider === 'opencart' ? '4.1.0.4' : '8.13.1', permissions: { products: true, prices: true, stock: true },
    health: 'connected', catalog_ready: true, last_success_at: '2026-12-20T10:00:00Z', last_error_code: null, paused: false, problem: null,
    latest_version: '1.2.0', outdated: false, product_count: null, sync: null, ...over,
  };
}

const synced = { status: 'completed', error: null, at: '2026-12-20T09:00:00Z' } as const;

let answer: StoreConnections;
let writes: Array<{ path: string; method: string; body: unknown }>;
let refuse: Record<string, { status: number; body: unknown }>;
/** Keeps the answers to writes back until it is resolved. */
let held: Promise<void> | null;

beforeEach(() => {
  answer = { entitled: true, features: { orders: true, customer_history: true }, connections: [] };
  writes = [];
  refuse = {};
  held = null;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    if (method === 'GET') return new Response(JSON.stringify(answer), { status: 200 });
    writes.push({ path, method, body: init?.body ? JSON.parse(String(init.body)) : null });
    await held;
    const end = Object.keys(refuse).find((tail) => path.endsWith(tail));
    return new Response(JSON.stringify(end ? refuse[end].body : { ok: true }), { status: end ? refuse[end].status : 200 });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function open(provider: StoreProvider, props: Partial<StorePanelProps> = {}, locale: Locale = 'en') {
  const Panel = PANELS[provider];
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale={locale} initialTranslations={TRANSLATIONS[locale]}>
        <Panel workspaceId={WS} {...props} />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

const hrefs = () => screen.getAllByRole('link').map((link) => link.getAttribute('href'));

describe('before a store is connected', () => {
  it('WooCommerce offers the plugin and the address it asks for, and waits for the site', async () => {
    open('woocommerce');
    expect(await screen.findByText(words.stores.waiting.title)).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: words.woocommerce.download })).toHaveAttribute('href', '/downloads/webyar-woocommerce.zip');
    expect(screen.getByLabelText(words.woocommerce.address)).toHaveValue(window.location.origin);
  });

  it('OpenCart has a package for each version, and looks for the store when asked', async () => {
    open('opencart');
    expect(await screen.findByText(words.stores.look.title)).toBeInTheDocument();
    await waitFor(() => expect(hrefs()).toEqual(['/downloads/opencart/4.1/webyar.ocmod.zip', '/downloads/opencart/3.0/webyar-oc3.ocmod.zip']));
    answer.connections = [store('opencart')];
    fireEvent.click(screen.getByRole('button', { name: words.stores.look.action }));
    expect(await screen.findByText('https://opencart.example.com')).toBeInTheDocument();
  });

  it('a plan without stores says so, and offers nothing to connect', async () => {
    answer.entitled = false;
    open('whmcs', { canSetUp: false });
    expect(await screen.findByText(TRANSLATIONS.en.plugins.errors.plan_locked.title.replace('{{provider}}', 'WHMCS'))).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
  });
});

describe('a connected store', () => {
  it('names what is wrong with its remedy, never the code', async () => {
    answer.connections = [store('whmcs', { health: 'offline', problem: 'store_offline', last_error_code: 'commerce_timeout' })];
    const { container } = open('whmcs');
    // The last error says more than "unreachable".
    expect(await screen.findByText(words.errors.store_timeout.title)).toBeInTheDocument();
    expect(screen.getByText(words.stores.health.offline)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/commerce_|store_/);
  });

  it('offers the new version of our plugin once, with the versions compared', async () => {
    answer.connections = [store('woocommerce', { sync: synced, outdated: true, connector_version: '1.2.4', latest_version: '1.2.6' })];
    const { container } = open('woocommerce');
    expect(await screen.findByText(words.stores.update.title)).toBeInTheDocument();
    expect(container.textContent).toContain('Your site has 1.2.4; the latest is 1.2.6.');
    expect(hrefs().filter((href) => href?.endsWith('.zip'))).toEqual(['/downloads/webyar-woocommerce.zip']);
  });

  it('an OpenCart 3 store is updated with the package for OpenCart 3', async () => {
    answer.connections = [store('opencart', { outdated: true, platform_version: '3.0.5.0' })];
    open('opencart');
    expect(await screen.findByRole('link', { name: words.stores.download.latest })).toHaveAttribute('href', '/downloads/opencart/3.0/webyar-oc3.ocmod.zip');
  });

  it('shows how many products are known, and starts a sync that cannot be pressed twice', async () => {
    answer.connections = [store('woocommerce', { product_count: 1234, sync: synced })];
    open('woocommerce');
    expect(await screen.findByText('1,234')).toBeInTheDocument();
    answer.connections = [store('woocommerce', { product_count: 1234, sync: { ...synced, status: 'running' } })];
    fireEvent.click(screen.getByRole('button', { name: words.stores.actions.sync }));
    await waitFor(() => expect(screen.getByRole('button', { name: words.stores.actions.syncing })).toBeDisabled());
    expect(await screen.findByText(words.stores.copy.running)).toBeInTheDocument();
    expect(writes.map(({ path }) => path)).toEqual([`/api/workspaces/${WS}/commerce/connections/woocommerce-1/sync`]);
  });

  it('keeps what a check found on the page, a store that did not answer included', async () => {
    answer.connections = [store('whmcs')];
    refuse['/test'] = { status: 424, body: { error: 'commerce_live_unavailable', health: 'offline' } };
    open('whmcs');
    fireEvent.click(await screen.findByRole('button', { name: words.stores.actions.check }));
    expect(await screen.findByText(new RegExp(words.errors.store_offline.title))).toHaveAttribute('role', 'status');
  });

  it('switched off, it is only read and let go', async () => {
    answer.connections = [store('woocommerce', { paused: true, health: 'offline', problem: 'store_offline', sync: synced })];
    open('woocommerce');
    expect(await screen.findByText(words.state.paused)).toBeInTheDocument();
    expect(screen.queryByText(words.errors.store_offline.title)).toBeNull();
    expect(screen.queryByRole('button', { name: words.stores.actions.check })).toBeNull();
    expect(screen.getByRole('button', { name: words.stores.disconnect.action })).toBeEnabled();
  });

  it('without the plan, its switches are locked and disconnecting still works', async () => {
    const onChanged = vi.fn(async () => {});
    answer = { entitled: false, features: { orders: false, customer_history: false }, connections: [store('whmcs')] };
    open('whmcs', { canSetUp: false, onChanged });
    await screen.findByText('https://whmcs.example.com');
    for (const one of screen.getAllByRole('switch')) expect(one).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: words.stores.disconnect.action }));
    const dialog = await screen.findByRole('alertdialog');
    // What is left to do on the shop's side is part of the question.
    expect(dialog.textContent).toContain('Addons → Web Yar');
    fireEvent.click(within(dialog).getByRole('button', { name: words.stores.disconnect.action }));
    await waitFor(() => expect(writes).toEqual([{ path: `/api/workspaces/${WS}/commerce/connections/whmcs-1/disconnect`, method: 'POST', body: null }]));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it('what the plan does not have is shown as such, not hidden', async () => {
    answer = { entitled: true, features: { orders: false, customer_history: false }, connections: [store('opencart')] };
    open('opencart');
    expect(await screen.findByRole('switch', { name: words.opencart.permissions.orders })).toBeDisabled();
    expect(screen.getByRole('switch', { name: words.opencart.permissions.products })).toBeEnabled();
    expect(screen.getAllByText(words.state.locked)).toHaveLength(2);
  });

  it('a switch goes back when it could not be saved', async () => {
    answer.connections = [store('woocommerce', { sync: synced })];
    refuse['/permissions'] = { status: 500, body: { error: 'update_failed' } };
    open('woocommerce');
    const stock = await screen.findByRole('switch', { name: words.woocommerce.permissions.stock });
    let answerNow = () => {};
    held = new Promise((resolve) => { answerNow = resolve; });
    fireEvent.click(stock);
    await waitFor(() => expect(stock).not.toBeChecked());
    answerNow();
    await waitFor(() => expect(stock).toBeChecked());
  });

  it('several OpenCart stores: each has its own switch', async () => {
    answer.connections = [store('opencart'), store('opencart', { id: 'opencart-2', store_id: 'https://outlet.example.com/', paused: true })];
    const { container } = open('opencart');
    await screen.findByText('https://outlet.example.com/');
    expect(container.querySelectorAll('[data-store]')).toHaveLength(2);
    expect(screen.getAllByText(words.stores.useStore)).toHaveLength(2);
  });
});

describe.each(['en', 'fa', 'tr'] as const)('every word is there in %s', (locale) => {
  it.each(['woocommerce', 'whmcs', 'opencart'] as const)('%s', async (provider) => {
    const troubled = store(provider, {
      health: 'degraded', problem: 'store_offline', outdated: true, latest_version: '9.9.9', wordpress_version: '6.6', woocommerce_version: '9.1',
      catalog_ready: false, sync: { status: 'failed', error: 'commerce_timeout', at: '2026-12-20T09:00:00Z' },
    });
    const { container } = open(provider, {}, locale);
    await waitFor(() => expect(container.querySelector('[data-plugin-notice]')).not.toBeNull());
    expect(container.textContent).not.toMatch(/plugins\.[a-z]|\{\{/i);
    cleanup();

    answer.connections = [troubled, { ...troubled, id: 'second', health: 'connected', problem: null, outdated: false }];
    const connected = open(provider, {}, locale).container;
    await waitFor(() => expect(connected.querySelectorAll('[data-store]')).toHaveLength(2));
    fireEvent.click(within(connected).getAllByRole('button', { name: TRANSLATIONS[locale].plugins.stores.disconnect.action })[0]);
    await screen.findByRole('alertdialog');
    expect(document.body.textContent).not.toMatch(/plugins\.[a-z]|\{\{|commerce_|store_/i);
  });
});
