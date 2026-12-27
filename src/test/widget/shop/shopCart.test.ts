/**
 * Product cards and the store's own cart in the thread (docs/visitor-widget/
 * P4.md §7.1), with the SHIPPED runtime.js, runtime-shop.js and the real
 * templates (`intl`, `t1-intl` and `t2-intl` are the same renderers over
 * another skin). The cart asserted on is the store's (standInStore.ts), never
 * what the widget says of it.
 *
 * @vitest-environment jsdom
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { click, flush, resetWindow, win } from '../coreFeaturesHarness';
import { button, card, choose, KEPT, message, pause, press, says, settle, ShopSite, shown, TEMPLATES, usd, W } from './shopHarness';

beforeEach(() => { resetWindow(); sessionStorage.clear(); localStorage.clear(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); delete win.jQuery; });

const text = (el: Element | null) => el?.textContent?.replace(/[\u2066-\u2069]/g, '');
const total = (price: string) => W.total.replace('{price}', price);
const off = (el: Element) => el.getAttribute('aria-disabled') === 'true';
/** Its options shown, black in 42 chosen and priced. */
async function black42(site: ShopSite, opts = {}) {
  const h = await shown(site, [message('m1', ['101'])], opts);
  await press(h, '101', 'add');
  await choose(h, '101', 'Color', 'black');
  await choose(h, '101', 'Size', '42');
  return h;
}

for (const renderer of TEMPLATES) {
  describe(`in ${renderer}`, () => {
    it('black in 42: chosen, priced by the store, confirmed, and in the store\'s cart; the card stands under its message', async () => {
      const site = new ShopSite();
      const h = await shown(site, [message('m1', ['101', '102']), message('m2', [])], { renderer });
      const host = h.q('[data-gs-shop]')!;
      expect(host.previousElementSibling!.classList.contains('msg-row')).toBe(true);
      expect(host.previousElementSibling!.textContent).toContain('text of m1');
      expect(h.shadow.querySelectorAll('[data-gs-shop]')).toHaveLength(1);
      expect(text(card(h, '101').querySelector('.gp-price'))).toBe(W.from.replace('{price}', '$120'));
      expect(button(h, '101', 'add').textContent).toBe(W.choose);
      expect(button(h, '102', 'add').textContent).toBe(W.add);
      expect(button(h, '101', 'view').getAttribute('href')).toBe(`${location.origin}/product/101`);
      expect(site.store.asked).toEqual([]);

      await press(h, '101', 'add');
      expect(site.ops('quote')).toHaveLength(0);
      expect(off(button(h, '101', 'confirm'))).toBe(true);
      await choose(h, '101', 'Color', 'black');
      await choose(h, '101', 'Size', '42');
      expect(text(card(h, '101').querySelector('.gp-choose .gp-price'))).toBe(total('$125.00'));
      expect(card(h, '101').textContent).toContain(W.left.replace('{n}', '۲'));
      expect(site.store.count('guest')).toBe(0);

      await press(h, '101', 'confirm');
      expect(site.store.cart('guest')).toEqual([{ product: '101', options: { color: 'black', size: '42' }, quantity: 1 }]);
      expect(says(h, '101')).toBe(W.added);
      expect(button(h, '101', 'cart').getAttribute('href')).toBe(`${location.origin}/cart`);
      expect(card(h, '101').querySelector<HTMLElement>('.gp-choose')!.hidden).toBe(true);
      // An authorization to open it, which its price shares, and one of its own to add; the price is the store's, never sent.
      expect(site.paths('cart/authorize').map((r) => r.body)).toEqual(Array(2).fill({ workspace_id: 'ws-test', conversation_id: 'c1', message_id: 'm1', product_id: '101' }));
      expect(site.ops('add')).toEqual([{ op: 'add', authorization: 'a2:101', token: 't:guest:0', quote: expect.any(String), key: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/) }]);
      expect(site.made.every((i) => i.method === 'POST' && i.credentials === 'same-origin' && i.redirect === 'error')).toBe(true);
      expect(sessionStorage.getItem(KEPT)).toBeNull();
    });

    it('a repaint keeps the same card, its choice and the focus', async () => {
      const site = new ShopSite();
      const h = await black42(site, { renderer, realtime: true });
      const [node, select] = [card(h, '101'), card(h, '101').querySelectorAll('select')[1]];
      select.focus();
      h.emitMessages([{ id: 'm9', conversation_id: 'c1', sender: 'agent', sender_type: 'agent', body: 'one more thing', created_at: '2026-12-20T10:05:00Z' }]);
      await flush(20);
      expect(h.body.textContent).toContain('one more thing');
      expect(card(h, '101')).toBe(node);
      expect(h.shadow.activeElement).toBe(select);
      expect(select.value).toBe('42');
      expect(h.q('[data-gs-shop]')!.previousElementSibling!.textContent).toContain('text of m1');
    });

    it('without the module or its stylesheet the message reads as it is', async () => {
      const site = new ShopSite();
      for (const how of [{ shop: 'fail' }, { sheet: 'error' }] as const) {
        resetWindow();
        const h = await shown(site, [message('m1', ['101'])], { renderer, ...how });
        expect(h.q('[data-gs-shop]')).toBeNull();
        expect(h.body.textContent).toContain('text of m1');
      }
    });
  });
}

