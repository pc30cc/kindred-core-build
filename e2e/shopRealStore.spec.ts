/**
 * The shipped widget in the pages of a REAL store: WooCommerce or OpenCart
 * with the package this source builds, on loopback (docs/visitor-widget/P4.md
 * §8). The store's page, its script tag, session, plugin endpoint, cart and
 * theme are its own; every claim is read back from the store. Web Yar's side
 * is answered here (e2e/harness/languageWidget.ts), but for the authorization,
 * which the server's own code signs.
 *
 * Opt-in: E2E_REAL_STORE is what the store's own harness says of itself
 * (plugins/webyar-woocommerce/tests/integration/run.sh and
 * plugins/webyar-opencart/tests/integration/run.sh, "browser").
 */
import { test, expect, type Browser, type Route } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { cartAuthorizationFor } from '../server/services/commerce/cartAuthorization';
import { shopMeta, type CartRequest, type ShopProductCard } from '../shared/widgetShop';
import { buildWidgets, LanguageSite, wordsOf, type LanguageBuild } from './harness/languageWidget';

interface RealStore {
  kind: 'woocommerce' | 'opencart';
  base: string;
  /** Web Yar's addresses in the page's script tag. */
  web: string[];
  secret: string;
  workspace: string;
  installation: string;
  connection: string;
  /** A product sold in black 42 (not in the second choice) and one without options, with their pages. */
  shoe: { id: string; path: string; choose: string[]; refused: string[]; unit: string };
  plain: { id: string; path: string };
  /** The store's cart: where it is read, and how many it says there are. */
  cart: { path: string; count: string; none: string };
  /** Where the theme shows the cart. */
  shown: string;
}
const store = JSON.parse(process.env.E2E_REAL_STORE || 'null') as RealStore | null;
const W = wordsOf('en', 'shop');

