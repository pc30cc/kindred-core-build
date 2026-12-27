/**
 * Shopping inside the chat (docs/visitor-widget/P4.md): what a message, the
 * server, the widget and the two store plugins say to each other about
 * product cards, the cart and coupons.
 *
 * A message only NAMES things (`metadata.shop`): which products, which coupon.
 * Prices, stock, links and a coupon's code are read when they are looked at,
 * so that history never holds an old price or a code that has ended. The
 * store alone decides what a combination costs and whether there is any.
 *
 * Pure: no I/O, no Node or browser API.
 */
import { WIDGET_CART_KEY, WIDGET_COUPONS_KEY, WIDGET_PRODUCT_CARDS_KEY } from './visitorWidgetPlanKeys.js';

/** The connector capability: the store's own plugin answers the cart protocol, and its owner turned it on there. */
export const SHOP_CART_CAPABILITY = 'cart.v1';

/** Before migration 451: a save of a switch or a coupon answers 409 with it. */
export const SHOP_MIGRATION_REQUIRED = { error: 'shop_migration_required' } as const;

/** Each part's column of widget_settings (migration 451) and its plan key. */
export const SHOP_SWITCHES = {
  products: { column: 'shop_cards_enabled', planKey: WIDGET_PRODUCT_CARDS_KEY },
  cart: { column: 'shop_cart_enabled', planKey: WIDGET_CART_KEY },
  coupons: { column: 'shop_coupons_enabled', planKey: WIDGET_COUPONS_KEY },
} as const;
export type ShopPart = keyof typeof SHOP_SWITCHES;
export type ShopParts = Readonly<Record<ShopPart, boolean>>;
export const SHOP_PARTS_OFF: ShopParts = { products: false, cart: false, coupons: false };

/**
 * What of it is on: the plan gives it AND the workspace turned it on. The
 * cart is a button of a product card, so it is nothing without the cards.
 */
export function shopParts(features: Readonly<Record<string, boolean>> | null | undefined, settings: Readonly<Record<string, unknown>> | null | undefined): ShopParts {
  const on = (part: ShopPart) => features?.[SHOP_SWITCHES[part].planKey] === true && settings?.[SHOP_SWITCHES[part].column] === true;
  const products = on('products');
  return { products, cart: products && on('cart'), coupons: on('coupons') };
}

export const SHOP_LIMITS = {
  /** Products of one message. */
  products: 5,
  productName: 120,
  url: 1000,
  /** A price as the store writes it. */
  priceText: 40,
  /** Coupons of a workspace. */
  coupons: 50,
  couponCode: 50,
  couponTitle: 80,
  couponTerms: 500,
  couponSuccess: 160,
  /** How long an authorization of the cart may be used, in seconds; the store allows its clock cartClockSkewSeconds more. */
  authorizationSeconds: 120,
  cartClockSkewSeconds: 120,
  /** A quote's life at the store. */
  quoteSeconds: 600,
  /** How long the store remembers an `add` key. */
  cartKeyHours: 24,
  quantity: 9999,
  cartOptions: 20,
  cartOptionValues: 200,
  cartCombinations: 100,
  cartText: 500,
} as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A product's id at a WooCommerce or OpenCart store. */
export const SHOP_PRODUCT_ID = /^[1-9]\d{0,18}$/;

const record = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const uuid = (v: unknown): string | null => (typeof v === 'string' && UUID.test(v.toLowerCase()) ? v.toLowerCase() : null);
/** One line of text without control or direction characters, cut to `max` characters as a person counts them. */
function line(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  const text = v.slice(0, max * 8).replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').replace(/[\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : text;
}

// ─── What a message names ─────────────────────────────────────────────────

/** The key of conversation_messages.metadata. Beside any `kind`; only the server writes it. */
export const SHOP_META_KEY = 'shop';

export interface ShopProductRef { id: string; name: string }
export interface ShopMeta {
  v: 1;
  products?: { connection_id: string; items: ShopProductRef[] };
  coupon?: { id: string };
}