describe('what is asked, and when', () => {
  it('nothing without config.shop, and each part alone', async () => {
    const site = new ShopSite();
    let h = await shown(site, [message('m1', ['101'], true)], { parts: null });
    expect(site.routes).toEqual([]);
    expect(h.scripts.some((s) => s.includes('runtime-shop'))).toBe(false);
    resetWindow();
    h = await shown(site, [message('m1', ['101'], true)], { parts: { products: false } });
    expect(site.routes.map((r) => r.path)).toEqual(['coupon']);
    resetWindow();
    h = await shown(site, [message('m1', ['101'], true)], { parts: { coupons: false } });
    expect(site.routes.map((r) => r.path)).toEqual(['coupon', 'products']);
    expect(h.q('.gp-coupon')!.hidden).toBe(true);
  });

  it('only of a message that is seen (IntersectionObserver)', async () => {
    const watched: Element[] = [];
    let tell: (entries: unknown[]) => void = () => undefined;
    vi.stubGlobal('IntersectionObserver', class { constructor(cb: typeof tell) { tell = cb; } observe(el: Element) { watched.push(el); } unobserve() {} disconnect() { watched.length = 0; } });
    const site = new ShopSite();
    const h = await shown(site, [message('m1', ['101']), message('m2', ['102'])]);
    expect(site.routes).toEqual([]);
    expect(watched).toHaveLength(2);
    tell([{ target: watched[0], isIntersecting: false }, { target: watched[1], isIntersecting: true }]);
    await settle(h);
    expect(site.routes.map((r) => r.body.message_id)).toEqual(['m2']);
    expect(card(h, '102')).toBeTruthy();
    expect(card(h, '101')).toBeNull();
  });

  it('a server that does not answer leaves the text, and is asked again half a minute later; a 404 is not', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const site = new ShopSite();
    let status = 503;
    site.route = () => (status === 200 ? undefined : { status, body: { error: 'x' } });
    const h = await shown(site, [message('m1', ['101'])], { realtime: true });
    const line = (n: number) => { h.emitMessages([{ id: `x${n}`, conversation_id: 'c1', sender: 'agent', body: `l${n}`, created_at: `2026-12-20T10:0${n}:00Z` }]); return settle(h); };
    expect(h.q('[data-gs-shop]')).toBeNull();
    await line(1);
    expect(site.routes).toHaveLength(1);
    vi.setSystemTime(Date.now() + 31_000);
    status = 200;
    await line(2);
    expect(card(h, '101')).toBeTruthy();
    vi.setSystemTime(Date.now() + 301_000);
    // The store sells it for less by now.
    site.cards['101'] = { ...site.cards['101'], from: undefined, price: usd(99), was: usd(120) };
    await line(3);
    expect(text(card(h, '101').querySelector('.gp-price'))).toBe('$99');
    expect(text(card(h, '101').querySelector('.gp-was'))).toBe(W.was.replace('{price}', '$120'));
  });
});