test.describe(`the chat's cart in a real store, ${store?.kind ?? 'none given'}`, () => {
  test.skip(!store, 'needs E2E_REAL_STORE (plugins/<store>/tests/integration/run.sh)');
  const real = store!;
  let build: LanguageBuild;
  test.beforeAll(() => { build = buildWidgets('respok'); });
  test.afterAll(() => build?.cleanup());

  async function shopper(browser: Browser, template: string, at: string) {
    const context = await browser.newContext({ viewport: { width: 390, height: 780 } });
    const page = await context.newPage();
    const card = (id: string, name: string): ShopProductCard => ({ id, name, image: null, url: `${real.base}/${id}`, stock: 'in_stock' });
    const site = new LanguageSite(page, build, {
      template, offered: ['en'], shop: true,
      conversations: [{ id: 'c1', status: 'open', created_at: new Date().toISOString(), last_message_at: new Date().toISOString(), last_message: 'Here' }],
      threads: { c1: [{ id: 'm1', role: 'bot', sender_type: 'bot', text: 'These would suit you.', time: new Date().toISOString(), metadata: { shop: shopMeta({ connectionId: real.connection, products: [{ id: real.shoe.id, name: 'Runner' }, { id: real.plain.id, name: 'Plain' }] }) } }] },
      config: { workspaceId: real.workspace },
      store: {
        origin: real.base, web: real.web, products: [card(real.shoe.id, 'Runner'), card(real.plain.id, 'Plain')],
        authorize: (product) => cartAuthorizationFor({
          id: real.connection, installation_id: real.installation, provider_type: real.kind, approved_origin: real.base, external_store_id: real.kind === 'opencart' ? '0' : null,
        } as Parameters<typeof cartAuthorizationFor>[0], product, real.secret).authorization,
      },
    });
    await page.addInitScript(() => { (window as unknown as Record<string, unknown>).__GS_WIDGET_TEST_HOOKS__ = true; });
    await site.route(context);
    /** What the page asked of the store's cart, and a way to lose an answer after the store gave it. */
    const asked: CartRequest[] = [];
    let lose: 'answer' | 'hold' | null = null;
    await context.route((url) => url.origin === real.base, async (r: Route) => {
      const request = r.request();
      const body = request.method() === 'POST' && request.headers()['content-type']?.startsWith('application/json') ? JSON.parse(request.postData() || '{}') as CartRequest : null;
      if (!body?.op) return r.continue().catch(() => undefined);
      asked.push(body);
      if (body.op !== 'add' || !lose) return r.continue().catch(() => undefined);
      const how = lose;
      lose = null;
      await r.fetch();
      return how === 'answer' ? r.abort('connectionreset') : undefined;
    });
    const w = page.locator('gs-widget');
    const of = (id: string) => w.locator(`[data-shop-product="${id}"]`);
    const act = (id: string, what: string) => of(id).locator(`[data-shop-do="${what}"]`);
    return {
      page, context, site, asked, w, of, act,
      said: (id: string) => of(id).getByRole('status'),
      loses: (how: 'answer' | 'hold') => { lose = how; },
      adds: () => asked.filter((a) => a.op === 'add').length,
      /** The store's own cart, asked with this browser's session. */
      async inCart(): Promise<string> {
        const text = (await (await context.request.get(`${real.base}${real.cart.path}`)).text());
        return new RegExp(real.cart.count).exec(text)?.[1] ?? (new RegExp(real.cart.none).test(text) ? '0' : text.slice(0, 300));
      },
      async chat(on = at) {
        await page.goto(`${real.base}${on}`);
        await w.locator('.launcher:not(.pending)').waitFor();
        await site.open();
        await site.inst("i.__test.openConversation('c1'); i.__test.setConnectionState('online')");
        await of(real.shoe.id).waitFor();
      },
      async ready(id: string) {
        await act(id, 'add').click();
        await expect(act(id, 'confirm')).toBeVisible();
      },
      async done() {
        expect(site.errors.filter((e) => /gs[-_]|runtime|widget/i.test(e))).toEqual([]);
        await context.close();
      },
    };
  }
  async function shot(name: string, page: import('@playwright/test').Page) {
    if (!process.env.SHOTS_DIR) return;
    mkdirSync(process.env.SHOTS_DIR, { recursive: true });
    await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `real-${real.kind}-${name}.png`) });
  }

  test('a guest: the combination, two clicks, and the shop\'s own cart, in its page too', async ({ browser }) => {
    const v = await shopper(browser, 't1-intl', real.shoe.path);
    await v.chat();
    expect(await v.inCart()).toBe('0');
    await v.ready(real.shoe.id);
    const selects = v.of(real.shoe.id).locator('select');
    /** (An option's words carry marks of direction around the shop's own.) */
    const pick = async (n: number, name: string) => {
      const index = await selects.nth(n).locator('option').evaluateAll((all, text) => all.findIndex((o) => o.textContent!.includes(text)), `\u2068${name}\u2069`);
      await selects.nth(n).selectOption({ index });
    };
    await expect(selects).toHaveCount(2);
    if (real.shoe.refused.length) {
      // A combination the shop does not sell, although each of its words is sold elsewhere.
      await pick(0, real.shoe.refused[0]);
      await expect(selects.nth(1).locator('option', { hasText: real.shoe.refused[1] })).toHaveText(W.notAvailable.replace('{name}', `\u2068${real.shoe.refused[1]}\u2069`));
      await pick(1, real.shoe.refused[1]);
      await expect(v.said(real.shoe.id)).toHaveText(W.unavailable);
    }
    for (const [n, name] of real.shoe.choose.entries()) await pick(n, name);
    await expect(v.of(real.shoe.id).locator('.gp-choose .gp-price')).toContainText(real.shoe.unit);
    await shot('choice', v.page);
    expect(await v.inCart()).toBe('0');
    await v.act(real.shoe.id, 'confirm').dblclick();
    await expect(v.said(real.shoe.id)).toHaveText(W.added);
    expect(await v.inCart()).toBe('1');
    // The theme's own cart, without a load.
    await expect(v.page.locator(real.shown)).toContainText('1', { timeout: 10_000 });
    await shot('added', v.page);
    const cart = await v.act(real.shoe.id, 'cart').getAttribute('href');
    expect(new URL(cart!).origin).toBe(real.base);
    await v.done();
  });

  test('an answer that is lost, and a page that is left in the middle: once each', async ({ browser }) => {
    const v = await shopper(browser, 'intl', real.plain.path);
    await v.chat();
    const id = real.plain.id;
    await v.ready(id);
    await expect(v.act(id, 'confirm')).not.toHaveAttribute('aria-disabled', 'true');
    v.loses('answer');
    await v.act(id, 'confirm').click();
    await expect(v.said(id)).toHaveText(W.added, { timeout: 15_000 });
    expect(v.adds()).toBe(1);
    expect(await v.inCart()).toBe('1');

    await v.ready(id);
    await expect(v.act(id, 'confirm')).not.toHaveAttribute('aria-disabled', 'true');
    v.loses('hold');
    await v.act(id, 'confirm').click();
    await expect.poll(() => v.inCart()).toBe('2');
    await v.chat();
    await expect(v.said(id)).toHaveText(W.added, { timeout: 15_000 });
    expect(v.adds()).toBe(2);
    expect(await v.inCart()).toBe('2');
    await v.done();
  });
});
