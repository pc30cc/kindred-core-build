/**
 * The products a message names, as their store sells them now
 * (docs/visitor-widget/P4.md §4.2), and whether its cart may be tried.
 *
 * The store is asked as nobody in particular: what a card says is what any
 * visitor may read there, never a customer's own price. What was read is kept
 * a minute per product and language; what the workspace lets visitors read is
 * decided for every answer from the connection as it is now, so a permission
 * taken away, a pause or a disconnect counts at once. What may not be read is
 * left out of the answer, never sent and hidden.
 */
import type { ServerConfig } from '../../../config.js';
import { checkEntitlementFromDB } from '../../../middleware/featureGating.js';
import { CommerceError, isDirectConnector, type CommerceErrorCode, type CommerceProduct, type DirectProductDetail } from '../../../../shared/commerce/types.js';
import {
  isDiscount, compareAmounts, safeStoreUrl, SHOP_CART_CAPABILITY, SHOP_LIMITS, SHOP_PRODUCT_ID, shopPriceText,
  type ShopPrice, type ShopProductCard, type ShopStock,
} from '../../../../shared/widgetShop.js';
import { visitorLanguage } from '../../../../shared/visitorLanguages.js';
import { isConnectionOn } from '../../commerce/connectionSelection.js';
import { MAX_VARIANTS_PER_PRODUCT } from '../../commerce/connectors/woocommerce.js';
import { getConnectionForWorkspace, withCommerceConnector, type CommerceConnectionRow } from '../../commerce/gateway.js';
import { BoundedTtlCache, liveSingleFlight } from '../../commerce/liveGuard.js';
import { getOpenCartPolicy } from '../../commerce/opencartPolicy.js';

/** The plan could not be read: neither a yes nor a no. */
export class ShopPlanUnreadableError extends Error {
  constructor() { super('the plan could not be read'); }
}
/** The store did not answer: asked again later it may. */
export class ShopStoreUnavailableError extends Error {
  constructor(readonly reason: CommerceErrorCode) { super(`the store did not answer: ${reason}`); }
}

/** A store whose products visitors may be shown now, with what they may read of them. */
export interface ShopStore { connection: CommerceConnectionRow; prices: boolean; stock: boolean }

const SHOP_PROVIDERS = new Set(['woocommerce', 'opencart']);
/** A copy of the shop, one that moved, or a plugin we cannot talk to: nothing is read from it (gateway.ts assertUsable). */
const UNUSABLE = new Set(['stale_origin', 'protocol_mismatch', 'plugin_outdated']);

/** The plan has the store's catalog at all. Throws when it cannot be read. */
export async function planHasCatalog(config: ServerConfig, workspaceId: string): Promise<boolean> {
  const answers = await Promise.all(['commerce', 'commerce_catalog'].map((key) => checkEntitlementFromDB(
    config.supabaseUrl, config.supabaseServiceRoleKey, workspaceId, key, { selfHostBillingUnlimited: config.selfHostBillingUnlimited },
  )));
  if (answers.some((a) => a.plan === 'error')) throw new ShopPlanUnreadableError();
  return answers.every((a) => a.allowed);
}

/** That connection as a store to show products of, or null. Read now, never from a snapshot. */
export async function shopStoreFor(config: ServerConfig, workspaceId: string, connection: CommerceConnectionRow | null): Promise<ShopStore | null> {
  if (!connection || !SHOP_PROVIDERS.has(connection.provider_type) || !isConnectionOn(connection) || UNUSABLE.has(connection.health)) return null;
  const sections = connection.provider_type === 'opencart' ? await getOpenCartPolicy(config) : null;
  if (sections && !sections.enabled) return null;
  const allows = (key: 'products' | 'prices' | 'stock') => sections?.sections[key] !== false;
  if (connection.permissions?.products !== true || !allows('products') || !(await planHasCatalog(config, workspaceId))) return null;
  return {
    connection,
    prices: connection.permissions.prices !== false && allows('prices'),
    stock: connection.permissions.stock === true && allows('stock'),
  };
}

export const readShopStore = async (config: ServerConfig, workspaceId: string, connectionId: string): Promise<ShopStore | null> =>
  shopStoreFor(config, workspaceId, await getConnectionForWorkspace(config, workspaceId, connectionId));

