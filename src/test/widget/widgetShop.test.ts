/**
 * shared/widgetShop.ts: what a message may name, which part is on, which
 * links and prices a card may show, and when a coupon is offered.
 */
import { describe, expect, it } from 'vitest';
import {
  cleanCouponInput, compareAmounts, couponState, isDiscount, readShopMeta, safeStoreUrl, SHOP_LIMITS, shopMeta, shopParts, shopPriceText, type ShopPrice,
} from '../../../shared/widgetShop';
import { SHOP_WORDS } from '../../../shared/widgetShopWords';

const CONN = '11111111-1111-4111-8111-111111111111';
const COUPON = '22222222-2222-4222-8222-222222222222';
const STORE = 'https://shop.example.com';

describe('what is on', () => {
  const plan = { widget_product_cards: true, widget_cart: true, widget_coupons: true };
  const row = { shop_cards_enabled: true, shop_cart_enabled: true, shop_coupons_enabled: true };
  it('needs the plan and the workspace, and a cart needs its card', () => {
    expect(shopParts(plan, row)).toEqual({ products: true, cart: true, coupons: true });
    expect(shopParts(plan, {})).toEqual({ products: false, cart: false, coupons: false });
    expect(shopParts(null, row)).toEqual({ products: false, cart: false, coupons: false });
    expect(shopParts({ ...plan, widget_product_cards: false }, row)).toEqual({ products: false, cart: false, coupons: true });
    expect(shopParts(plan, { ...row, shop_cards_enabled: false })).toEqual({ products: false, cart: false, coupons: true });
    expect(shopParts(plan, { ...row, shop_cart_enabled: 'true' })).toMatchObject({ products: true, cart: false });
  });
});

