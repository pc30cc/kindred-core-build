/** The store's own page says whether "Add to cart" works there, where the plan has it. */
import { describe, expect, it } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import { StoreCard } from '@/features/plugins/stores/StoreCard';
import type { StoreConnection, StoreProvider } from '@/features/plugins/stores/api';
import { widgetShopEn as W } from '@/i18n/widgetShop';
import { aStore, fakeServer, sent, server, show, WS } from './harness';

fakeServer();
const LABEL = W.stores.fact.label;
const card = (store: StoreConnection) => (
  <StoreCard
    workspaceId={WS} provider={store.provider_type as StoreProvider} store={store} oneOfSeveral={false} features={{ orders: true, customer_history: true }}
    stopped={false} packagePath="/downloads/x.zip" refresh={async () => undefined}
  />
);
const planRead = async () => {
  await waitFor(() => expect(sent('GET', '/effective').length).toBeGreaterThan(0));
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
};

describe('the store card', () => {
  it.each([
    [aStore(), W.stores.fact.ready],
    [aStore({ capabilities: [] }), W.stores.fact.off_in_plugin],
    [aStore({ capabilities: [], connector_version: '1.2.7' }), W.stores.fact.update.replace('{{version}}', '1.3.0')],
    [aStore({ provider_type: 'opencart', capabilities: [], connector_version: '1.1.4', latest_version: '1.1.4' }), W.stores.fact.not_released.replace('{{version}}', '1.2.0')],
  ])('says what the cart needs (%#)', async (store, words) => {
    show(card(store));
    expect((await screen.findByText(LABEL)).parentElement!.textContent).toBe(LABEL + words);
  });

  it('says nothing of it without the plan, for WHMCS, and while the store is off', async () => {
    server.planned.widget_cart = false;
    let view = show(card(aStore()));
    await planRead();
    expect(screen.queryByText(LABEL)).toBeNull();
    view.unmount();
    server.planned.widget_cart = true;
    for (const store of [aStore({ provider_type: 'whmcs' }), aStore({ paused: true })]) {
      view = show(card(store));
      await planRead();
      expect(screen.queryByText(LABEL)).toBeNull();
      view.unmount();
    }
  });
});