describe('a card says only what it was told', () => {
  it('hidden prices, no stock, nothing sold here, a broken picture, an address that is none', async () => {
    const site = new ShopSite();
    site.cards['101'] = { id: '101', name: '<b>Shoe</b>', image: 'https://cdn.example/x.jpg', url: null, priceHidden: true };
    site.cards['102'] = { ...site.cards['102'], stock: 'out_of_stock', url: 'https://other.example/p' };
    site.cards['103'] = { ...site.cards['103'], url: 'javascript:alert(1)' };
    const h = await shown(site, [message('m1', ['101', '102', '103', '777'])]);
    expect(h.shadow.querySelectorAll('[data-shop-product]')).toHaveLength(3);
    const first = card(h, '101');
    expect(text(first.querySelector('.gp-name'))).toBe('<b>Shoe</b>');
    expect(first.textContent).toContain(W.login);
    expect(first.querySelector<HTMLElement>('.gp-price')!.hidden).toBe(true);
    expect(button(h, '101', 'view').hidden).toBe(true);
    first.querySelector('img')!.dispatchEvent(new Event('error'));
    expect(first.querySelector('.gp-pic svg')).toBeTruthy();
    expect(first.querySelector('.gp-pic')!.textContent).toBe('');
    expect(button(h, '102', 'add').hidden).toBe(true);
    expect(card(h, '102').textContent).toContain(W.outOfStock);
    expect(button(h, '102', 'view').getAttribute('target')).toBe('_blank');
    expect(button(h, '103', 'view').hidden).toBe(true);
  });

  it.each([
    ['the server says no', { cart: false }, {}],
    ['the page names no cart (an old plugin)', {}, { cart: null }],
    ['the address is another site\'s', {}, { cart: 'https://evil.example/cart' }],
  ])('only the link where %s', async (_what, server, page) => {
    const site = Object.assign(new ShopSite(), server);
    const h = await shown(site, [message('m1', ['102'])], { page });
    expect(button(h, '102', 'add').hidden).toBe(true);
    expect(button(h, '102', 'view').hidden).toBe(false);
  });
});

