/**
 * A stand-in for a store's own plugin (docs/visitor-widget/P4.md §5): the cart
 * protocol over a catalog and carts in memory, for the widget's tests
 * (shopCart.test.ts in jsdom, e2e/shopFullStack.spec.ts behind a real HTTP
 * server). It decides as the contract says the stores do; the two real stores
 * are proved by plugins/<store>/tests/integration.
 */
import { randomUUID } from 'node:crypto';
import type { CartAnswers, CartChoice, CartOption, CartPrice, CartProduct, CartQuote, CartRefusal, CartRefresh, CartRequest } from '../../../../shared/widgetShop';

type Answer = CartAnswers[keyof CartAnswers];
export interface Variant { values: Record<string, string>; price: number; stock: number }
export interface StoreProduct {
  id: string;
  name: string;
  url: string;
  options: CartOption[];
  /** A product with options that make its variations; else one price and stock. */
  variants?: Variant[];
  price: number;
  stock: number;
  minimum?: number;
  maximum?: number;
  step?: number;
  /** One per order. */
  single?: boolean;
  /** What `open` refuses it with, and any other question about it. */
  refuse?: 'unsupported_product' | 'price_hidden' | 'product_not_found';
}
export interface CartLine { product: string; options: CartChoice; quantity: number }

const values = (names: string[]) => names.map((name) => ({ id: name.toLowerCase(), name, price_delta: null, available: true }));

/** A shoe whose white one is not made in 42, and whose black 43 is sold out; a plain product; one sold by threes; one with extras. */
export function demoCatalog(origin: string): StoreProduct[] {
  const shoe = (color: string, size: string, price: number, stock: number): Variant => ({ values: { color, size }, price, stock });
  const at = (id: string) => `${origin}/product/${id}`;
  return [
    {
      id: '101', name: 'Runner', url: at('101'), price: 120, stock: 9,
      options: [
        { id: 'color', name: 'Color', type: 'choice', required: true, values: values(['Black', 'White']) },
        { id: 'size', name: 'Size', type: 'choice', required: true, values: values(['41', '42', '43']) },
      ],
      variants: [shoe('black', '41', 120, 5), shoe('black', '42', 125, 2), shoe('black', '43', 120, 0), shoe('white', '41', 130, 5), shoe('white', '43', 130, 5)],
    },
    { id: '102', name: 'Socks', url: at('102'), price: 9, stock: 50, options: [] },
    { id: '103', name: 'Laces', url: at('103'), price: 2, stock: 50, minimum: 3, maximum: 5, options: [] },
    {
      id: '104', name: 'Gift box', url: at('104'), price: 20, stock: 50,
      options: [
        { id: '11', name: 'Extras', type: 'choices', required: true, values: [{ id: 'a', name: 'Card', price_delta: '+$1', available: true }, { id: 'b', name: 'Ribbon', price_delta: null, available: true }, { id: 'c', name: 'Bag', price_delta: null, available: false }] },
        { id: '12', name: 'Engraving', type: 'text', required: false, values: [], max_length: 12 },
      ],
    },
    { id: '105', name: 'Ticket', url: at('105'), price: 40, stock: 5, options: [], refuse: 'unsupported_product' },
    { id: '107', name: 'Bolts', url: at('107'), price: 1, stock: 10, minimum: 3, step: 3, options: [] },
    { id: '108', name: 'Course', url: at('108'), price: 90, stock: 50, maximum: 1, single: true, options: [] },
    { id: '106', name: 'Wholesale', url: at('106'), price: 40, stock: 5, options: [], refuse: 'price_hidden' },
  ];
}

export class StandInStore {
  products: StoreProduct[];
  /** A visitor's cart, by the store's own session. */
  readonly carts = new Map<string, CartLine[]>();
  /** Every request, as it came. */
  readonly asked: CartRequest[] = [];
  readonly ledger = new Map<string, { quote: string; answer: Answer | null }>();
  /** Keys asked about before an `add` came with them: they add nothing any more. */
  readonly withdrawn = new Set<string>();
  private readonly quotes = new Map<string, { session: string; product: string; options: CartChoice; quantity: number; unit: number }>();
  /** The login of a session: another one ends the tokens before it. */
  readonly logins = new Map<string, number>();
  /** The plugin's own switch. */
  on = true;
  /** Whether it takes an authorization for this product: the test's own check. */
  authorizes: (authorization: string, product: string) => boolean = (authorization) => authorization !== '';
  refresh: CartRefresh = { kind: 'woocommerce' };

  constructor(readonly origin: string, readonly currency = 'USD', readonly money: (n: number) => string = (n) => `$${n.toFixed(2)}`) {
    this.products = demoCatalog(origin);
  }

