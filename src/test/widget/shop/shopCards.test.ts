// @vitest-environment node
/**
 * What a product card says (docs/visitor-widget/P4.md §4.2), from the store's
 * own answer on the wire to the card: the real connectors over a scripted shop
 * that has its products in English and German. The name is the visitor's
 * language where the shop has it; the amounts and the stock are the shop's in
 * every language, and a price it keeps for who signs in is on no card.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommerceConnectionRow } from '../../../../server/services/commerce/gateway.js';
import type { ServerConfig } from '../../../../server/config.js';

type Body = { ids: Array<number | string>; language?: string };
const shop = vi.hoisted(() => ({ asked: [] as Array<{ provider: string; body: Record<string, unknown> }>, hidden: false }));
const NAMES: Record<string, { name: string; path: string; money: (amount: string) => string }> = {
  'en-gb': { name: 'Red shoe', path: 'red-shoe', money: (amount) => `€${amount}` },
  'de-de': { name: 'Roter Schuh', path: 'roter-schuh', money: (amount) => `${amount.replace('.', ',')} €` },
};
/** As OpenCart's extension picks one (core/Context.php): the asked language's closest, else the shop's own. */
const spoken = (asked: unknown) => NAMES[Object.keys(NAMES).find((code) => code.split('-')[0] === String(asked ?? '').split('-')[0]) ?? 'en-gb'];

vi.mock('../../../../server/services/commerce/httpClient.js', () => ({
  commerceHttpRequest: async (request: { url: string; body: string }) => {
    const provider = request.url.includes('/wp-json/') ? 'woocommerce' : 'opencart';
    const body = JSON.parse(request.body) as Body;
    shop.asked.push({ provider, body });
    // (Two visitors at the same moment ask while the first is being answered.)
    await new Promise((done) => { setTimeout(done, 5); });
    const { name, path, money } = spoken(body.language);
    const eur = (amount: string) => ({ amount, currency: 'EUR', formatted: money(amount), tax_included: true });
    const woo = (amount: string) => ({ amountMinor: amount, currency: 'EUR' });
    const products = body.ids.map((id) => (provider === 'opencart'
      ? {
        id: Number(id), name, url: `https://shop.example/index.php?route=product/product&product_id=${id}`, stock: { state: 'in_stock' },
        // (The extension leaves a hidden amount out; were it to send one, it is still nobody's.)
        price: eur('25.00'), special: eur('19.90'), price_hidden: shop.hidden ? 'login_required' : null,
      }
      : { externalId: String(id), title: name, canonicalUrl: `https://shop.example/product/${path}/`, currency: 'EUR', regularPrice: woo('25.00'), salePrice: woo('19.90'), effectivePrice: woo('19.90'), priceHidden: false, stockState: 'in_stock' }));
    return { status: 200, bytes: 100, json: { _meta: {}, products } };
  },
}));
vi.mock('../../../../server/services/commerce/gateway.js', async (original) => {
  const { OpenCartConnector } = await import('../../../../server/services/commerce/connectors/opencart.js');
  const { WooCommerceConnector } = await import('../../../../server/services/commerce/connectors/woocommerce.js');
  const at = { origin: 'https://shop.example', installationId: '11111111-1111-4111-8111-111111111111', secret: 's' };
  const connectors: Record<string, unknown> = {
    opencart: new OpenCartConnector({ ...at, storeUrl: 'https://shop.example/', externalStoreId: '0', platformVersion: '4.1.0.4' }),
    woocommerce: new WooCommerceConnector(at),
  };
  return {
    ...(await original<object>()),
    withCommerceConnector: async (_config: unknown, workspaceId: string, connectionId: string, _opts: unknown, work: (connector: unknown, ctx: unknown) => unknown) =>
      work(connectors[connectionId], { workspaceId, connectionId, installationId: at.installationId, capabilities: [], correlationId: 'x', deadlineAt: Date.now() + 5_000 }),
  };
});
const { shopProductCards, __resetShopCardsForTests } = await import('../../../../server/services/widget/shop/cards.js');

const cards = (provider: string, locale: string | null, ids = ['42']) => shopProductCards({} as ServerConfig, 'ws', {
  connection: { id: provider, installation_id: 'i', provider_type: provider, approved_origin: 'https://shop.example', external_store_id: '0' } as CommerceConnectionRow, prices: true, stock: true,
}, ids, { locale });
const named = async (...of: Parameters<typeof cards>) => (await cards(...of)).map((card) => card.name);

beforeEach(() => {
  __resetShopCardsForTests();
  Object.assign(shop, { asked: [], hidden: false });
});

describe.each(['opencart', 'woocommerce'])('a %s shop in two languages', (provider) => {
  it('names a product in the visitor’s language, and in its own where it has no other', async () => {
    expect(await named(provider, 'de')).toEqual(['Roter Schuh']);
    expect(await named(provider, 'en')).toEqual(['Red shoe']);
    expect(await named(provider, 'fr')).toEqual(['Red shoe']);
    expect(shop.asked.map((a) => a.body.language)).toEqual(['de', 'en', 'fr']);
  });

  it('asks for no language where nobody can say which, and is asked for a language by its own tag', async () => {
    for (const locale of [null, '', 'xx', 'de; DROP TABLE']) {
      __resetShopCardsForTests();
      expect(await named(provider, locale)).toEqual(['Red shoe']);
    }
    await cards(provider, 'PT-br');
    expect(shop.asked.map((a) => ('language' in a.body ? a.body.language : 'none'))).toEqual(['none', 'none', 'none', 'none', 'pt-BR']);
  });

  it('what was read for one language is kept a minute for that language alone', async () => {
    await cards(provider, 'de');
    await cards(provider, 'en');
    expect(await named(provider, 'de')).toEqual(['Roter Schuh']);
    expect(await named(provider, 'en')).toEqual(['Red shoe']);
    expect(shop.asked).toHaveLength(2);
  });

  it('two visitors at the same moment share an answer only in the same language', async () => {
    expect(await Promise.all([named(provider, 'de'), named(provider, 'en'), named(provider, 'de')])).toEqual([['Roter Schuh'], ['Red shoe'], ['Roter Schuh']]);
    expect(shop.asked.map((a) => a.body.language).sort()).toEqual(['de', 'en']);
  });

  it('the amounts and the stock are the shop’s, whatever the language', async () => {
    for (const locale of ['de', 'en', 'fr', null]) {
      expect(await cards(provider, locale), String(locale)).toMatchObject([{ id: '42', price: { amount: '19.90', currency: 'EUR' }, was: { amount: '25.00', currency: 'EUR' }, stock: 'in_stock' }]);
    }
  });
});

it('a price an OpenCart shop shows only to who signs in: the card says that, and no amount', async () => {
  shop.hidden = true;
  const [card] = await cards('opencart', 'de');
  expect(card).toEqual({ id: '42', name: 'Roter Schuh', image: null, url: 'https://shop.example/index.php?route=product/product&product_id=42', priceHidden: true, stock: 'in_stock' });
  expect(JSON.stringify(card)).not.toMatch(/19|25/);
});