/** The metadata of these products and this coupon, or null when nothing is left to name. */
export function shopMeta(input: { connectionId?: string | null; products?: ReadonlyArray<{ id: unknown; name: unknown }>; couponId?: string | null }): ShopMeta | null {
  const connection = uuid(input.connectionId);
  const items: ShopProductRef[] = [];
  for (const product of connection ? input.products ?? [] : []) {
    const id = String(product.id ?? '');
    const name = line(product.name, SHOP_LIMITS.productName);
    if (!SHOP_PRODUCT_ID.test(id) || !name || items.some((item) => item.id === id)) continue;
    if (items.push({ id, name }) === SHOP_LIMITS.products) break;
  }
  const coupon = uuid(input.couponId);
  if (!items.length && !coupon) return null;
  return { v: 1, ...(items.length ? { products: { connection_id: connection!, items } } : {}), ...(coupon ? { coupon: { id: coupon } } : {}) };
}

/** `metadata.shop` as stored, checked again; null for a message that names nothing. */
export function readShopMeta(metadata: unknown): ShopMeta | null {
  const shop = record(record(metadata)?.[SHOP_META_KEY]);
  if (!shop || shop.v !== 1) return null;
  const products = record(shop.products);
  return shopMeta({
    connectionId: uuid(products?.connection_id),
    products: Array.isArray(products?.items) ? products.items.slice(0, SHOP_LIMITS.products).flatMap((item) => (record(item) ? [record(item) as { id: unknown; name: unknown }] : [])) : [],
    couponId: uuid(record(shop.coupon)?.id),
  });
}

// ─── A product as it is now ───────────────────────────────────────────────

export type ShopStock = 'in_stock' | 'out_of_stock' | 'backorder';

/** A price of the store. */
export interface ShopPrice {
  /** A plain decimal string in `currency`: never converted, never rounded. */
  amount: string;
  currency: string;
  /** What is shown: the store's own writing where it gives one (OpenCart), else shopPriceText in the visitor's language. */
  text: string;
}

/** POST /api/widget/shop/products. What the workspace lets nobody read is left out, never sent and hidden. */
export interface ShopProductCard {
  id: string;
  name: string;
  /** https; null shows the neutral picture. */
  image: string | null;
  /** The product's page at the store it is of (safeStoreUrl); null when it has none. */
  url: string | null;
  price?: ShopPrice;
  /** The regular price, only beside a lower `price` of the same answer. */
  was?: ShopPrice;
  /** `price` is the lowest of several. */
  from?: true;
  /** The store shows prices to signed-in customers only; there is no price then. */
  priceHidden?: true;
  stock?: ShopStock;
}
export interface ShopProductsAnswer {
  products: ShopProductCard[];
  /** Whether the cart may be tried from this page now: the plan, the workspace, the store's plugin and its switch. */
  cart: boolean;
}

const LOOPBACK = /^(?:localhost|127\.0\.0\.1|\[::1\])$/;

/**
 * A link of the store on the store's own origin, or null: https, no
 * credentials, nothing a browser reads otherwise than we do. An http link of
 * an https store is asked for over https. (A loopback store, which only a test
 * has, may stay http.)
 */
export function safeStoreUrl(raw: unknown, storeOrigin: string | null | undefined): string | null {
  if (typeof raw !== 'string' || !storeOrigin || raw.length > SHOP_LIMITS.url || /[\s\\\p{Cc}]/u.test(raw)) return null;
  try {
    const store = new URL(storeOrigin);
    const url = new URL(raw);
    if (url.username || url.password) return null;
    if (url.protocol === 'http:' && store.protocol === 'https:' && !url.port) url.protocol = 'https:';
    if (url.origin !== store.origin) return null;
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.test(url.hostname))) return null;
    return url.href.length <= SHOP_LIMITS.url ? url.href : null;
  } catch {
    return null;
  }
}

