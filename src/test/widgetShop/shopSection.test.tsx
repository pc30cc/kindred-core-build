/** Widget → Shopping: the switches, the stores behind the cards, and the coupons with their editor. */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { WidgetShopSection } from '@/features/widgetShop/WidgetShopSection';
import { CART_SINCE, cardProblem, cartState, PRICE_SINCE, priceWait } from '@/features/widgetShop/cartStores';
import { widgetShopEn as W, widgetShopFa, widgetShopTr } from '@/i18n/widgetShop';
import type { WidgetSettings } from '@/types/models';
import type { ShopParts } from '../../../shared/widgetShop';
import { aCoupon, aStore, C1, fakeServer, sent, server, SHOP, show, WS } from './harness';

const toasts = vi.hoisted(() => [] as { title?: string; description?: string }[]);
vi.mock('@/hooks/use-toast', () => ({ toast: (said: object) => { toasts.push(said); }, useToast: () => ({ toast: (said: object) => { toasts.push(said); } }) }));
const onSale = vi.hoisted(() => ({ keys: [] as string[] }));
vi.mock('@/hooks/useKeysOnSale', () => ({ useKeysOnSale: (keys: readonly string[]) => keys.filter((key) => onSale.keys.includes(key)) }));

fakeServer();
const ALL: ShopParts = { products: true, cart: true, coupons: true };
const NONE: ShopParts = { products: false, cart: false, coupons: false };
const row = (patch: Partial<WidgetSettings> = {}): Partial<WidgetSettings> => ({
  shop_cards_enabled: false, shop_cart_enabled: false, shop_coupons_enabled: false, business_hours: { enabled: true, timezone: 'Asia/Tehran' } as WidgetSettings['business_hours'], ...patch,
});
const saves = vi.fn(async (_patch: Partial<WidgetSettings>) => true);
const section = (settings = row(), planned = ALL, includes: (key: string) => boolean = () => true) =>
  <WidgetShopSection workspaceId={WS} settings={settings} planned={planned} includes={includes} onSave={saves} />;
const part = (name: string) => document.querySelector<HTMLElement>(`[data-shop-part="${name}"]`);
const toggle = (name: string) => within(part(name)!).getByRole('switch') as HTMLButtonElement;
const coupons = () => waitFor(() => { const card = document.querySelector<HTMLElement>('[data-shop-coupons]'); expect(card).not.toBeNull(); return card!; });
const editor = () => document.querySelector<HTMLElement>('[data-coupon-editor]')!;
const field = (name: string) => within(editor()).getByLabelText(name) as HTMLInputElement;
const save = () => act(async () => { fireEvent.click(within(editor()).getByRole('button', { name: W.editor.save })); });

describe('the switches', () => {
  it('save one by one; the cart waits for the product cards', async () => {
    saves.mockClear();
    const view = show(section());
    expect(toggle('cart').disabled).toBe(true);
    expect(part('cart')!.textContent).toContain(W.parts.cartNeedsCards);
    await act(async () => { fireEvent.click(toggle('products')); });
    expect(saves).toHaveBeenLastCalledWith({ shop_cards_enabled: true });
    view.again(section(row({ shop_cards_enabled: true })));
    expect(toggle('cart').disabled).toBe(false);
    await act(async () => { fireEvent.click(toggle('cart')); });
    expect(saves).toHaveBeenLastCalledWith({ shop_cart_enabled: true });
  });

  it('without the plan nothing can be turned on, and what is on can be turned off', async () => {
    saves.mockClear();
    onSale.keys = ['widget_product_cards', 'widget_cart', 'widget_coupons'];
    show(section(row({ shop_cards_enabled: true }), NONE));
    expect(part('cart')).toBeNull();
    expect(part('coupons')).toBeNull();
    expect(part('products')!.textContent).toContain(W.parts.lockedKept);
    expect(document.querySelector('[data-shop-stores]')).toBeNull();
    expect(toggle('products').disabled).toBe(false);
    await act(async () => { fireEvent.click(toggle('products')); });
    expect(saves).toHaveBeenLastCalledWith({ shop_cards_enabled: false });
    onSale.keys = [];
  });

  it('says what else the plan lacks, and that the assistant is needed for a coupon of its own', () => {
    show(section(row(), ALL, (key) => key !== 'ai_assistant'));
    expect(part('products')!.querySelectorAll('[data-shop-note]')).toHaveLength(1);
    expect(part('coupons')!.textContent).toContain(W.parts.couponsTeamOnly);
  });

  it('before the migration it says so and asks for nothing', () => {
    show(section({ business_hours: null } as Partial<WidgetSettings>));
    expect(screen.getByText(W.updating)).not.toBeNull();
    expect(server.requests).toEqual([]);
  });
});

