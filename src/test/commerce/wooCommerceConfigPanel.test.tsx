/**
 * Plugins → WooCommerce panel: the actions it offers a connected shop are the
 * ones that leave it working, or say first what they end.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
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
afterEach(() => { vi.unstubAllGlobals(); });

describe('WooCommerce panel', () => {
  it('offers no action that changes the key on one side only', async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <I18nProvider initialLocale="en" initialTranslations={en}>
          <WooCommerceConfigPanel workspaceId="ws-1" />
        </I18nProvider>
      </QueryClientProvider>,
    );
    await screen.findByText('https://shop.example');
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Test connection', 'Sync now', 'Disconnect']);
  });
});