/** Compares two plain decimal strings: < 0, 0, > 0; null when one is none. */
export function compareAmounts(a: string, b: string): number | null {
  const parts = (v: string) => /^(\d{1,30})(?:\.(\d{1,12}))?$/.exec(v);
  const [x, y] = [parts(a), parts(b)];
  if (!x || !y) return null;
  const whole = (m: RegExpExecArray) => BigInt(m[1] + (m[2] ?? '').padEnd(12, '0'));
  const [left, right] = [whole(x), whole(y)];
  return left === right ? 0 : left < right ? -1 : 1;
}

/** The units Iranian WooCommerce stores name that are no ISO currency, and the Rial. */
const IRANIAN_UNITS: Readonly<Record<string, readonly [fa: string, latin: string]>> = {
  IRR: ['ریال', 'Rial'], RIAL: ['ریال', 'Rial'], RLS: ['ریال', 'Rial'],
  IRT: ['تومان', 'Toman'], TMN: ['تومان', 'Toman'], TOM: ['تومان', 'Toman'], TOMAN: ['تومان', 'Toman'],
  IRHR: ['هزار ریال', 'thousand Rial'], IRHT: ['هزار تومان', 'thousand Toman'],
};

/**
 * A store's amount in the visitor's language: its digits and separators, the
 * store's own unit (Toman stays Toman, Rial stays Rial), nothing converted and
 * no decimal lost.
 */
export function shopPriceText(amount: string, currency: string, locale: string): string {
  const parts = /^(\d{1,30})(?:\.(\d{1,12}))?$/.exec(amount);
  if (!parts) return '';
  const unit = currency.trim().toUpperCase();
  const decimals = (parts[2] ?? '').replace(/0+$/, '').length;
  const value = amount as unknown as number; // Intl reads a decimal string exactly.
  const iranian = Object.prototype.hasOwnProperty.call(IRANIAN_UNITS, unit) ? IRANIAN_UNITS[unit] : null;
  if (iranian) return `${new Intl.NumberFormat(locale, { maximumFractionDigits: decimals }).format(value)} ${iranian[/^fa\b/i.test(locale) ? 0 : 1]}`;
  try {
    const digits = new Intl.NumberFormat(locale, { style: 'currency', currency: unit }).resolvedOptions().minimumFractionDigits ?? 0;
    return new Intl.NumberFormat(locale, { style: 'currency', currency: unit, minimumFractionDigits: digits, maximumFractionDigits: Math.max(digits, decimals) }).format(value);
  } catch {
    return `${new Intl.NumberFormat(locale, { maximumFractionDigits: decimals }).format(value)} ${line(currency, 10)}`.trim();
  }
}

/** The regular price is worth saying only when it is of the same currency and really higher. */
export const isDiscount = (price: ShopPrice, regular: ShopPrice | null | undefined): boolean =>
  !!regular && regular.currency === price.currency && (compareAmounts(price.amount, regular.amount) ?? 0) < 0;

// ─── The cart, between the widget and the store's own plugin ──────────────
// Same-origin POSTs of the visitor's browser to the store. Web Yar is in none
// of them; the plugin holds the same shapes (P4.md §5).

export const CART_OPS = ['open', 'quote', 'add', 'state'] as const;
export type CartOp = (typeof CART_OPS)[number];

export const CART_CODES = [
  'options_required', 'options_invalid', 'combination_unavailable', 'out_of_stock', 'quantity_invalid', 'already_in_cart', 'price_hidden', 'price_changed',
  'unsupported_product', 'product_not_found', 'session_changed', 'not_allowed', 'expired', 'busy', 'key_conflict', 'invalid_request', 'failed',
] as const;
export type CartCode = (typeof CART_CODES)[number];

/** Always the store's own words for its money: plain text, no markup. */
export interface CartPrice { amount: string; currency: string; formatted: string }