describe('the stores', () => {
  it('each says what its cards and its cart still need, with a link to its page', async () => {
    server.connections = [
      aStore(), aStore({ id: 'off', capabilities: [] }), aStore({ id: 'old', connector_version: '1.2.7', capabilities: [] }),
      aStore({ id: 'soon', connector_version: '1.2.7', latest_version: '1.2.7', capabilities: [] }), aStore({ id: 'oc', provider_type: 'opencart', connector_version: '1.2.0' }),
      aStore({ id: 'paused', paused: true }), aStore({ id: 'gone', health: 'offline', last_error_code: 'commerce_unreachable' }), aStore({ id: 'bill', provider_type: 'whmcs' }),
    ];
    show(section(row({ shop_cards_enabled: true })));
    await waitFor(() => expect(document.querySelectorAll('[data-shop-store]')).toHaveLength(7));
    const says = (id: string) => document.querySelector(`[data-shop-store="${id}"]`)!;
    expect(says('store-1').textContent).toContain(W.stores.cart.ready);
    expect(says('off').textContent).toContain('Check connection');
    expect(says('old').textContent).toContain('1.3.0');
    expect(says('soon').textContent).toContain('not out yet');
    expect(says('oc').querySelector('a')!.getAttribute('href')).toContain('/plugins/opencart');
    expect(says('paused').textContent).toContain(W.stores.problems.paused);
    expect(says('gone').textContent).toContain(W.stores.problems.trouble);
  });

  it.each([['with the cart in the plan', true], ['with the cards alone in the plan', false]])('a WooCommerce card has no price until its plugin can tell of hidden ones: said at the switch and at the store, %s', async (_plan, cart) => {
    const planned = { products: true, cart, coupons: false };
    const said = (words: string) => words.replace('{{version}}', PRICE_SINCE);
    const old = { connector_version: '1.2.7', capabilities: [] as string[] };
    const shown = async (...stores: Parameters<typeof aStore>[0][]) => {
      server.connections = stores.map((store, i) => aStore({ id: `s${i}`, ...store }));
      const view = show(section(row({ shop_cards_enabled: true }), planned));
      await waitFor(() => expect(document.querySelectorAll('[data-shop-store]')).toHaveLength(stores.length));
      const at = { switch: part('products')!.textContent!, stores: Array.from(document.querySelectorAll('[data-shop-store]')).map((el) => el.textContent!) };
      view.unmount();
      return at;
    };
    const update = await shown({ provider_type: 'opencart', connector_version: '1.1.4', latest_version: '1.1.4', capabilities: [] }, old);
    expect(update.switch).toContain(said(W.stores.price.update));
    expect(update.stores[1]).toContain(said(W.stores.price.update));
    // An OpenCart store tells it of every version.
    expect(update.stores[0]).not.toContain('price');
    const soon = await shown({ ...old, latest_version: '1.2.7' });
    expect(soon.switch).toContain(said(W.stores.price.not_released));
    expect(soon.stores[0]).toContain(said(W.stores.price.not_released));
    for (const store of [{}, { ...old, permissions: { products: true, prices: false } }, { ...old, paused: true }, { ...old, permissions: { products: false } }]) {
      const none = await shown(store);
      expect(none.switch + none.stores[0]).not.toContain('no price');
    }
  });

  it('without one it leads to the plugins', async () => {
    show(section());
    const link = await screen.findByRole('link', { name: W.stores.connect });
    expect(link.getAttribute('href')).toContain('/plugins');
  });

  it('reads the state as the server will: permissions, capability, version', () => {
    expect(cardProblem(aStore({ permissions: { products: false } }))).toBe('products_off');
    expect(cartState(aStore({ permissions: { products: true, prices: false } }))).toBe('prices_off');
    expect(cartState(aStore({ connector_version: null, capabilities: null }))).toBe('off_in_plugin');
    expect(cartState(aStore({ connector_version: '1.10.0', capabilities: [] }))).toBe('off_in_plugin');
    expect(cartState(aStore({ connector_version: '1.2.9', latest_version: null, capabilities: [] }))).toBe('not_released');
    expect(priceWait(aStore({ connector_version: '1.2.9', latest_version: null }))).toBe('not_released');
    expect(priceWait(aStore({ connector_version: '1.2.9', latest_version: '1.10.0' }))).toBe('update');
    expect(priceWait(aStore({ connector_version: null }))).toBeNull();
  });

  it('the first versions with a cart are not later than the plugins in this repository', () => {
    const at = (v: string) => v.split('.').map(Number).reduce((sum, n) => sum * 1000 + n, 0);
    const woo = /^ \* Version:\s*([\d.]+)/m.exec(readFileSync('plugins/webyar-woocommerce/webyar-woocommerce.php', 'utf8'))![1];
    const cart = /VERSION = '([\d.]+)'/.exec(readFileSync('plugins/webyar-opencart/core/Protocol.php', 'utf8'))![1];
    expect(at(woo)).toBeGreaterThanOrEqual(at(CART_SINCE.woocommerce));
    expect(at(cart)).toBeGreaterThanOrEqual(at(CART_SINCE.opencart));
    expect(at(woo)).toBeGreaterThanOrEqual(at(PRICE_SINCE));
    expect(readFileSync('plugins/webyar-woocommerce/src/Commerce/ProductReader.php', 'utf8')).toContain("'priceHidden'");
  });
});

