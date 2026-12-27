/**
 * The shipped widget with cards in its thread (docs/visitor-widget/P4.md
 * §7.1) in jsdom: the card routes of the server in memory, and the page's own
 * store (standInStore.ts) behind the address on the script tag.
 */
import { SHOP_WORDS } from '../../../../shared/widgetShopWords';
import type { CartRequest, ShopCouponAnswer, ShopProductCard } from '../../../../shared/widgetShop';
import { boot, click, flush, type ApiAnswer, type BootOptions, type Dict, type Harness } from '../coreFeaturesHarness';
import { StandInStore } from './standInStore';

export const W = SHOP_WORDS.fa;
export const TEMPLATES = ['default', 't1', 't2'] as const;
export const CART = '/?wc-ajax=webyar_cart';
export const KEPT = 'gs:cart:ws-test';
const CONNECTION = '11111111-1111-4111-8111-111111111111';
export const COUPON = '22222222-2222-4222-8222-222222222222';
export const usd = (n: number) => ({ amount: String(n), currency: 'USD', text: `$${n}` });

/** A message of the AI's that names these products, and a coupon. */
export const message = (id: string, products: string[], coupon = false, over: Dict = {}): Dict => ({
  id, sender: 'ai', sender_type: 'ai', body: `text of ${id}`, created_at: '2026-12-20T10:00:00Z', ...over,
  metadata: {
    shop: {
      v: 1, ...(products.length ? { products: { connection_id: CONNECTION, items: products.map((p) => ({ id: p, name: `P${p}` })) } } : {}),
      ...(coupon ? { coupon: { id: COUPON } } : {}),
    },
  },
});

export class ShopSite {
  readonly store = new StandInStore(location.origin);
  /** What POST /shop/products says, by product. */
  cards: Record<string, ShopProductCard> = Object.fromEntries(this.store.products.map((p) => [p.id, {
    id: p.id, name: p.name, image: null, url: p.url, price: usd(p.price), stock: 'in_stock' as const, ...(p.variants ? { from: true as const } : {}),
  }]));
  cart = true;
  coupon: ShopCouponAnswer = { state: 'on', code: 'YALDA-20', title: 'Winter', terms: 'Once each.', success: '', ends_at: null };
  /** Answers a card route itself. */
  route: (path: string, body: Dict) => ApiAnswer | Promise<ApiAnswer> | undefined = () => undefined;
  /** What becomes of one answer of the store on its way: null = lost. */
  way: (request: CartRequest, act: () => unknown) => unknown = (_r, act) => act();
  session = 'guest';
  readonly routes: Array<{ path: string; body: Dict }> = [];
  /** Requests to the store, with how they were made. */
  readonly made: RequestInit[] = [];
  private keys = 0;

  api = (url: string, init?: RequestInit): ApiAnswer | Promise<ApiAnswer> | undefined => {
    if (url.includes('/api/widget/shop/')) {
      const path = url.split('/api/widget/shop/')[1];
      const body = JSON.parse(String(init!.body)) as Dict;
      this.routes.push({ path, body });
      const own = this.route(path, body);
      if (own) return own;
      if (path === 'products') return { body: { products: this.named(String(body.message_id)).filter((id) => this.cards[id]).map((id) => this.cards[id]), cart: this.cart } };
      if (path === 'coupon') return { body: this.coupon };
      if (path === 'cart/authorize') return { body: { authorization: `a${++this.keys}:${body.product_id}`, expires_at: 'x' } };
    }
    if (url === location.origin + CART) {
      this.made.push(init!);
      const request = JSON.parse(String(init!.body)) as CartRequest;
      return Promise.resolve(this.way(request, () => this.store.answer(this.session, request))).then((a) => {
        if (a === null) throw new Error('the connection was lost');
        return (a as { __raw?: ApiAnswer }).__raw ?? { body: a };
      });
    }
    return undefined;
  };
  rows: Dict[] = [];
  private named(id: string): string[] {
    const meta = this.rows.find((m) => m.id === id)?.metadata as { shop: { products?: { items: Array<{ id: string }> } } } | undefined;
    return meta?.shop.products?.items.map((i) => i.id) ?? [];
  }
  paths = (path: string) => this.routes.filter((r) => r.path === path);
  ops = (op: CartRequest['op']) => this.store.asked.filter((r) => r.op === op);
}

export const settle = async (h: Harness, event = 'load') => {
  await flush(12);
  h.shadow.querySelectorAll('link[data-gs-shops]').forEach((l) => l.dispatchEvent(new Event(event)));
  await flush(20);
};
export const shopConfig = (over: Dict = {}): Dict => ({ products: true, cart: true, coupons: true, words: W, styleUrl: 'https://cdn.test/widget/runtime-shop.abc.css', ...over });

/** `parts`: what config.shop has, null for none; `sheet`: how the stylesheet's requests answer. */
export interface ShopBoot extends BootOptions { parts?: Dict | null; page?: Dict; sheet?: 'load' | 'error' }
/** The thread `rows` on screen. */
export async function shown(site: ShopSite, rows: Dict[], opts: ShopBoot = {}): Promise<Harness> {
  site.rows = rows;
  const { parts, page, sheet, ...rest } = opts;
  const h = boot({
    conversations: [{ id: 'c1' }], history: { c1: rows }, api: site.api, ...rest,
    config: { ...(parts === null ? {} : { shop: shopConfig(parts) }), _store: { cart: location.origin + CART, product: null, page: location.pathname, ...page }, ...rest.config },
  });
  await flush(20);
  h.runtime.setTab('chat');
  h.runtime.__test.openConversation('c1');
  await settle(h, sheet);
  if (sheet === 'error') await settle(h, sheet); // its canonical name too
  return h;
}
export const card = (h: Harness, id: string) => h.q(`[data-shop-product="${id}"]`)!;
export const button = (h: Harness, id: string, what: string) => card(h, id).querySelector<HTMLElement>(`[data-shop-do="${what}"]`)!;
export const says = (h: Harness, id: string) => card(h, id).querySelector('.gp-say')!.textContent;
export const press = async (h: Harness, id: string, what: string) => { click(button(h, id, what)); await flush(20); };
/** Past the pause after a change, and what it asks. */
export const pause = async (ms = 330) => { await new Promise((r) => setTimeout(r, ms)); await flush(20); };
export async function choose(h: Harness, id: string, option: string, value: string) {
  const select = [...card(h, id).querySelectorAll<HTMLSelectElement>('select')].find((s) => s.labels![0].textContent === option)!;
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
  await pause();
}