export interface CartOptionValue {
  id: string;
  name: string;
  /** What it adds, as the store writes it ("+$5.00"); null when it adds nothing or prices are hidden. */
  price_delta: string | null;
  /** False: the store does not sell it now, whatever else is chosen. */
  available: boolean;
}
export interface CartOption {
  id: string;
  name: string;
  type: 'choice' | 'choices' | 'text';
  required: boolean;
  values: CartOptionValue[];
  /** `text` only. */
  max_length?: number;
}
/** One variation of a WooCommerce product: a value per option, null = any of them. */
export interface CartCombination { values: Record<string, string | null>; available: boolean }

export interface CartProduct {
  id: string;
  name: string;
  image: string | null;
  url: string;
  options: CartOption[];
  /** Every variation, when there are at most SHOP_LIMITS.cartCombinations; null = only a quote can tell. */
  combinations: CartCombination[] | null;
  minimum: number;
  maximum: number | null;
  /** The store sells `minimum`, `minimum + step`, …; 1 = any number from the minimum on. */
  step: number;
  /** The visitor's own price before a choice; null when it depends on the choice or is hidden. */
  price: CartPrice | null;
}

/** An option's id → the chosen value's id, several for `choices`, the words for `text`. */
export type CartChoice = Record<string, string | string[]>;

export interface CartQuote {
  /** Made and signed by the store: what `add` sends back. The price in it is the store's, never the browser's. */
  quote: string;
  selection: Array<{ name: string; value: string }>;
  quantity: number;
  unit_price: CartPrice;
  total: CartPrice;
  stock: ShopStock;
  /** How many are left, only where the shop itself says so. */
  left: number | null;
}

export type CartRequest =
  | { op: 'open'; authorization: string; product_id: string }
  | { op: 'quote'; authorization: string; token: string; product_id: string; options: CartChoice; quantity: number }
  | { op: 'add'; authorization: string; token: string; quote: string; key: string }
  | { op: 'state'; token: string; key: string };

/** How the page's own cart shows the change: WooCommerce's events, or a piece of the page OpenCart loads again. */
export type CartRefresh = { kind: 'woocommerce' } | { kind: 'load'; url: string; from: string; into: string };
export interface CartDone { cart_quantity: number; cart_url: string; refresh: CartRefresh }

export type CartRefusal = { ok: false; code: CartCode } & { product?: CartProduct; quote?: CartQuote; minimum?: number; maximum?: number; step?: number; cart_url?: string };
export type CartAnswers = {
  /** `cart_url`: where the visitor looks when nobody can tell what became of an `add`. */
  open: { ok: true; token: string; product: CartProduct; cart_url: string } | CartRefusal;
  quote: ({ ok: true } & CartQuote) | CartRefusal;
  add: ({ ok: true; added: true } & CartDone) | CartRefusal;
  /**
   * `none` is final: the store withdrew the key, and an `add` that still comes with it is refused (`key_conflict`).
   * `unknown`: written or not cannot be told apart any more; the visitor looks at the cart. Nothing is ever added by asking.
   */
  state: ({ ok: true; state: 'done' } & CartDone) | { ok: true; state: 'none' } | { ok: true; state: 'pending' | 'unknown'; cart_url: string } | CartRefusal;
};

/** What the server signs for the store's plugin (server/services/commerce/cartAuthorization.ts). No visitor in it. */
export interface CartAuthorizationPayload {
  v: 1;
  /** The installation the secret is of, and the connection. */
  iid: string;
  cid: string;
  /** The store in the installation: OpenCart's store id; '' for WooCommerce. */
  st: string;
  /** The store's origin. */
  org: string;
  pid: string;
  iat: number;
  exp: number;
  /** 16 random bytes, hex. */
  n: string;
}

// ─── Coupons ──────────────────────────────────────────────────────────────

export type CouponState = 'on' | 'off' | 'scheduled' | 'ended';

/** A coupon as the workspace wrote it (workspace_coupons, migration 451). */
export interface WorkspaceCoupon {
  id: string;
  code: string;
  title: string;
  terms: string;
  /** What the visitor reads after copying; '' = the widget's own word. */
  success: string;
  /** Offered only on this store's pages; null = wherever the widget is. */
  store_origin: string | null;
  starts_at: string | null;
  ends_at: string | null;
  enabled: boolean;
  /** Goes up with every save: what an editor names in its save. */
  version: number;
}
export type CouponInput = Omit<WorkspaceCoupon, 'id' | 'version'>;

