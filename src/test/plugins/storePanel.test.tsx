/**
 * The connection of a shop (WooCommerce, WHMCS, OpenCart) as the panel shows
 * it: what is said before one is connected, for each trouble a connected one
 * can be in, and what the plan or the owner has switched off. In real words,
 * in the three languages: no raw key and no raw code may reach the page.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { OpenCartConfigPanel } from '@/components/plugins/OpenCartConfigPanel';
import { WhmcsConfigPanel } from '@/components/plugins/WhmcsConfigPanel';
import { WooCommerceConfigPanel } from '@/components/plugins/WooCommerceConfigPanel';
import type { StoreConnection, StoreConnections, StoreProvider } from '@/features/plugins/stores/api';
import type { StorePanelProps } from '@/features/plugins/stores/StorePanel';
import { isUnderWay } from '@/features/plugins/stores/storeState';
import { I18nProvider } from '@/i18n';
import type { Locale } from '@/i18n/config';
import { plugin, TRANSLATIONS, WS } from './pluginsPages';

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
const outlet = (over: Partial<StoreConnection> = {}) => store('opencart', { id: 'opencart-2', store_id: 'https://outlet.example.com/', ...over });
/** What a plugin's page passes on while the platform lets nobody connect it. */
const maintenance = (provider: StoreProvider): Partial<StorePanelProps> =>
  ({ plugin: plugin(provider, 'active', { blockedReason: 'maintenance_mode', maintenanceMode: true }), canSetUp: false });

let answer: StoreConnections;
let writes: Array<{ path: string; method: string; body: unknown }>;
let refuse: Record<string, { status: number; body: unknown }>;
/** Keeps the answers to writes back until it is resolved. */
let held: Promise<void> | null;
let offline: boolean;