describe('choosing', () => {
  it('a plain product goes straight to its price; the quantity by button, by key and by Persian digits, the last one wins', async () => {
    const site = new ShopSite();
    const h = await shown(site, [message('m1', ['102'])]);
    await press(h, '102', 'add');
    await pause(20);
    expect(h.shadow.activeElement).toBe(card(h, '102').querySelector('.gp-choose'));
    expect(text(card(h, '102').querySelector('.gp-choose .gp-price'))).toBe(total('$9.00'));
    const field = card(h, '102').querySelector<HTMLInputElement>('[role="spinbutton"]')!;
    const [less, more] = card(h, '102').querySelectorAll('.gp-step button');
    expect(off(less)).toBe(true);
    click(more); click(more);
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    expect(field.value).toBe('۴');
    expect(off(button(h, '102', 'confirm'))).toBe(true);
    field.value = '۱۲';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await pause();
    expect(site.ops('quote').map((q) => (q as { quantity: number }).quantity)).toEqual([1, 12]);
    expect(field.getAttribute('aria-valuenow')).toBe('12');
    field.value = 'x';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await pause();
    expect(site.ops('quote')).toHaveLength(2);
    expect(says(h, '102')).toBe(W.minimum.replace('{n}', '۱'));
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(h.shadow.getElementById(field.getAttribute('aria-describedby')!)!.textContent).toBe(says(h, '102'));
  });

  it('an answer that comes late never takes the place of a newer one', async () => {
    const site = new ShopSite();
    const held: Array<() => void> = [];
    const h = await shown(site, [message('m1', ['102'])]);
    await press(h, '102', 'add');
    await pause(20);
    site.way = (r, act) => (r.op === 'quote' && r.quantity === 2 ? new Promise((go) => { const a = act(); held.push(() => go(a)); }) : act());
    const more = card(h, '102').querySelectorAll('.gp-step button')[1];
    click(more); await pause();
    click(more); await pause();
    expect(text(card(h, '102').querySelector('.gp-choose .gp-price'))).toBe(total('$27.00'));
    held.forEach((go) => go());
    await flush(20);
    expect(text(card(h, '102').querySelector('.gp-choose .gp-price'))).toBe(total('$27.00'));
    await press(h, '102', 'confirm');
    expect(site.store.count('guest')).toBe(3);
  });

  it('a combination that is not made is marked, and refused by the store itself', async () => {
    const site = new ShopSite();
    const h = await shown(site, [message('m1', ['101'])]);
    await press(h, '101', 'add');
    await choose(h, '101', 'Color', 'white');
    const sizes = () => [...card(h, '101').querySelectorAll('select')[1].options].map(text);
    expect(sizes()).toEqual([W.pick.replace('{name}', 'Size'), '41', W.notAvailable.replace('{name}', '42'), '43']);
    await choose(h, '101', 'Size', '42');
    expect(says(h, '101')).toBe(W.unavailable);
    await choose(h, '101', 'Color', 'black');
    expect(says(h, '101')).toBe('');
    // Both options are sold, this pair of them is not.
    expect(sizes()[3]).toBe(W.notAvailable.replace('{name}', '43'));
    await choose(h, '101', 'Size', '43');
    expect(says(h, '101')).toBe(W.unavailable);
    await press(h, '101', 'confirm');
    expect(site.ops('add')).toEqual([]);
  });

  it('a value the store has none of says so, and cannot be picked', async () => {
    const site = new ShopSite();
    site.store.products[0].options[1].values[1].available = false;
    const h = await shown(site, [message('m1', ['101'])]);
    await press(h, '101', 'add');
    const sizes = [...card(h, '101').querySelectorAll('select')[1].options];
    expect(sizes.map((o) => o.disabled)).toEqual([false, false, true, false]);
    expect(text(sizes[2])).toBe(W.notAvailable.replace('{name}', '42'));
  });

  it('what is missing is said on its field, which gets the focus', async () => {
    const site = new ShopSite();
    const h = await shown(site, [message('m1', ['101'])]);
    await press(h, '101', 'add');
    await choose(h, '101', 'Color', 'black');
    await press(h, '101', 'confirm');
    const size = card(h, '101').querySelectorAll('select')[1];
    expect(says(h, '101')).toBe(W.pick.replace('{name}', 'Size'));
    expect(h.shadow.activeElement).toBe(size);
    expect(size.getAttribute('aria-invalid')).toBe('true');
    expect(size.getAttribute('aria-describedby')).toBe(card(h, '101').querySelector('.gp-say')!.id);
  });

  it('several of one, and words of the visitor\'s own', async () => {
    const site = new ShopSite();
    const h = await shown(site, [message('m1', ['104'])]);
    await press(h, '104', 'add');
    const [one, , gone] = card(h, '104').querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(gone.disabled).toBe(true);
    expect(text(one.closest('label'))).toBe('Card (+$1)');
    expect(one.closest('fieldset')!.querySelector('legend')!.textContent).toBe('Extras');
    one.click();
    const words = card(h, '104').querySelector<HTMLInputElement>('.gp-fields input[type="text"]')!;
    expect(words.maxLength).toBe(12);
    words.value = 'برای سارا';
    words.dispatchEvent(new Event('input', { bubbles: true }));
    await pause(850);
    await press(h, '104', 'confirm');
    expect(site.store.cart('guest')).toEqual([{ product: '104', options: { 11: ['a'], 12: 'برای سارا' }, quantity: 1 }]);
  });

  it('a minimum is where it begins, and more than there is is said', async () => {
    const site = new ShopSite();
    const h = await shown(site, [message('m1', ['103'])]);
    await press(h, '103', 'add');
    await pause(20);
    expect(site.ops('quote')).toMatchObject([{ quantity: 3 }]);
    site.store.products[2].stock = 4;
    const more = card(h, '103').querySelectorAll('.gp-step button')[1];
    click(more); click(more);
    await pause();
    expect(says(h, '103')).toBe(W.maximum.replace('{n}', '۴'));
    expect(off(more)).toBe(true);
  });

  it('one sold by threes goes up and down by threes, and says so', async () => {
    const site = new ShopSite();
    const h = await shown(site, [message('m1', ['107'])]);
    await press(h, '107', 'add');
    await pause(20);
    const field = card(h, '107').querySelector<HTMLInputElement>('[role="spinbutton"]')!;
    const [less, more] = card(h, '107').querySelectorAll('.gp-step button');
    expect(off(less)).toBe(true);
    click(more);
    expect(field.value).toBe('۶');
    field.value = '4';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await pause();
    expect(says(h, '107')).toBe(W.step.replace('{n}', '۳'));
    expect(site.ops('quote')).toHaveLength(1);
    click(more);
    expect(field.value).toBe('۶');
    click(more); click(more);
    await pause();
    // Ten are left: nine of them can be had.
    expect(says(h, '107')).toBe(W.maximum.replace('{n}', '۹'));
    click(less);
    expect(field.value).toBe('۹');
    await pause();
    await press(h, '107', 'confirm');
    expect(site.store.count('guest')).toBe(9);
  });

  it('one per order that is in the cart: said, with the cart', async () => {
    const site = new ShopSite();
    site.store.carts.set('guest', [{ product: '108', options: {}, quantity: 1 }]);
    const h = await shown(site, [message('m1', ['108'])]);
    await press(h, '108', 'add');
    await pause(20);
    expect(says(h, '108')).toBe(W.inCart);
    expect(button(h, '108', 'cart').getAttribute('href')).toBe(`${location.origin}/cart`);
    expect(card(h, '108').querySelector<HTMLElement>('.gp-choose')!.hidden).toBe(true);
  });

  it('words are priced once they are written, and typing asks for no new authorization', async () => {
    const site = new ShopSite();
    const h = await shown(site, [message('m1', ['104'])]);
    await press(h, '104', 'add');
    card(h, '104').querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await pause();
    const words = card(h, '104').querySelector<HTMLInputElement>('.gp-fields input[type="text"]')!;
    for (const part of ['S', 'Sa', 'Sara']) {
      words.value = part;
      words.dispatchEvent(new Event('input', { bubbles: true }));
      await pause(150);
    }
    expect(site.ops('quote')).toHaveLength(1);
    words.dispatchEvent(new Event('change', { bubbles: true }));
    await pause(20);
    expect(site.ops('quote').at(-1)).toMatchObject({ options: { 12: 'Sara' } });
    expect(site.ops('quote')).toHaveLength(2);
    expect(site.paths('cart/authorize')).toHaveLength(1);
  });

  it('too often: said, and a price asks again by itself when it may', async () => {
    const site = new ShopSite();
    const h = await shown(site, [message('m1', ['102'])]);
    let refused = 0;
    site.route = (path) => (path === 'cart/authorize' && refused++ === 0 ? { status: 429, body: { retry_after: 1 } } : undefined);
    await press(h, '102', 'add');
    expect(says(h, '102')).toBe(W.wait);
    await press(h, '102', 'add');
    await pause(20);
    expect(text(card(h, '102').querySelector('.gp-choose .gp-price'))).toBe(total('$9.00'));
    refused = 0;
    await press(h, '102', 'confirm');
    expect(says(h, '102')).toBe(W.wait);
    expect(site.store.count('guest')).toBe(0);
    await press(h, '102', 'confirm');
    expect(says(h, '102')).toBe(W.added);
    expect(site.ops('add')).toHaveLength(1);
  });

  it('a price refused as too often comes by itself', async () => {
    const site = new ShopSite();
    const h = await shown(site, [message('m1', ['102'])]);
    await press(h, '102', 'add');
    const now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now + 91_000); // The one it had is too old.
    let refused = 0;
    site.route = (path) => (path === 'cart/authorize' && refused++ === 0 ? { status: 429, body: { retry_after: 2 } } : undefined);
    click(card(h, '102').querySelectorAll('.gp-step button')[1]);
    await pause();
    expect(says(h, '102')).toBe(W.wait);
    await pause(2100);
    expect(text(card(h, '102').querySelector('.gp-choose .gp-price'))).toBe(total('$18.00'));
    vi.restoreAllMocks();
  });

  it('Cancel closes it and nothing was added; the focus goes back to its button', async () => {
    const site = new ShopSite();
    const h = await black42(site);
    button(h, '101', 'cancel').focus();
    await press(h, '101', 'cancel');
    expect(card(h, '101').querySelector<HTMLElement>('.gp-choose')!.hidden).toBe(true);
    expect(h.shadow.activeElement).toBe(button(h, '101', 'add'));
    expect(site.store.count('guest')).toBe(0);
  });
});

