/**
 * The WooCommerce adapter's not-found answers. The plugin answers 404 with
 * `{ found: false }` for a product, a variation and an order alike
 * (plugins/webyar-woocommerce/src/Rest); each call names what was missing. A
 * 404 that is not the plugin's own (WordPress knows no such route) is a store
 * that cannot answer, never a missing product or order.
 */
import { describe, it, expect, vi } from 'vitest';

let answer: { status: number; json: unknown } = { status: 404, json: { found: false } };
vi.mock('../../../server/services/commerce/httpClient.js', () => ({ commerceHttpRequest: async () => ({ bytes: 10, ...answer }) }));

const { WooCommerceConnector } = await import('../../../server/services/commerce/connectors/woocommerce.js');

const INSTALL = '11111111-1111-4111-8111-111111111111';
const ctx = () => ({ workspaceId: 'w', connectionId: 'c', installationId: INSTALL, capabilities: [] as never[], correlationId: 'corr', deadlineAt: Date.now() + 5_000 });
const woo = new WooCommerceConnector({ origin: 'https://shop.example', installationId: INSTALL, secret: 's' });
const order = { kind: 'verified_customer' as const, installationId: INSTALL, externalCustomerId: '7', externalOrderId: '48213' };

const calls: Array<[string, string, () => Promise<unknown>]> = [
  ['an order', 'order_not_found', () => woo.getOrder(ctx(), order)],
  ['a tracked order', 'order_not_found', () => woo.getTracking(ctx(), order)],
  ['the stock of a product', 'product_not_found', () => woo.getAvailability(ctx(), { productExternalId: '1' })],
  ['the stock of a variation', 'variation_not_available', () => woo.getAvailability(ctx(), { productExternalId: '1', variantExternalId: '2' })],
  ['the reviews of a product', 'product_not_found', () => woo.getProductReviews(ctx(), { productExternalId: '1' })],
];

describe('a 404 from the store', () => {
  it.each(calls)('%s that is not there is %s', async (_what, code, call) => {
    answer = { status: 404, json: { found: false } };
    await expect(call()).rejects.toMatchObject({ code });
  });

  it.each(calls)('%s asked of a store without the plugin is no answer', async (_what, _code, call) => {
    answer = { status: 404, json: { code: 'rest_no_route', message: 'No route was found', data: { status: 404 } } };
    await expect(call()).rejects.toMatchObject({ code: 'commerce_live_unavailable' });
  });
});
