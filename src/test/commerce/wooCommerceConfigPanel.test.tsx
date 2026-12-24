/**
 * Plugins → WooCommerce panel: the actions it offers a connected shop are the
 * ones that leave it working, or say first what they end.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import { WooCommerceConfigPanel } from '@/components/plugins/WooCommerceConfigPanel';

const SHOP = {
  id: 'c-woo', provider_type: 'woocommerce', store_id: 'https://shop.example', approved_origin: 'https://shop.example',
  permissions: { products: true }, capabilities: ['products.read'], health: 'connected', protocol_version: 'webyar-commerce/1',
  woocommerce_version: '9.0', wordpress_version: '6.7', hpos_enabled: true, catalog_ready: true, last_error_code: null,
};

const toast = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/use-toast', () => ({ toast }));

beforeEach(() => {
  toast.mockClear();
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ connections: [SHOP] }) }) as Response));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function openPanel(locale: 'en' | 'fa' = 'en') {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider initialLocale={locale} initialTranslations={locale === 'fa' ? fa : en}>
        <WooCommerceConfigPanel workspaceId="ws-1" />
      </I18nProvider>
    </QueryClientProvider>,
  );
  await screen.findByText('https://shop.example');
}

describe('WooCommerce panel', () => {
  it('offers no action that changes the key on one side only', async () => {
    await openPanel();
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Test connection', 'Sync now', 'Disconnect']);
  });

  it('a permission switch sends itself only, and the switches wait for the save', async () => {
    const list = { ok: true, status: 200, json: async () => ({ connections: [{ ...SHOP, permissions: { products: true, orders: true } }] }) } as Response;
    const saves: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== 'PATCH') return list;
      saves.push(JSON.parse(String(init.body)));
      return new Promise<Response>(() => {});
    }));
    await openPanel();
    const [, , , orders, orderStatus] = screen.getAllByRole('switch');
    fireEvent.click(orders);
    await waitFor(() => expect(orderStatus).toBeDisabled());
    fireEvent.click(orderStatus);
    expect(saves).toEqual([{ orders: false }]);
  });

  it.each([
    [{ ok: false, health: 'offline', lastErrorCode: 'commerce_live_unavailable' }, { title: fa.plugins.shop.checkFailed, description: fa.plugins.shop.errors.commerce_live_unavailable, variant: 'destructive' }],
    [{ ok: false, health: 'stale_origin', lastErrorCode: null }, { title: fa.plugins.shop.checkFailed, description: fa.plugins.shop.errors.stale_origin, variant: 'destructive' }],
    [{ ok: true, health: 'connected', lastErrorCode: null }, { title: fa.plugins.shop.checkPassed }],
  ])('a check says what it found: %j', async (found, said) => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) =>
      ({ ok: true, status: 200, json: async () => (init?.method === 'POST' ? { ...found, checkedAt: '' } : { connections: [SHOP] }) }) as Response));
    await openPanel('fa');
    fireEvent.click(screen.getByRole('button', { name: fa.plugins.woocommerce.actions.test }));
    await waitFor(() => expect(toast.mock.calls).toEqual([[said]]));
  });

  it('the last error and what the shop offers are in words, and each switch has its name', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ connections: [{ ...SHOP, health: 'offline', last_error_code: 'commerce_live_unavailable' }] }) }) as Response));
    await openPanel('fa');
    expect(screen.getByTitle('commerce_live_unavailable')).toHaveTextContent(fa.plugins.shop.errors.commerce_live_unavailable);
    for (const label of ['products_read', 'availability_read', 'orders_read', 'tracking_read', 'customer_context'] as const) {
      expect(screen.getAllByText(fa.plugins.shop.capabilities[label]).length).toBeGreaterThan(0);
    }
    expect(document.body.textContent).not.toMatch(/commerce_live|\.read|customer_context/);
    for (const s of screen.getAllByRole('switch')) expect(s).toHaveAccessibleName();
  });
});
