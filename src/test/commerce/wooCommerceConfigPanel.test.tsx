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

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => answer({ connections: [SHOP] })));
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
    const { actions, disconnect } = en.plugins.stores;
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual([actions.check, actions.sync, disconnect.action]);
  });

  it('a permission switch sends what it sets only, and the next one waits for the save', async () => {
    const list = { connections: [{ ...SHOP, permissions: { products: true, orders: true, order_status: true, customer_history: true } }] };
    const saves: unknown[] = [];
    let saved = () => {};
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== 'PATCH') return answer(list);
      saves.push(JSON.parse(String(init.body)));
      await new Promise<void>((done) => { saved = done; });
      return answer({ ok: true });
    }));
    await openPanel();
    const [, , stock, orders] = screen.getAllByRole('switch');
    fireEvent.click(orders);
    await waitFor(() => expect(saves).toHaveLength(1));
    fireEvent.click(stock);
    await new Promise((r) => setTimeout(r, 20));
    expect(saves).toEqual([{ orders: false, order_status: false, customer_history: false }]);
    saved();
    await waitFor(() => expect(saves).toHaveLength(2));
    expect(saves[1]).toEqual({ stock: true });
    saved();
  });

  it.each([
    [424, { error: 'commerce_live_unavailable' }, fa.plugins.stores.check.problem, fa.plugins.errors.store_offline.title],
    [424, { error: 'store_stale_origin' }, fa.plugins.stores.check.problem, fa.plugins.errors.store_stale_origin.title],
    [200, { ok: true, health: 'connected' }, fa.plugins.stores.check.ok, ''],
  ])('a check says what it found, in words: %d %j', async (status, found, sentence, problem) => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) =>
      (init?.method === 'POST' ? answer(found, status) : answer({ connections: [SHOP] }))));
    await openPanel('fa');
    fireEvent.click(screen.getByRole('button', { name: fa.plugins.stores.actions.check }));
    const said = sentence.replace('{{problem}}', problem).split('{{time}}')[1];
    await waitFor(() => expect(screen.getAllByRole('status').map((s) => s.textContent).join()).toContain(said));
  });

  it('the last error is in words, and each switch has its name', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => answer({ connections: [{ ...SHOP, health: 'offline', last_error_code: 'commerce_live_unavailable' }] })));
    await openPanel('fa');
    expect(screen.getByText(fa.plugins.errors.store_offline.title)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/commerce_live|\.read|customer_context/);
    for (const s of screen.getAllByRole('switch')) expect(s).toHaveAccessibleName();
  });
});