export function originOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const { origin } = new URL(url);
    return origin === 'null' ? null : origin;
  } catch {
    return null;
  }
}

/** Whether a visitor on that page may try the store's cart: its plugin answers the protocol, and the page is the store's own. */
export function cartMayBeTried({ connection, prices }: ShopStore, pageOrigin: string | null | undefined): boolean {
  const page = originOf(pageOrigin);
  return prices && page !== null && page === originOf(connection.approved_origin)
    && connection.health !== 'authentication_error' && (connection.capabilities ?? []).includes(SHOP_CART_CAPABILITY);
}

// ─── What a store said of a product ───────────────────────────────────────

interface Amount { amount: string; currency: string; formatted: string | null }
/** The store's answer, whatever may be shown of it. */
interface ProductFacts {
  name: string;
  image: string | null;
  url: string | null;
  price: Amount | null;
  was: Amount | null;
  from: boolean;
  priceHidden: boolean;
  stock: ShopStock | null;
}

const cut = (text: string): string => ([...text].length > SHOP_LIMITS.productName ? `${[...text].slice(0, SHOP_LIMITS.productName - 1).join('').trimEnd()}…` : text);
const stockOf = (state: string): ShopStock | null => (state === 'in_stock' || state === 'out_of_stock' || state === 'backorder' ? state : null);