describe('what a message names', () => {
  it('ids and names only: no price, link or code gets in', () => {
    const meta = shopMeta({ connectionId: CONN, products: [{ id: 42, name: ' Black\u0000 shoe ', price: '10', url: 'https://x' } as never], couponId: COUPON });
    expect(meta).toEqual({ v: 1, products: { connection_id: CONN, items: [{ id: '42', name: 'Black shoe' }] }, coupon: { id: COUPON } });
    expect(readShopMeta({ kind: 'order_status', shop: { ...meta, coupon: { id: COUPON, code: 'SAVE' } } })).toEqual(meta);
  });
  it('holds the list, drops doubles and what is no product', () => {
    const products = [{ id: '0', name: 'zero' }, { id: '7', name: '' }, { id: '1; drop', name: 'x' }, ...Array.from({ length: 9 }, (_, i) => ({ id: String((i % 7) + 1), name: `P${i}` }))];
    expect(shopMeta({ connectionId: CONN, products })?.products?.items.map((p) => p.id)).toEqual(['1', '2', '3', '4', '5']);
    expect(shopMeta({ products })).toBeNull();
    expect([...shopMeta({ connectionId: CONN, products: [{ id: '1', name: '👟'.repeat(300) }] })!.products!.items[0].name].length).toBe(SHOP_LIMITS.productName);
  });
  it('anything else reads as nothing', () => {
    for (const bad of [null, 'x', {}, { shop: null }, { shop: { v: 2, coupon: { id: COUPON } } }, { shop: { v: 1, products: { connection_id: 'x', items: [{ id: '1', name: 'a' }] } } }, { shop: { v: 1, products: { connection_id: CONN, items: 'x' }, coupon: 'SAVE' } }]) {
      expect(readShopMeta(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe('a link of the store', () => {
  it('only on its own origin, over https', () => {
    expect(safeStoreUrl(`${STORE}/product/a?b=1#c`, STORE)).toBe(`${STORE}/product/a?b=1#c`);
    expect(safeStoreUrl('http://shop.example.com/product/a', STORE)).toBe(`${STORE}/product/a`);
    expect(safeStoreUrl('http://127.0.0.1:8080/p', 'http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080/p');
    for (const bad of [
      'https://evil.example/p', 'https://shop.example.com.evil.example/p', 'https://shop.example.com@evil.example/', 'https://u:p@shop.example.com/', '//shop.example.com/p', 'javascript:alert(1)',
      'https://shop.example.com:8443/p', 'https:\\\\evil.example', 'https://shop.example.com/a b', '/p', '', null, `${STORE}/${'a'.repeat(1000)}`,
    ]) expect(safeStoreUrl(bad, STORE), String(bad)).toBeNull();
    expect(safeStoreUrl('http://shop.example.com/p', 'http://shop.example.com')).toBeNull();
    expect(safeStoreUrl(`${STORE}/p`, null)).toBeNull();
  });
});

describe('a price', () => {
  const price = (amount: string, currency = 'USD'): ShopPrice => ({ amount, currency, text: amount });
  it('is compared as the decimals it is, and a discount needs the same currency', () => {
    expect(compareAmounts('10.10', '10.1')).toBe(0);
    expect(compareAmounts('9007199254740993', '9007199254740992')).toBe(1);
    expect(compareAmounts('1e3', '5')).toBeNull();
    expect(isDiscount(price('8'), price('10.00'))).toBe(true);
    expect(isDiscount(price('10'), price('10.00'))).toBe(false);
    expect(isDiscount(price('8'), price('10', 'EUR'))).toBe(false);
    expect(isDiscount(price('8'), null)).toBe(false);
  });
  it('is written with the visitor\'s digits in the store\'s own unit, nothing converted or lost', () => {
    expect(shopPriceText('1250000.00', 'IRT', 'fa')).toBe('۱٬۲۵۰٬۰۰۰ تومان');
    expect(shopPriceText('12500000', 'IRR', 'fa-IR')).toBe('۱۲٬۵۰۰٬۰۰۰ ریال');
    expect(shopPriceText('1250000', 'irt', 'en')).toBe('1,250,000 Toman');
    expect(shopPriceText('19.5', 'USD', 'en')).toBe('$19.50');
    expect(shopPriceText('0.125', 'USD', 'en')).toBe('$0.125');
    expect(shopPriceText('9007199254740993.01', 'USD', 'en')).toBe('$9,007,199,254,740,993.01');
    expect(shopPriceText('5', 'POINTS', 'en')).toBe('5 POINTS');
    expect(shopPriceText('<b>5</b>', 'USD', 'en')).toBe('');
  });
});

describe('a coupon', () => {
  const input = { code: ' SAVE10 ', title: 'Ten percent', terms: 'Over $50.\r\nOnce.', success: '', store_origin: `${STORE}/shop`, starts_at: '2026-12-01T00:00:00Z', ends_at: '2027-01-01T00:00:00+03:30', enabled: true };
  it('is saved clean', () => {
    expect(cleanCouponInput(input)).toEqual({ ok: true, value: { code: 'SAVE10', title: 'Ten percent', terms: 'Over $50.\nOnce.', success: '', store_origin: STORE, starts_at: '2026-12-01T00:00:00.000Z', ends_at: '2026-12-31T20:30:00.000Z', enabled: true } });
    expect(cleanCouponInput({ code: 'تخفیف۱۰', title: 'ده درصد' })).toMatchObject({ ok: true, value: { terms: '', starts_at: null, ends_at: null, store_origin: null, enabled: false } });
  });
  it('loses the signs that turn text around, not the words beside them', () => {
    expect(cleanCouponInput({ code: 'A', title: 'Ten\t\u202epercent', terms: 'a\u0000b\n\n\n\nc' })).toMatchObject({ value: { title: 'Ten percent', terms: 'ab\n\nc' } });
  });
  it.each([
    [{ code: '' }, 'code', 'required'], [{ code: 'A B' }, 'code', 'invalid'], [{ code: '<b>' }, 'code', 'invalid'], [{ code: 'A'.repeat(51) }, 'code', 'too_long'],
    [{ title: ' ' }, 'title', 'required'], [{ title: 'a'.repeat(81) }, 'title', 'too_long'], [{ terms: 'a'.repeat(501) }, 'terms', 'too_long'],
    [{ ends_at: 'tomorrow' }, 'ends_at', 'invalid'], [{ ends_at: '2026-11-01T00:00:00Z' }, 'ends_at', 'dates_order'], [{ store_origin: 'javascript:alert(1)' }, 'store_origin', 'invalid'],
  ])('%j is refused', (patch, field, problem) => {
    expect(cleanCouponInput({ ...input, ...patch })).toEqual({ ok: false, field, problem });
  });
  it('is offered from its start until its end, never while off, and never on a date nobody can read', () => {
    const at = (iso: string) => couponState({ enabled: true, starts_at: '2026-12-01T00:00:00Z', ends_at: '2026-12-02T00:00:00Z' }, Date.parse(iso));
    expect([at('2026-11-30T23:59:59Z'), at('2026-12-01T00:00:00Z'), at('2026-12-01T23:59:59Z'), at('2026-12-02T00:00:00Z')]).toEqual(['scheduled', 'on', 'on', 'ended']);
    expect(couponState({ enabled: false, starts_at: null, ends_at: null }, 0)).toBe('off');
    expect(couponState({ enabled: true, starts_at: null, ends_at: 'x' }, 0)).toBe('ended');
    expect(couponState({ enabled: true, starts_at: 'x', ends_at: null }, 0)).toBe('scheduled');
  });
});

it('the words have the same placeholders in the three languages', () => {
  const holes = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort().join();
  for (const [key, text] of Object.entries(SHOP_WORDS.en)) {
    for (const locale of ['fa', 'tr'] as const) expect(holes(SHOP_WORDS[locale][key as keyof typeof SHOP_WORDS.en]), `${locale}.${key}`).toBe(holes(text));
  }
});