describe('what the store does not let the chat do', () => {
  it.each([['105', W.onPage], ['106', W.onPage], ['102', W.gone]] as const)('%s: said, with its page, and not offered again', async (id, words) => {
    const site = new ShopSite();
    if (id === '102') site.store.products = site.store.products.filter((p) => p.id !== '102');
    const h = await shown(site, [message('m1', [id])]);
    button(h, id, 'add').focus();
    await press(h, id, 'add');
    expect(says(h, id)).toBe(words);
    expect(button(h, id, 'add').hidden).toBe(true);
    expect(button(h, id, 'view').hidden).toBe(false);
    expect(h.shadow.activeElement).toBe(card(h, id).querySelector('.gp-say'));
    expect(card(h, id).textContent).not.toContain('40.00');
  });

  it('the plan or the workspace turned it off in the middle: its page', async () => {
    const site = new ShopSite();
    const h = await black42(site);
    site.route = (path) => (path === 'cart/authorize' ? { status: 403, body: { error: 'cart_unavailable', code: 'cart_unavailable' } } : undefined);
    await press(h, '101', 'confirm');
    expect(says(h, '101')).toBe(W.onPage);
    expect(site.ops('add')).toEqual([]);
    expect(site.store.count('guest')).toBe(0);
  });

  it('the plugin was turned off in the middle: its page', async () => {
    const site = new ShopSite();
    const h = await black42(site);
    site.store.on = false;
    await press(h, '101', 'confirm');
    expect(says(h, '101')).toBe(W.onPage);
    expect(site.store.count('guest')).toBe(0);
  });

  it('another person signed in: it starts again, with that person\'s session', async () => {
    const site = new ShopSite();
    const h = await black42(site);
    site.store.logins.set('guest', 1);
    await press(h, '101', 'confirm');
    expect(says(h, '101')).toBe(W.session);
    expect(site.store.count('guest')).toBe(0);
    await press(h, '101', 'add');
    await choose(h, '101', 'Color', 'black');
    await choose(h, '101', 'Size', '41');
    await press(h, '101', 'confirm');
    expect(site.store.count('guest')).toBe(1);
  });
});