describe('the coupons', () => {
  const open = async (settings = row({ shop_coupons_enabled: true }), planned = ALL) => { const view = show(section(settings, planned)); await coupons(); return view; };

  it('a new one is checked here first, then saved with its moments in the workspace’s time zone', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: W.coupons.add }));
    await save();
    expect(sent('POST', '/widget-coupons')).toEqual([]);
    expect(within(editor()).getByText(W.problems.required)).not.toBeNull();
    fireEvent.change(field(W.editor.code), { target: { value: 'two words' } });
    fireEvent.change(field(W.editor.title), { target: { value: 'Summer' } });
    expect(within(editor()).getByText(W.fieldProblems.code)).not.toBeNull();
    fireEvent.change(field(W.editor.code), { target: { value: 'SUMMER' } });
    fireEvent.change(field(W.editor.store), { target: { value: SHOP } });
    fireEvent.change(field(W.editor.startsAt), { target: { value: '2027-01-02T00:00' } });
    fireEvent.change(field(W.editor.endsAt), { target: { value: '2027-01-01T00:00' } });
    expect(within(editor()).getByText(W.problems.dates_order)).not.toBeNull();
    fireEvent.change(field(W.editor.endsAt), { target: { value: '2027-01-10T23:59' } });
    await save();
    await waitFor(() => expect(editor()).toBeNull());
    expect(sent('POST', '/widget-coupons')[0].body).toMatchObject({
      code: 'SUMMER', title: 'Summer', store_origin: SHOP, starts_at: '2027-01-01T20:30:00.000Z', ends_at: '2027-01-10T20:29:00.000Z', enabled: true,
    });
    const made = document.querySelector('[data-coupon]')!;
    expect(made.textContent).toContain('SUMMER');
    expect(made.textContent).toContain('My shop');
  });

  it('warns when the code is written where the assistant can say it', async () => {
    server.coupons = [aCoupon()];
    await open();
    fireEvent.click(screen.getByRole('button', { name: /^Edit “/ }));
    expect(document.querySelector('[data-coupon-code-said]')).toBeNull();
    fireEvent.change(field(W.editor.terms), { target: { value: 'Use welcome-10 at the checkout' } });
    expect(document.querySelector('[data-coupon-code-said]')).not.toBeNull();
  });

  it('shows what is given out now, turns one off, and deletes one after asking', async () => {
    server.coupons = [
      aCoupon(), aCoupon({ id: 'later', title: 'Later', starts_at: '2099-01-01T00:00:00.000Z' }), aCoupon({ id: 'past', title: 'Past', ends_at: '2020-01-01T00:00:00.000Z' }), aCoupon({ id: 'off', title: 'Off', enabled: false }),
    ];
    await open();
    expect(Array.from(document.querySelectorAll('[data-coupon-state]')).map((el) => el.getAttribute('data-coupon-state'))).toEqual(['on', 'scheduled', 'ended', 'off']);
    const mine = document.querySelector<HTMLElement>(`[data-coupon="${C1}"]`)!;
    await act(async () => { fireEvent.click(within(mine).getByRole('switch')); });
    await waitFor(() => expect(mine.getAttribute('data-coupon-state')).toBe('off'));
    expect(sent('PATCH', C1)[0].body).toMatchObject({ enabled: false, version: 3 });
    fireEvent.click(within(mine).getByRole('button', { name: /^Delete “/ }));
    expect(sent('DELETE', C1)).toEqual([]);
    await act(async () => { fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: W.remove.confirm })); });
    await waitFor(() => expect(document.querySelector(`[data-coupon="${C1}"]`)).toBeNull());
  });

  it('never overwrites somebody else’s change without a word', async () => {
    server.coupons = [aCoupon()];
    await open();
    fireEvent.click(screen.getByRole('button', { name: /^Edit “/ }));
    server.coupons = [aCoupon({ title: 'Theirs', version: 4 })];
    fireEvent.change(field(W.editor.title), { target: { value: 'Mine' } });
    await save();
    await waitFor(() => expect(document.querySelector('[data-coupon-conflict]')).not.toBeNull());
    expect((within(editor()).getByRole('button', { name: W.editor.save }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(editor()).getByRole('button', { name: W.conflict.theirs }));
    expect(field(W.editor.title).value).toBe('Theirs');
    server.coupons = [aCoupon({ title: 'Theirs again', version: 5 })];
    fireEvent.change(field(W.editor.title), { target: { value: 'Mine' } });
    await save();
    await waitFor(() => expect(document.querySelector('[data-coupon-conflict]')).not.toBeNull());
    await act(async () => { fireEvent.click(within(editor()).getByRole('button', { name: W.conflict.mine })); });
    await waitFor(() => expect(editor()).toBeNull());
    expect(server.coupons[0]).toMatchObject({ title: 'Mine', version: 6 });
  });

  it('one deleted meanwhile can be saved again as a new one', async () => {
    server.coupons = [aCoupon()];
    await open();
    fireEvent.click(screen.getByRole('button', { name: /^Edit “/ }));
    server.coupons = [];
    fireEvent.change(field(W.editor.title), { target: { value: 'Again' } });
    await save();
    await waitFor(() => expect(within(editor()).getByText(W.gone)).not.toBeNull());
    await save();
    await waitFor(() => expect(editor()).toBeNull());
    expect(server.coupons).toHaveLength(1);
  });

  it('a refusal of the server is said at its field, or in words', async () => {
    server.coupons = [aCoupon()];
    await open();
    fireEvent.click(screen.getByRole('button', { name: /^Edit “/ }));
    fireEvent.change(field(W.editor.title), { target: { value: 'x' } });
    server.refuse = { match: /PATCH/, status: 400, body: { error: 'invalid_coupon', field: 'store_origin', problem: 'invalid' } };
    await save();
    await waitFor(() => expect(within(editor()).getByText(W.fieldProblems.store_origin)).not.toBeNull());
    toasts.length = 0;
    server.refuse = { match: /PATCH/, status: 409, body: { error: 'shop_migration_required' } };
    await save();
    await waitFor(() => expect(toasts.at(-1)?.description).toBe(W.errors.shop_migration_required));
  });

  it('asks before what was typed is thrown away', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: W.coupons.add }));
    fireEvent.change(field(W.editor.title), { target: { value: 'Half' } });
    fireEvent.click(within(editor()).getByRole('button', { name: W.editor.cancel }));
    await waitFor(() => expect(screen.getByRole('alertdialog')).not.toBeNull());
    expect(field(W.editor.title).value).toBe('Half');
  });

  it('without the plan they stay, can be read, turned off and deleted, not added or turned on', async () => {
    server.planned.widget_coupons = false;
    server.coupons = [aCoupon(), aCoupon({ id: 'off', title: 'Off', enabled: false })];
    await open(row(), NONE);
    expect(screen.queryByRole('button', { name: W.coupons.add })).toBeNull();
    const [on, off] = within(await coupons()).getAllByRole('switch') as HTMLButtonElement[];
    expect([on.disabled, off.disabled]).toEqual([false, true]);
    expect(within(await coupons()).getAllByRole('button', { name: /^Delete “/ })).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Edit “Off”'.replace('Off', '\u2068Off\u2069') }));
    expect((within(editor()).getByRole('switch') as HTMLButtonElement).disabled).toBe(true);
    expect(within(editor()).getByText(W.editor.enabledLocked)).not.toBeNull();
  });
});

