/**
 * The coupon card, another language, and the product of the page
 * (docs/visitor-widget/P4.md §7.1), with the SHIPPED runtime.js,
 * runtime-shop.js, runtime-chat.js and loader.js.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatPackScript, readPack } from '../../../../scripts/build/widgetLocales.mjs';
import { chatPackOf } from '../../../../shared/visitorLanguagePack';
import { visitorLanguage } from '../../../../shared/visitorLanguages';
import { click, flush, key, resetWindow, typeInto, type Dict, type Harness } from '../coreFeaturesHarness';
import { button, card, choose, message, press, says, ShopSite, shopConfig, shown, TEMPLATES, W } from './shopHarness';

beforeEach(() => { resetWindow(); sessionStorage.clear(); localStorage.clear(); });
afterEach(() => { clipboard(undefined); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const clipboard = (value: unknown) => Object.defineProperty(navigator, 'clipboard', { configurable: true, value });
const coupon = (h: Harness) => h.q('.gp-coupon')!;
const copy = async (h: Harness) => { const b = h.q('[data-shop-do="copy"]')!; b.focus(); click(b); await flush(20); };
const said = (h: Harness) => coupon(h).querySelector('.gp-say')!.textContent;

describe('the coupon card', () => {
  for (const renderer of TEMPLATES) {
    it(`${renderer}: title, code, terms and end; copying reads the code again and says the workspace's own words`, async () => {
      const site = new ShopSite();
      const written: string[] = [];
      clipboard({ writeText: (t: string) => { written.push(t); return Promise.resolve(); } });
      site.coupon = { state: 'on', code: 'YALDA-20', title: 'یلدا', terms: 'خرید بالای ۵۰۰ هزار تومان', success: '', ends_at: '2026-12-31T20:29:00Z' };
      const h = await shown(site, [message('m1', [], true)], { renderer });
      expect(coupon(h).querySelector('.gp-name')!.textContent).toBe('یلدا');
      expect(coupon(h).querySelector('code')!.textContent).toBe('YALDA-20');
      expect(coupon(h).textContent).toContain('خرید بالای');
      expect(coupon(h).textContent).toContain('۱۴۰۵');
      expect(h.q<HTMLElement>('.gp-list')!.hidden).toBe(true);
      // The workspace changed the code since.
      site.coupon = { ...site.coupon, code: 'YALDA-30', success: 'در سبد خرید وارد کنید' };
      await copy(h);
      expect(written).toEqual(['YALDA-30']);
      expect(coupon(h).querySelector('code')!.textContent).toBe('YALDA-30');
      expect(said(h)).toBe('در سبد خرید وارد کنید');
      expect(site.paths('coupon').map((r) => r.body)).toEqual(Array(2).fill({ workspace_id: 'ws-test', conversation_id: 'c1', message_id: 'm1', language: 'fa' }));
    });
  }

  it('the click still counts where the browser takes the text later (ClipboardItem)', async () => {
    const texts: string[] = [];
    let asked = 0;
    vi.stubGlobal('ClipboardItem', class { constructor(readonly data: Record<string, Promise<Blob>>) {} });
    clipboard({
      write: ([item]: Array<{ data: Record<string, Promise<Blob>> }>) => { asked = site.paths('coupon').length; return item.data['text/plain'].then((b) => { texts.push(String(b.size)); }); },
      writeText: () => Promise.reject(new Error('not asked')),
    });
    const site = new ShopSite();
    const h = await shown(site, [message('m1', [], true)]);
    click(h.q('[data-shop-do="copy"]')!);
    // At once, in the click's own task: before the answer.
    expect(asked).toBe(2);
    expect(texts).toEqual([]);
    await flush(20);
    expect(texts).toEqual([String('YALDA-20'.length)]);
    expect(said(h)).toBe(W.copied);
  });

  it.each([['denied', { writeText: () => Promise.reject(new Error('NotAllowedError')) }], ['missing', undefined]])('a clipboard that is %s: the code stands selected, with the way to copy it', async (_what, value) => {
    clipboard(value);
    const h = await shown(new ShopSite(), [message('m1', [], true)]);
    await copy(h);
    const field = coupon(h).querySelector<HTMLInputElement>('input')!;
    expect(field.hidden).toBe(false);
    expect(field.readOnly).toBe(true);
    expect(h.shadow.activeElement).toBe(field);
    expect(field.value.slice(field.selectionStart!, field.selectionEnd!)).toBe('YALDA-20');
    expect(said(h)).toBe(W.select);
    expect(coupon(h).querySelector<HTMLElement>('code')!.hidden).toBe(true);
  });

  it('one that is good at another store names it, with no code', async () => {
    const site = new ShopSite();
    site.coupon = { state: 'elsewhere', store: 'b.example' };
    const h = await shown(site, [message('m1', [], true)]);
    expect(said(h)).toBe(W.elsewhere.replace('{store}', '\u2068b.example\u2069'));
    expect(h.q('[data-gs-shop]')!.textContent).not.toContain('YALDA');
  });

  it('one that ended between the card and the copy: no code, nothing copied', async () => {
    const written: string[] = [];
    clipboard({ writeText: (t: string) => { written.push(t); return Promise.resolve(); } });
    const site = new ShopSite();
    const h = await shown(site, [message('m1', [], true)]);
    site.coupon = { state: 'ended' };
    await copy(h);
    expect(written).toEqual([]);
    expect(said(h)).toBe(W.ended);
    expect([...coupon(h).children].filter((el) => !(el as HTMLElement).hidden)).toHaveLength(1);
    expect(h.shadow.activeElement).toBe(coupon(h).querySelector('.gp-say'));
  });

  it('a server that does not answer is no copy', async () => {
    const written: string[] = [];
    clipboard({ writeText: (t: string) => { written.push(t); return Promise.resolve(); } });
    const site = new ShopSite();
    const h = await shown(site, [message('m1', [], true)]);
    site.route = () => ({ status: 503, body: {} });
    await copy(h);
    expect(written).toEqual([]);
    expect(said(h)).toBe(W.failed);
  });
});

it('another language: the words at once, the prices and the coupon asked for in it, and what was chosen stays', async () => {
  const pack = readPack('de') as Parameters<typeof chatPackOf>[0] & Record<string, Record<string, string>>;
  const german = visitorLanguage('de')!;
  const configIn = (id: string): Dict => {
    const l = visitorLanguage(id)!;
    return {
      enabled: true, locale: id, availability: { state: 'online', labels: {} }, shop: shopConfig(id === 'de' ? { words: pack.shop } : {}),
      language: { id, dir: l.dir, intl: l.intl, options: ['fa', 'de'].map((x) => { const o = visitorLanguage(x)!; return { id: x, name: o.name, dir: o.dir }; }), packUrl: `https://cdn.test/widget/runtime-i18n-${id}.12345678.js`, styleUrl: 'https://cdn.test/widget/runtime-lang.12345678.css' },
    };
  };
  const site = new ShopSite();
  const h = await shown(site, [message('m1', ['101'], true)], {
    pack: () => chatPackScript('de', chatPackOf(pack, german)), config: { ...configIn('fa'), modules: { lang: 'https://cdn.test/widget/runtime-lang.12345678.js' } },
    api: (u, i) => (u.includes('/api/widget/config?') ? { body: configIn('de') } : site.api(u, i)),
  });
  await press(h, '101', 'add');
  await choose(h, '101', 'Color', 'black');
  const node = card(h, '101');
  h.runtime.__test.language!.pick('de');
  await flush(40);
  await new Promise((r) => setTimeout(r, 80));
  await flush(20);
  expect(card(h, '101')).toBe(node);
  expect(button(h, '101', 'cancel').textContent).toBe(pack.shop.cancel);
  expect(node.querySelectorAll('select')[1].options[0].textContent).toContain('Size');
  expect(node.querySelectorAll('select')[1].options[0].textContent).not.toBe(W.pick);
  expect(node.querySelector('select')!.value).toBe('black');
  expect(h.q<HTMLElement>('.gs-shop')!.dir).toBe('ltr');
  expect(h.q('[data-shop-do="copy"]')!.textContent).toBe(pack.shop.copy);
  expect(site.paths('products').map((r) => r.body.locale)).toEqual(['fa', 'de']);
  expect(site.paths('coupon').map((r) => r.body.language)).toEqual(['fa', 'de']);
  expect(says(h, '101')).toBe('');
});

describe('the product of the page', () => {
  const sent = async (page: Dict, parts: Dict | null = {}) => {
    const site = new ShopSite();
    const h = await shown(site, [message('m1', [])], { page, parts, chat: 'real', api: (u, i) => (u.includes('/history') ? { body: { conversation_id: 'c1', messages: site.rows } } : site.api(u, i)) });
    h.runtime.__test.setConnectionState('online');
    const box = h.q<HTMLTextAreaElement>('[data-msg-input]')!;
    typeInto(box, 'is it in stock?');
    key(box, 'Enter');
    await flush(30);
    const post = h.posts.filter((p) => p.url.endsWith('/api/widget/message'));
    expect(post).toHaveLength(1);
    resetWindow();
    return post[0].body.page_context as Dict;
  };
  it('goes with a message as a hint, only as the page was, and only where cards are on', async () => {
    expect((await sent({ product: '42' })).product_id).toBe('42');
    // The page went on to another one without a load.
    expect(await sent({ product: '42', page: '/another' })).not.toHaveProperty('product_id');
    expect(await sent({ product: '42x' })).not.toHaveProperty('product_id');
    expect(await sent({ product: null })).not.toHaveProperty('product_id');
    expect(await sent({ product: '42' }, { products: false })).not.toHaveProperty('product_id');
    expect(await sent({ product: '42' }, null)).not.toHaveProperty('product_id');
  });
});