describe('one confirmation adds once', () => {
  it('a double click', async () => {
    const site = new ShopSite();
    const h = await black42(site);
    click(button(h, '101', 'confirm'));
    click(button(h, '101', 'confirm'));
    await flush(20);
    click(button(h, '101', 'confirm'));
    await flush(20);
    expect(site.ops('add')).toHaveLength(1);
    expect(site.store.count('guest')).toBe(1);
  });

  it('a price that changed is shown and confirmed again, by a click of its own and with a key of its own', async () => {
    const site = new ShopSite();
    const h = await black42(site);
    site.store.products[0].variants![1].price = 140;
    click(button(h, '101', 'confirm'));
    await flush(20);
    expect(says(h, '101')).toBe(W.changed);
    expect(text(card(h, '101').querySelector('.gp-choose .gp-price'))).toBe(total('$140.00'));
    // The second half of a double click confirms nothing.
    await press(h, '101', 'confirm');
    expect(site.ops('add')).toHaveLength(1);
    await pause(650);
    await press(h, '101', 'confirm');
    expect(site.store.count('guest')).toBe(1);
    const [a, b] = site.ops('add') as Array<{ key: string; quote: string }>;
    expect(a.key).not.toBe(b.key);
    expect(a.quote).not.toBe(b.quote);
  });

  it('sold out between the price and the confirmation', async () => {
    const site = new ShopSite();
    const h = await black42(site);
    site.store.products[0].variants![1].stock = 0;
    await press(h, '101', 'confirm');
    expect(says(h, '101')).toBe(W.unavailable);
    expect(site.store.count('guest')).toBe(0);
  });

  it('the answer was lost after the store wrote it: the store is asked, and nothing is sent twice', async () => {
    const site = new ShopSite();
    const h = await black42(site);
    site.way = (r, act) => { const a = act(); return r.op === 'add' ? null : a; };
    await press(h, '101', 'confirm');
    expect(says(h, '101')).toBe(W.checking);
    expect(off(button(h, '101', 'cancel'))).toBe(true);
    const [key] = Object.keys(JSON.parse(sessionStorage.getItem(KEPT)!));
    expect(JSON.parse(sessionStorage.getItem(KEPT)!)[key]).toEqual({ token: 't:guest:0', message: 'm1', product: '101', cart: `${location.origin}/cart`, at: expect.any(Number) });
    await pause(1100);
    expect(says(h, '101')).toBe(W.added);
    expect(site.ops('state')).toEqual([{ op: 'state', token: 't:guest:0', key }]);
    expect(site.ops('add')).toHaveLength(1);
    expect(site.store.count('guest')).toBe(1);
    expect(sessionStorage.getItem(KEPT)).toBeNull();
  });

  it('it never came to the store: said, and the next try has a key of its own, so the lost one adds nothing if it still arrives', async () => {
    const site = new ShopSite();
    const h = await black42(site);
    const late: Array<() => unknown> = [];
    site.way = (r, act) => { if (r.op !== 'add' || late.length) return act(); late.push(act); return null; };
    await press(h, '101', 'confirm');
    await pause(1100);
    expect(says(h, '101')).toBe(W.failed);
    expect(site.store.count('guest')).toBe(0);
    await press(h, '101', 'confirm');
    expect(says(h, '101')).toBe(W.added);
    const [mine] = site.ops('add') as Array<{ key: string }>;
    expect(late[0]()).toEqual({ ok: false, code: 'key_conflict' });
    expect((site.ops('add') as Array<{ key: string }>)[1].key).not.toBe(mine.key);
    expect(site.store.count('guest')).toBe(1);
  });

  it('one that waits on the way is not waited for beyond its time: its request is dropped, then asked about', async () => {
    const site = new ShopSite();
    const h = await black42(site);
    site.way = (r, act) => (r.op === 'add' ? new Promise(() => undefined) : act());
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      click(button(h, '101', 'confirm'));
      for (let i = 0; i < 20; i++) await Promise.resolve();
      const add = site.made.at(-1)!;
      expect(JSON.parse(String(add.body)).op).toBe('add');
      expect(add.signal!.aborted).toBe(false);
      vi.advanceTimersByTime(15_000);
      expect(add.signal!.aborted).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it.each([['the store never answers', null], ['it stays at work', { ok: true, state: 'pending', cart_url: `${location.origin}/cart` }]])('%s: nobody can tell, and the cart is there to look at', async (_what, state) => {
    const site = new ShopSite();
    const h = await black42(site);
    site.way = (r, act) => (r.op === 'add' ? null : r.op === 'state' ? state : act());
    await press(h, '101', 'confirm');
    await pause(7300);
    expect(says(h, '101')).toBe(W.unsure);
    expect(button(h, '101', 'cart').getAttribute('href')).toBe(`${location.origin}/cart`);
  }, 15_000);

  it.each([
    ['a page in place of an answer', { __raw: { status: 200, body: '<html>' } }],
    ['an error of the server\'s', { __raw: { status: 500, body: { ok: false, code: 'failed' } } }],
    ['the same key at work', { ok: false, code: 'busy' }],
  ])('%s is no answer either', async (_what, answer) => {
    const site = new ShopSite();
    const h = await black42(site);
    site.way = (r, act) => { const a = act(); return r.op === 'add' ? answer : a; };
    await press(h, '101', 'confirm');
    await pause(1100);
    expect(says(h, '101')).toBe(W.added);
    expect(site.store.count('guest')).toBe(1);
  });

  it('a store that cannot tell: never "added", and its cart to look at', async () => {
    const site = new ShopSite();
    const h = await black42(site);
    site.way = (r, act) => (r.op === 'add' ? null : r.op === 'state' ? { ok: true, state: 'unknown', cart_url: `${location.origin}/cart` } : act());
    await press(h, '101', 'confirm');
    await pause(1100);
    expect(says(h, '101')).toBe(W.unsure);
    expect(button(h, '101', 'cart').hidden).toBe(false);
  });

  it('an answer that says ok and not "added" is not believed', async () => {
    const site = new ShopSite();
    const h = await black42(site);
    site.way = (r, act) => (r.op === 'add' ? { ok: true } : act());
    await press(h, '101', 'confirm');
    expect(says(h, '101')).toBe(W.unsure);
    expect(button(h, '101', 'cart').hidden).toBe(false);
  });

  it('a page that was left meanwhile: the next one says what became of it', async () => {
    const site = new ShopSite();
    const h = await black42(site);
    site.way = (r, act) => { act(); return new Promise(() => undefined); };
    await press(h, '101', 'confirm');
    const kept = sessionStorage.getItem(KEPT)!;
    expect(kept).not.toMatch(/125|quote|authorization/);
    resetWindow();
    sessionStorage.setItem(KEPT, kept);
    site.way = (_r, act) => act();
    const again = await shown(site, site.rows);
    await pause(1100);
    expect(says(again, '101')).toBe(W.added);
    expect(site.ops('add')).toHaveLength(1);
    expect(site.store.count('guest')).toBe(1);
    expect(sessionStorage.getItem(KEPT)).toBeNull();
  });
});

describe('the page\'s own cart', () => {
  it('WooCommerce: its own events, with and without jQuery', async () => {
    const heard: string[] = [];
    document.body.addEventListener('wc-blocks_added_to_cart', () => heard.push('blocks'), { once: true });
    const jq = (el?: unknown) => ({ trigger(name: string) { if (el) heard.push(name); return this; } });
    win.jQuery = jq;
    const h = await black42(new ShopSite());
    expect(heard).toEqual([]);
    await press(h, '101', 'confirm');
    expect(heard).toEqual(['added_to_cart', 'wc_fragment_refresh', 'blocks']);
  });

  it('OpenCart: the piece the theme loads itself, from this site only', async () => {
    const site = new ShopSite();
    site.store.refresh = { kind: 'load', url: `${location.origin}/index.php?route=common/cart/info`, from: 'ul li', into: '#cart > ul' };
    const h = await shown(site, [message('m1', ['102'])], {
      api: (u, i) => (u.includes('common/cart/info') ? { raw: { ok: true, text: () => Promise.resolve('<div><ul><li>1 item<ul><li>Socks</li></ul></li></ul></div>') } } : site.api(u, i)),
    });
    const theirs = document.createElement('div');
    theirs.innerHTML = '<div id="cart"><ul><li>empty</li></ul></div>';
    document.body.appendChild(theirs);
    await press(h, '102', 'add');
    await pause(20);
    await press(h, '102', 'confirm');
    expect(theirs.innerHTML).toBe('<div id="cart"><ul><li>1 item<ul><li>Socks</li></ul></li></ul></div>');
    site.store.refresh = { kind: 'load', url: 'https://evil.example/', from: 'ul li', into: '#cart > ul' };
    const before = h.fetches.length;
    await press(h, '102', 'add');
    await pause(20);
    await press(h, '102', 'confirm');
    expect(h.fetches.slice(before).some((u) => u.includes('evil'))).toBe(false);
  });
});

it('nothing of it is written to the console', async () => {
  const said: unknown[] = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, level).mockImplementation((...a) => { said.push(...a); });
  const site = new ShopSite();
  const h = await black42(site);
  await press(h, '101', 'confirm');
  expect(site.store.count('guest')).toBe(1);
  expect(JSON.stringify(said)).not.toMatch(/125|t:guest|a\d+:101|wc-ajax/);
});

it('the line that says what happened is in the tree before its words come: a screen reader hears them', () => {
  const root = document.body.appendChild(document.createElement('div'));
  root.innerHTML = `<style>${readFileSync('public/widget/runtime-shop.css', 'utf8')}</style><div class="gs-shop"><div class="gp-fields"></div><p class="gp-say" role="status"></p></div>`;
  const shows = (css: string) => getComputedStyle(root.querySelector(css)!);
  expect(shows('.gp-say').display).not.toBe('none');
  expect(shows('.gp-say').visibility).not.toBe('hidden');
  expect(shows('.gp-say').position).toBe('absolute'); // No room while it is empty.
  expect(shows('.gp-fields').display).toBe('none');
  root.remove();
});