describe('in Persian', () => {
  it('a date is chosen in the Jalali calendar, and is the workspace’s midnight', async () => {
    show(section(row({ shop_coupons_enabled: true })), 'fa');
    const E = widgetShopFa.editor;
    await coupons();
    fireEvent.click(screen.getByRole('button', { name: widgetShopFa.coupons.add }));
    fireEvent.change(field(E.code), { target: { value: 'NOWRUZ' } });
    fireEvent.change(field(E.title), { target: { value: 'عیدی' } });
    const choose = (which: string, value: string) => fireEvent.change(within(editor()).getByLabelText(`${E.startsAt}: ${which}`), { target: { value } });
    choose(E.year, '1406');
    choose(E.month, '1');
    expect(within(editor()).getByRole('option', { name: 'فروردین', selected: true })).not.toBeNull();
    await act(async () => { fireEvent.click(within(editor()).getByRole('button', { name: E.save })); });
    expect(within(editor()).getByText(widgetShopFa.fieldProblems.date)).not.toBeNull();
    choose(E.day, '1');
    await act(async () => { fireEvent.click(within(editor()).getByRole('button', { name: E.save })); });
    await waitFor(() => expect(editor()).toBeNull());
    expect(sent('POST', '/widget-coupons')[0].body).toMatchObject({ starts_at: '2027-03-20T20:30:00.000Z', ends_at: null });
  });
});

it('the three languages have the same words, with the same values in them', () => {
  const walk = (value: unknown, path = ''): [string, string[]][] => (typeof value === 'string'
    ? [[path, [...new Set(value.match(/\{\{\w+\}\}/g) ?? [])].sort()]]
    : Object.entries(value as object).flatMap(([key, item]) => walk(item, `${path}.${key}`)));
  expect(walk(widgetShopFa)).toEqual(walk(W));
  expect(walk(widgetShopTr)).toEqual(walk(W));
});
