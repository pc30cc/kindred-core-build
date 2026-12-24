/**
 * Plugins → WooCommerce panel: the actions it offers a connected shop are the
 * ones that leave it working, or say first what they end.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import { WooCommerceConfigPanel } from '@/components/plugins/WooCommerceConfigPanel';

const SHOP = {
  id: 'c-woo', provider_type: 'woocommerce', store_id: 'https://shop.example', approved_origin: 'https://shop.example',
  permissions: { products: true }, capabilities: ['products.read'], health: 'connected', protocol_version: 'webyar-commerce/1',
  woocommerce_version: '9.0', wordpress_version: '6.7', hpos_enabled: true, catalog_ready: true, last_error_code: null,
};

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ connections: [SHOP] }) }) as Response));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function openPanel() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider initialLocale="en" initialTranslations={en}>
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
});