  cart(session: string): CartLine[] { return this.carts.get(session) ?? []; }
  count(session: string): number { return this.cart(session).reduce((sum, line) => sum + line.quantity, 0); }
  private price(n: number): CartPrice { return { amount: String(n), currency: this.currency, formatted: this.money(n) }; }
  private token(session: string): string { return `t:${session}:${this.logins.get(session) ?? 0}`; }
  private find(id: string): StoreProduct | null { return this.products.find((p) => p.id === id) ?? null; }

  private product(p: StoreProduct): CartProduct {
    return {
      id: p.id, name: p.name, image: null, url: p.url, options: p.options,
      combinations: p.variants ? p.variants.map((v) => ({ values: v.values, available: v.stock > 0 })) : null,
      minimum: p.minimum ?? 1, maximum: p.maximum ?? null, step: p.step ?? 1, price: p.variants ? null : this.price(p.price),
    };
  }
  private quote(session: string, p: StoreProduct, options: CartChoice, quantity: number): CartAnswers['quote'] {
    const no = (code: CartRefusal['code'], more: Partial<CartRefusal> = {}): CartRefusal => ({ ok: false, code, ...more });
    if (p.refuse) return no(p.refuse);
    for (const option of p.options) {
      const given = options[option.id];
      if (option.required && !given?.length) return no('options_required');
      if (given && option.type !== 'text' && [given].flat().some((v) => !option.values.some((x) => x.id === v && x.available))) return no('options_invalid');
    }
    let { price, stock } = p;
    if (p.variants) {
      const variant = p.variants.find((v) => Object.entries(v.values).every(([k, value]) => options[k] === value));
      if (!variant) return no('combination_unavailable');
      ({ price, stock } = variant);
    }
    if ([options['11']].flat().includes('a')) price += 1;
    if (p.single && this.cart(session).some((line) => line.product === p.id)) return no('already_in_cart', { cart_url: `${this.origin}/cart` });
    const bounds = { minimum: p.minimum ?? 1, step: p.step ?? 1 };
    if (quantity < bounds.minimum || quantity > (p.maximum ?? 9999) || (quantity - bounds.minimum) % bounds.step) return no('quantity_invalid', { ...bounds, ...(p.maximum ? { maximum: p.maximum } : {}) });
    if (stock <= 0) return no('out_of_stock');
    if (quantity > stock) return no('quantity_invalid', { ...bounds, maximum: stock });
    const id = `q:${randomUUID()}`;
    this.quotes.set(id, { session, product: p.id, options, quantity, unit: price });
    return {
      ok: true, quote: id, quantity, unit_price: this.price(price), total: this.price(price * quantity), stock: 'in_stock', left: stock <= 3 ? stock : null,
      selection: Object.entries(options).map(([name, value]) => ({ name, value: [value].flat().join(', ') })),
    };
  }

  /** One request of `session`'s browser. */
  answer(session: string, request: CartRequest): Answer {
    this.asked.push(request);
    const no = (code: CartRefusal['code']): CartRefusal => ({ ok: false, code });
    if (request.op === 'state') {
      if (request.token !== this.token(session)) return no('session_changed');
      const known = this.ledger.get(`${session}|${request.key}`);
      if (!known) { this.withdrawn.add(`${session}|${request.key}`); return { ok: true, state: 'none' }; }
      return known.answer?.ok ? { ...(known.answer as Extract<CartAnswers['add'], { ok: true }>), state: 'done' } as Answer : { ok: true, state: 'pending', cart_url: `${this.origin}/cart` };
    }
    const quoted = request.op === 'add' ? this.quotes.get(request.quote) : null;
    const id = request.op === 'add' ? quoted?.product ?? '' : request.product_id;
    if (!this.on || !this.authorizes(request.authorization, id)) return no('not_allowed');
    if (request.op !== 'open' && request.token !== this.token(session)) return no('session_changed');
    const p = this.find(id);
    if (request.op === 'open') {
      if (!p) return no('product_not_found');
      return p.refuse ? no(p.refuse) : { ok: true, token: this.token(session), product: this.product(p), cart_url: `${this.origin}/cart` };
    }
    if (!p) return no('product_not_found');
    if (request.op === 'quote') return this.quote(session, p, request.options, request.quantity);
    if (!quoted || quoted.session !== session) return no('expired');
    const at = `${session}|${request.key}`;
    const known = this.ledger.get(at);
    if (this.withdrawn.has(at)) return no('key_conflict');
    if (known) return known.quote !== request.quote ? no('key_conflict') : known.answer ?? no('busy');
    const now = this.quote(session, p, quoted.options, quoted.quantity);
    if (!now.ok) return now;
    if ((now as CartQuote).unit_price.amount !== String(quoted.unit)) return { ok: false, code: 'price_changed', quote: now as CartQuote };
    this.carts.set(session, [...this.cart(session), { product: p.id, options: quoted.options, quantity: quoted.quantity }]);
    const answer: Answer = { ok: true, added: true, cart_quantity: this.count(session), cart_url: `${this.origin}/cart`, refresh: this.refresh };
    this.ledger.set(at, { quote: request.quote, answer });
    return answer;
  }
}