beforeEach(() => {
  answer = { entitled: true, features: { orders: true, customer_history: true }, connections: [] };
  writes = [];
  refuse = {};
  held = null;
  offline = false;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    if (method === 'GET') return new Response(JSON.stringify(answer), { status: 200 });
    writes.push({ path, method, body: init?.body ? JSON.parse(String(init.body)) : null });
    await held;
    if (offline) throw new TypeError('Failed to fetch');
    const end = Object.keys(refuse).find((tail) => path.endsWith(tail));
    return new Response(JSON.stringify(end ? refuse[end].body : { ok: true }), { status: end ? refuse[end].status : 200 });
  }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  onlineManager.setOnline(true);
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
const button = (name: string) => screen.findByRole('button', { name });
const cards = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('[data-store]')];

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
  it.each(['woocommerce', 'opencart'] as const)('%s stays in its owner’s hands while the platform lets no new one connect', async (provider) => {
    answer.connections = [store(provider, { sync: synced })];
    open(provider, maintenance(provider));
    expect(await button(words.stores.actions.check)).toBeEnabled();
    if (provider === 'woocommerce') expect(screen.getByRole('button', { name: words.stores.actions.sync })).toBeEnabled();
    const stock = screen.getByRole('switch', { name: words[provider].permissions.stock });
    fireEvent.click(stock);
    await waitFor(() => expect(writes).toEqual([
      { path: `/api/workspaces/${WS}/commerce/connections/${provider}-1/permissions`, method: 'PATCH', body: expect.objectContaining({ stock: false }) },
    ]));
    expect(screen.queryByText(words.opencart.connect.title)).toBeNull();
  });

  it('is switched off then too, but not on again', async () => {
    answer.connections = [store('opencart'), outlet({ paused: true })];
    const { container } = open('opencart', maintenance('opencart'));
    await screen.findByText('https://outlet.example.com/');
    const [running, off] = cards(container).map((card) => within(card).getAllByRole('switch')[0]);
    expect(running).toBeEnabled();
    expect(running).not.toHaveAttribute('aria-disabled');
    // It stays within reach, to say why (PluginSwitch.tsx).
    expect(off).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(off);
    expect(off).toHaveAttribute('aria-checked', 'false');
    expect(writes).toEqual([]);
  });

  it('names what is wrong with its remedy, never the code', async () => {
    answer.connections = [store('whmcs', { health: 'offline', problem: 'store_offline', last_error_code: 'commerce_timeout' })];
    const { container } = open('whmcs');
    // The last error says more than "unreachable".
    expect(await screen.findByText(words.errors.store_timeout.title)).toBeInTheDocument();
    expect(screen.getByText(words.stores.health.offline)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/commerce_|store_/);
  });

  it('a site that answers without our plugin is not called unreachable', async () => {
    answer.connections = [store('woocommerce', { health: 'offline', problem: 'store_plugin_inactive', last_error_code: 'store_plugin_inactive', sync: synced })];
    open('woocommerce');
    expect(await screen.findByText(words.errors.store_plugin_inactive.title)).toBeInTheDocument();
    expect(screen.getByText(words.stores.health.plugin_inactive)).toBeInTheDocument();
    expect(screen.queryByText(words.stores.health.offline)).toBeNull();
  });

  it.each(['store_schema_unsupported', null])('a WHMCS with sections that cannot be read needs its owner, also when the server is older and sends %s', async (problem) => {
    answer.connections = [store('whmcs', { health: 'degraded', problem, last_error_code: 'schema_unsupported' })];
    open('whmcs');
    expect(await screen.findByText(words.stores.health.degraded)).toBeInTheDocument();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Some sections of your WHMCS cannot be read');
    // Deactivating it ends the connection, and mends nothing.
    expect(alert).toHaveTextContent('Do not deactivate');
  });

  it('one answer that did not come is nothing to put right', async () => {
    answer.connections = [store('whmcs', { health: 'degraded', last_error_code: 'commerce_timeout' })];
    open('whmcs');
    expect(await screen.findByText('No answer last time')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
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

  it('until its products were copied once, the assistant knows none of them', async () => {
    answer.connections = [store('woocommerce', { catalog_ready: false, product_count: 312, sync: { ...synced, status: 'running' } })];
    open('woocommerce');
    expect(await screen.findByText(/the assistant cannot answer questions about your products or orders/)).toBeInTheDocument();
    expect(screen.queryByText('312')).toBeNull();
  });

  it.each([
    [true, 'The assistant keeps answering from the products it read last.'],
    [false, 'Until this works, the assistant cannot answer questions about your products or orders.'],
  ])('a copy that failed, when one was finished before (%s)', async (catalog_ready, said) => {
    answer.connections = [store('woocommerce', { catalog_ready, sync: { ...synced, status: 'failed', error: 'commerce_timeout' } })];
    open('woocommerce');
    expect(await screen.findByRole('alert')).toHaveTextContent(said);
    expect(screen.getByRole('button', { name: words.stores.actions.sync })).toBeEnabled();
  });

  it('a copy that waits for its next try says why, can be asked for now, and is looked for', async () => {
    const waiting = store('woocommerce', { sync: { ...synced, status: 'queued', error: 'commerce_timeout' } });
    answer.connections = [waiting];
    open('woocommerce');
    expect(await screen.findByRole('alert')).toHaveTextContent(words.errors.store_timeout.body);
    fireEvent.click(screen.getByRole('button', { name: words.stores.actions.sync }));
    await waitFor(() => expect(writes.map(({ path }) => path)).toEqual([`/api/workspaces/${WS}/commerce/connections/woocommerce-1/sync`]));
    expect(isUnderWay(waiting)).toBe(true);
  });

  it('keeps what a check found on the page, a store that did not answer included', async () => {
    answer.connections = [store('whmcs')];
    refuse['/test'] = { status: 424, body: { error: 'commerce_live_unavailable', health: 'offline' } };
    open('whmcs');
    fireEvent.click(await screen.findByRole('button', { name: words.stores.actions.check }));
    expect(await screen.findByText(new RegExp(words.errors.store_offline.title))).toHaveAttribute('role', 'status');
  });

  it.each([['whmcs', 10], ['opencart', 60]] as const)('%s: a check is offered again after the %d seconds it takes, and one that is refused leaves what the last one found', async (provider, seconds) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    answer.connections = [store(provider)];
    open(provider);
    const check = await button(words.stores.actions.check);
    fireEvent.click(check);
    const found = await screen.findByText(/your site answered/);
    const said = found.textContent;
    act(() => void vi.advanceTimersByTime((seconds - 2) * 1000));
    expect(check).toBeDisabled();
    act(() => void vi.advanceTimersByTime(3000));
    expect(check).toBeEnabled();
    refuse['/test'] = { status: 429, body: { error: 'check_rate_limited' } };
    fireEvent.click(check);
    await waitFor(() => expect(writes).toHaveLength(2));
    await waitFor(() => expect(found).toHaveTextContent(said));
  });

  it('a check that did not get as far as our server can be tried again at once', async () => {
    answer.connections = [store('opencart')];
    open('opencart');
    offline = true;
    const check = await button(words.stores.actions.check);
    fireEvent.click(check);
    await waitFor(() => expect(check).toHaveTextContent(words.stores.actions.checking));
    await waitFor(() => expect(check).toBeEnabled());
  });

  it('switched off, it is only read and let go', async () => {
    answer.connections = [store('woocommerce', { paused: true, health: 'offline', problem: 'store_offline', sync: synced })];
    open('woocommerce');
    expect(await screen.findByText(words.state.paused)).toBeInTheDocument();
    expect(screen.queryByText(words.errors.store_offline.title)).toBeNull();
    expect(screen.queryByRole('button', { name: words.stores.actions.check })).toBeNull();
    expect(screen.getByRole('button', { name: words.stores.disconnect.action })).toBeEnabled();
  });

  it('stopped by the plan, it says so, and no copy is on its way', async () => {
    answer = {
      entitled: false, features: { orders: false, customer_history: false },
      connections: [store('woocommerce', { catalog_ready: false, sync: { ...synced, status: 'running' } })],
    };
    open('woocommerce', { plugin: plugin('woocommerce', 'stopped'), canSetUp: false });
    expect(await screen.findByText(words.state.stopped)).toBeInTheDocument();
    expect(screen.queryByText(words.stores.health.connected)).toBeNull();
    expect(screen.queryByText(words.stores.copy.firstTitle)).toBeNull();
    expect(screen.queryByText(words.stores.copy.running)).toBeNull();
    expect(screen.queryByRole('button', { name: words.stores.actions.check })).toBeNull();
    expect(screen.getByRole('button', { name: words.stores.disconnect.action })).toBeEnabled();
  });

  it.each([
    ['on', {}, {}, true],
    ['switched off', { paused: true }, {}, false],
    ['stopped by the plan', {}, { plugin: plugin('woocommerce', 'stopped'), canSetUp: false }, false],
  ] as const)('%s: whether switching it off is offered in place of disconnecting', async (_state, over, props, offered) => {
    answer.connections = [store('woocommerce', { sync: synced, ...over })];
    open('woocommerce', props);
    fireEvent.click(await button(words.stores.disconnect.action));
    expect((await screen.findByRole('alertdialog')).textContent.includes(words.stores.disconnect.switchOffInstead)).toBe(offered);
  });

  it('after one of several is disconnected, the keyboard goes on at the one in its place', async () => {
    answer.connections = [store('opencart'), outlet()];
    open('opencart');
    const [first] = await screen.findAllByRole('button', { name: words.stores.disconnect.action });
    first.focus();
    fireEvent.click(first);
    const dialog = await screen.findByRole('alertdialog');
    answer.connections = [outlet()];
    fireEvent.click(within(dialog).getByRole('button', { name: words.stores.disconnect.action }));
    await waitFor(() => expect(screen.getByRole('group', { name: 'outlet.example.com' })).toHaveFocus());
  });

  it('a disconnect that did not work leaves the keyboard where it was', async () => {
    answer.connections = [store('whmcs')];
    refuse['/disconnect'] = { status: 500, body: { error: 'disconnect_failed' } };
    open('whmcs');
    const disconnect = await button(words.stores.disconnect.action);
    disconnect.focus();
    fireEvent.click(disconnect);
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: words.stores.disconnect.action }));
    await waitFor(() => expect(disconnect).toHaveFocus());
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

  // Orders are one switch over two ways to find one, each with a stored key and a feature of the plan of its own.
  it.each([
    [{ order_status: false }, {}, 'but not an order asked for by its number', 'Switch this off and on again to allow both.'],
    [{ customer_history: false }, {}, 'but not a customer’s latest order', 'Switch this off and on again to allow both.'],
    [{}, { orders: false }, 'but not an order asked for by its number', 'Your plan does not include that.'],
    [{}, { customer_history: false }, 'but not a customer’s latest order', 'Your plan does not include that.'],
  ])('orders that work only in part say which part, and what to do: %o %o', async (permissions, features, missing, remedy) => {
    const everything = { products: true, prices: true, stock: true, orders: true, order_status: true, customer_history: true, tracking: true };
    answer = {
      entitled: true, features: { orders: true, customer_history: true, ...features },
      connections: [store('woocommerce', { sync: synced, permissions: { ...everything, ...permissions } })],
    };
    open('woocommerce');
    const orders = await screen.findByRole('switch', { name: words.woocommerce.permissions.orders });
    expect(orders).toBeChecked();
    expect(orders).toHaveAccessibleDescription(expect.stringContaining(missing));
    expect(orders).toHaveAccessibleDescription(expect.stringContaining(remedy));
    fireEvent.click(orders);
    await waitFor(() => expect(writes[0]?.body).toMatchObject({ orders: false, order_status: false, customer_history: false }));
  });

  it.each([
    [{ order_status: false }, { customer_history: false }],
    [{ customer_history: false }, { orders: false }],
    [{ orders: false }, {}],
  ])('orders of which nothing works are not shown as on, nor is their tracking: %o %o', async (permissions, features) => {
    answer = {
      entitled: true, features: { orders: true, customer_history: true, ...features },
      connections: [store('woocommerce', {
        sync: synced, permissions: { products: true, prices: true, stock: true, orders: true, order_status: true, customer_history: true, tracking: true, ...permissions },
      })],
    };
    open('woocommerce');
    expect(await screen.findByRole('switch', { name: words.woocommerce.permissions.orders })).not.toBeChecked();
    expect(screen.getByRole('switch', { name: words.woocommerce.permissions.tracking })).not.toBeChecked();
  });

  it('orders that work say nothing of the kind, and switching them on allows both ways', async () => {
    answer.connections = [store('woocommerce', { sync: synced })];
    const { container } = open('woocommerce');
    const orders = await screen.findByRole('switch', { name: words.woocommerce.permissions.orders });
    fireEvent.click(orders);
    await waitFor(() => expect(writes[0]?.body).toMatchObject({ orders: true, order_status: true, customer_history: true }));
    expect(container.textContent).not.toContain('partly');
  });

  it('without a connection a switch goes back at once, and is not saved behind the owner’s back later', async () => {
    answer.connections = [store('woocommerce', { sync: synced })];
    open('woocommerce');
    const stock = await screen.findByRole('switch', { name: words.woocommerce.permissions.stock });
    let answerNow = () => {};
    held = new Promise((resolve) => { answerNow = resolve; });
    offline = true;
    onlineManager.setOnline(false);
    fireEvent.click(stock);
    await waitFor(() => expect(stock).not.toBeChecked());
    answerNow();
    await waitFor(() => expect(stock).toBeChecked());
    offline = false;
    onlineManager.setOnline(true);
    await screen.findByText(words.stores.health.connected);
    expect(writes).toHaveLength(1);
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
    answer.connections = [store('opencart'), outlet({ paused: true })];
    const { container } = open('opencart');
    await screen.findByText('https://outlet.example.com/');
    expect(cards(container)).toHaveLength(2);
    expect(screen.getAllByText(words.stores.useStore)).toHaveLength(2);
  });
});

// Nothing is laid out here: these are the classes that let the words go onto a second line.
describe('on a small phone', () => {
  it.each(['woocommerce', 'whmcs', 'opencart'] as const)('%s: the download and the name of a store are shown whole', async (provider) => {
    open(provider);
    await waitFor(() => expect(document.querySelector('a[download]')).not.toBeNull());
    document.querySelectorAll('a[download]').forEach((link) => {
      expect(link).toHaveClass('whitespace-normal', 'h-auto');
      expect(link).not.toHaveClass('whitespace-nowrap');
    });
    cleanup();

    answer.connections = [store(provider, { store_name: 'A shop with a rather long name' })];
    open(provider);
    expect(await screen.findByRole('heading', { name: 'A shop with a rather long name' })).not.toHaveClass('truncate');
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