/** A picture over https, from any host: stores keep them on a CDN. */
function pictureOf(raw: string | null, storeOrigin: string): string | null {
  const own = safeStoreUrl(raw, storeOrigin);
  if (own || !raw || raw.length > SHOP_LIMITS.url) return own;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function wooFacts(product: CommerceProduct, storeOrigin: string): ProductFacts {
  const money = (m: { amountMinor: string; currency: string } | null): Amount | null => (m ? { amount: m.amountMinor, currency: m.currency, formatted: null } : null);
  // A plugin that cannot say whether the shop hides its prices from visitors
  // gives a price no visitor may be shown as the shop's.
  const price = product.priceHidden === false ? money(product.effectivePrice) : null;
  // The product's price is its cheapest variation's; the regular one beside
  // it must be of that variation, or a discount would be made up.
  const range = product.priceRange;
  const same = (m: { amountMinor: string; currency: string }) => !!price && m.currency === price.currency && compareAmounts(m.amountMinor, price.amount) === 0;
  const priced = product.variants.flatMap((v) => (v.effectivePrice ? [{ effective: v.effectivePrice, regular: v.regularPrice }] : []));
  // A full list is not all of them: without the range, others may cost more.
  const from = !!price && (range ? !same(range.min) || !same(range.max) : product.variants.length >= MAX_VARIANTS_PER_PRODUCT || priced.some((v) => !same(v.effective)));
  const cheapest = range ? (same(range.min) ? range.regular : null) : priced.find((v) => same(v.effective))?.regular ?? null;
  return {
    name: cut(product.title),
    image: pictureOf(product.imageUrl, storeOrigin),
    url: safeStoreUrl(product.canonicalUrl, storeOrigin),
    price,
    was: product.type === 'variable' ? money(cheapest) : money(product.regularPrice),
    from,
    // (Why it hides it, by signing in or "call us", the shop does not say.)
    priceHidden: false,
    stock: stockOf(product.stockState),
  };
}

function directFacts(product: DirectProductDetail, storeOrigin: string): ProductFacts {
  // The connector says the bare amount where the store wrote none of its own.
  const money = (m: DirectProductDetail['price']): Amount | null => (m ? { amount: m.amount, currency: m.currency, formatted: m.formatted !== m.amount && [...m.formatted].length <= SHOP_LIMITS.priceText ? m.formatted : null } : null);
  const hidden = product.priceHidden !== null;
  return {
    name: cut(product.name),
    image: pictureOf(product.imageUrl, storeOrigin),
    url: safeStoreUrl(product.url, storeOrigin),
    price: hidden ? null : money(product.special ?? product.price),
    was: hidden || !product.special ? null : money(product.price),
    from: false,
    priceHidden: hidden,
    stock: stockOf(product.stock.state),
  };
}

const FRESH_MS = 60_000;
/** Per product of a connection, in one language; null = the store has no such product to show. Names and prices anyone may read there, nothing of a visitor. */
const cache = new BoundedTtlCache<{ facts: ProductFacts | null }>(2_000, 4 * 1024 * 1024, 8 * 1024);

const UNAVAILABLE = new Set<CommerceErrorCode>(['commerce_live_unavailable', 'commerce_timeout', 'commerce_invalid_response', 'rate_limited']);

/** `language`: a visitor language's id; null leaves the names to the store's own language. */
async function readFacts(config: ServerConfig, workspaceId: string, { connection }: ShopStore, ids: string[], language: string | null, conversationId: string | null): Promise<Map<string, ProductFacts>> {
  // Another installation, store or key is another store's answer; in another language the names differ.
  const prefix = [connection.id, connection.installation_id, connection.external_store_id ?? '', connection.approved_origin, connection.rotated_at ?? '', language ?? ''].join('|');
  const out = new Map<string, ProductFacts>();
  const missing = ids.filter((id) => {
    const hit = cache.get(`${prefix}|${id}`);
    if (hit?.facts) out.set(id, hit.facts);
    return !hit;
  }).sort();
  if (!missing.length) return out;
  try {
    const read = await liveSingleFlight.run(`shop-cards|${prefix}|${missing.join(',')}`, () => withCommerceConnector(config, workspaceId, connection.id, {
      capability: 'products.read', permission: 'products', toolName: 'widget.product_cards', conversationId, connection,
    }, async (connector, ctx) => {
      const origin = connection.approved_origin;
      const products: Array<[string, ProductFacts]> = isDirectConnector(connector)
        ? (await connector.getProductDetails(ctx, missing, { language })).products.map((p) => [p.externalId, directFacts(p, origin)])
        : (await connector.getProducts(ctx, missing, { language })).map((p) => [p.externalId, wooFacts(p, origin)]);
      return new Map(products);
    }));
    for (const id of missing) {
      const facts = read.get(id) ?? null;
      cache.set(`${prefix}|${id}`, { facts }, FRESH_MS, Buffer.byteLength(JSON.stringify(facts)));
      if (facts) out.set(id, facts);
    }
    return out;
  } catch (err) {
    const code = err instanceof CommerceError ? err.code : 'commerce_invalid_response';
    if (UNAVAILABLE.has(code)) throw new ShopStoreUnavailableError(code);
    return out; // Not ours to read (any more), or not there: no card.
  }
}

/**
 * The cards of these products, in their order; one the store does not sell to
 * a visitor any more is left out. Throws ShopStoreUnavailableError.
 */
export async function shopProductCards(
  config: ServerConfig, workspaceId: string, store: ShopStore, ids: readonly string[], opts: { locale: string | null | undefined; conversationId?: string | null },
): Promise<ShopProductCard[]> {
  const wanted = [...new Set(ids)].filter((id) => SHOP_PRODUCT_ID.test(id)).slice(0, SHOP_LIMITS.products);
  const language = visitorLanguage(opts.locale)?.id ?? null;
  const facts = await readFacts(config, workspaceId, store, wanted, language, opts.conversationId ?? null);
  const locale = language ?? 'en';
  const written = (a: Amount | null): ShopPrice | null => {
    const text = a && (a.formatted ?? shopPriceText(a.amount, a.currency, locale));
    return a && text ? { amount: a.amount, currency: a.currency, text } : null;
  };
  return wanted.flatMap((id) => {
    const f = facts.get(id);
    if (!f) return [];
    const price = store.prices ? written(f.price) : null;
    const was = price && written(f.was);
    return [{
      id, name: f.name, image: f.image, url: f.url,
      ...(price ? { price, ...(was && isDiscount(price, was) ? { was } : {}), ...(f.from ? { from: true as const } : {}) } : {}),
      ...(store.prices && f.priceHidden ? { priceHidden: true as const } : {}),
      ...(store.stock && f.stock ? { stock: f.stock } : {}),
    }];
  });
}

/** Test-only. */
export function __resetShopCardsForTests(): void {
  cache.clear();
}