/** POST /api/widget/shop/coupon. */
export type ShopCouponAnswer =
  | { state: 'on'; code: string; title: string; terms: string; success: string; ends_at: string | null }
  /** It is on, and only at the store of this address. */
  | { state: 'elsewhere'; store: string }
  | { state: 'ended' };

/** Letters, digits and what shops put between them: no space, no markup. */
export const COUPON_CODE = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}._%+#-]{0,49}$/u;

export function couponState(coupon: Pick<WorkspaceCoupon, 'enabled' | 'starts_at' | 'ends_at'>, now: number): CouponState {
  if (!coupon.enabled) return 'off';
  // A date that cannot be read never opens an offer.
  if (coupon.ends_at !== null && !(now < Date.parse(coupon.ends_at))) return 'ended';
  if (coupon.starts_at !== null && !(now >= Date.parse(coupon.starts_at))) return 'scheduled';
  return 'on';
}

export type CouponProblem = 'required' | 'too_long' | 'invalid' | 'dates_order';

/** A coupon as it may be saved, or the first field that is wrong and why. */
export function cleanCouponInput(input: unknown): { ok: true; value: CouponInput } | { ok: false; field: keyof CouponInput; problem: CouponProblem } {
  const raw = record(input) ?? {};
  const text = (field: 'title' | 'terms' | 'success', max: number, required: boolean) => {
    if (typeof raw[field] !== 'string') return required ? { field, problem: 'required' as const } : '';
    if ((raw[field] as string).length > max * 8) return { field, problem: 'too_long' as const };
    const clean = (raw[field] as string).normalize('NFC').replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(/[^\P{Cc}\n]|[\u202a-\u202e\u2066-\u2069]/gu, '').replace(field === 'terms' ? /[^\S\n]+/g : /\s+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    if (!clean && required) return { field, problem: 'required' as const };
    return [...clean].length > max ? { field, problem: 'too_long' as const } : clean;
  };
  const code = typeof raw.code === 'string' ? raw.code.slice(0, 200).normalize('NFC').trim() : '';
  if (!code) return { ok: false, field: 'code', problem: 'required' };
  if ([...code].length > SHOP_LIMITS.couponCode) return { ok: false, field: 'code', problem: 'too_long' };
  if (!COUPON_CODE.test(code)) return { ok: false, field: 'code', problem: 'invalid' };
  const [title, terms, success] = [text('title', SHOP_LIMITS.couponTitle, true), text('terms', SHOP_LIMITS.couponTerms, false), text('success', SHOP_LIMITS.couponSuccess, false)];
  for (const v of [title, terms, success]) if (typeof v !== 'string') return { ok: false, ...v };
  const dates: Record<'starts_at' | 'ends_at', string | null> = { starts_at: null, ends_at: null };
  for (const field of ['starts_at', 'ends_at'] as const) {
    const value = raw[field];
    if (value === null || value === undefined || value === '') continue;
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) || Number.isNaN(Date.parse(value))) return { ok: false, field, problem: 'invalid' };
    dates[field] = new Date(Date.parse(value)).toISOString();
  }
  if (dates.starts_at && dates.ends_at && dates.ends_at <= dates.starts_at) return { ok: false, field: 'ends_at', problem: 'dates_order' };
  let storeOrigin: string | null = null;
  if (raw.store_origin !== null && raw.store_origin !== undefined && raw.store_origin !== '') {
    try {
      storeOrigin = new URL(String(raw.store_origin)).origin;
    } catch { /* refused below */ }
    if (!storeOrigin || storeOrigin === 'null') return { ok: false, field: 'store_origin', problem: 'invalid' };
  }
  return {
    ok: true,
    value: { code, title: title as string, terms: terms as string, success: success as string, store_origin: storeOrigin, ...dates, enabled: raw.enabled === true },
  };
}
