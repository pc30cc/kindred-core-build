/**
 * What an AI answer names for the widget to draw
 * (docs/visitor-widget/P4.md §6): the products the visitor just read about and
 * the coupon they asked for, as `metadata.shop`. Built by the server from what
 * the store and the workspace said this turn, beside the tool results; the
 * model is never told of a card and cannot ask for one.
 *
 *   turn    shopTurnOf      which parts are on for this conversation
 *   page    pageProductStage the product of the page, read from its own store
 *   coupon  couponOffer     the coupon that is on, and the fact the model gets
 *   answer  cardsInText     only products the delivered text really names
 */
import type { ServerConfig } from '../../../config.js';
import { getServiceClient } from '../../../supabase.js';
import { isWidgetChannel } from '../../../../shared/messageReactions.js';
import { SHOP_LIMITS, SHOP_PARTS_OFF, SHOP_PRODUCT_ID, type ShopParts } from '../../../../shared/widgetShop.js';
import type { ReadOnlyToolResult } from '../actions/readOnly.js';
import { connectionForPage } from '../../commerce/connectionSelection.js';
import type { CommerceConnectionRow } from '../../commerce/gateway.js';
import { namesSomething } from '../../commerce/productIndex.js';
import { getWorkspaceWidgetSnapshot } from '../../widget/configSnapshot.js';
import { couponTexts, isCouponOn } from '../../widget/shop/coupon.js';
import { readCoupons } from '../../widget/shop/coupons.js';
import { visitorShopParts } from '../../widget/shop/publicShop.js';
import { asksOfOneProduct, detectCommerceIntent, detectFollowUp, namesOneByPointing } from './intent.js';
import { runCommerceToolStage, type CommerceStageInput, type CommerceStageResult } from './runner.js';

/** A product a tool read this turn. */
export interface ShopFound { id: string; name: string; url?: string | null }
export interface ShopFindings { connectionId: string; products: ShopFound[] }

/** The parts that are on for the visitor of this conversation: none outside the widget, and none while it cannot be told. */
export async function shopTurnOf(config: ServerConfig, workspaceId: string, conversationId: string | null): Promise<ShopParts> {
  if (!conversationId) return SHOP_PARTS_OFF;
  try {
    const snap = await getWorkspaceWidgetSnapshot(config, workspaceId);
    const parts = visitorShopParts(snap.entitlements, snap.settings);
    if (!parts.products && !parts.coupons) return SHOP_PARTS_OFF;
    const { data, error } = await getServiceClient(config).from('conversations').select('channel:metadata->>channel').eq('id', conversationId).eq('workspace_id', workspaceId).maybeSingle();
    return data && !error && isWidgetChannel((data as { channel?: string | null }).channel) ? parts : SHOP_PARTS_OFF;
  } catch {
    return SHOP_PARTS_OFF;
  }
}

// ─── The product of the page ──────────────────────────────────────────────

/** Questions that are about the shop or an order, whatever page they are asked on. */
const NOT_OF_A_PRODUCT = new Set(['order_status', 'order_lookup', 'order_returns', 'store_info', 'browse_products', 'list_categories']);

/** Whether a question may be about the product on the visitor's screen: it points at the page or the product, or asks of a product and names none. */
export function asksOfPageProduct(question: string, isPageIntent: boolean): boolean {
  const { ordinal, more, lastOrder } = detectFollowUp(question);
  if (ordinal !== null || more || lastOrder || NOT_OF_A_PRODUCT.has(detectCommerceIntent(question).kind)) return false;
  return isPageIntent || namesOneByPointing(question) || (asksOfOneProduct(question) && !namesSomething(question));
}

/** Whether the page's product is the whole question, so that a search for its filler words would only add noise. */
export const onlyPageProduct = (question: string): boolean => {
  const { kind } = detectCommerceIntent(question);
  return kind === 'none' || (!namesSomething(question) && kind !== 'product_reviews');
};

/**
 * The page's product, read now from the store connected to that very page. The
 * id is the browser's word: a store that does not know it, a page of no
 * store and a store that may not be read all give null, without a trace in
 * the turn.
 */
export async function pageProductStage(
  config: ServerConfig, productId: string | null | undefined, connections: CommerceConnectionRow[] | null,
  input: Pick<CommerceStageInput, 'workspaceId' | 'conversationId' | 'question' | 'locale' | 'pageOrigin' | 'pagePath'>,
): Promise<CommerceStageResult | null> {
  if (!productId || !SHOP_PRODUCT_ID.test(productId) || !input.pageOrigin || !connections?.length) return null;
  const { row } = connectionForPage(connections, input.pageOrigin, input.pagePath);
  if (!row || (row.provider_type !== 'woocommerce' && row.provider_type !== 'opencart') || row.permissions?.products !== true) return null;
  const stage = await runCommerceToolStage(config, { ...input, connections: [row], pageProductId: productId }).catch(() => null);
  const product = stage?.shop?.products.find((p) => p.id === productId);
  if (!stage || !product) return null;
  return {
    ...stage,
    toolResults: [
      { name: 'commerce.page_product', data: { external_id: product.id, name: product.name, note: 'The visitor is looking at this product\'s page now; "this", "it" or no name at all means this product.' } },
      ...stage.toolResults,
    ],
    shop: { connectionId: row.id, products: [product] },
  };
}

/** The page's product before what the search of its question found; a search that found nothing adds nothing. */
export function withPageProduct(page: CommerceStageResult, stage: CommerceStageResult): CommerceStageResult {
  if (foundNothing(stage)) return page;
  return {
    ...stage,
    toolResults: [...page.toolResults, ...stage.toolResults],
    toolsUsed: [...page.toolsUsed, ...stage.toolsUsed],
    allowedUrls: [...page.allowedUrls ?? [], ...stage.allowedUrls ?? []],
    historyCutoffAt: stage.historyCutoffAt ?? page.historyCutoffAt,
    shop: { ...page.shop!, products: [...page.shop!.products, ...(stage.shop?.connectionId === page.shop!.connectionId ? stage.shop.products : [])] },
  };
}

/** Whether all a search says is that there is no such product. */
export const foundNothing = (stage: CommerceStageResult): boolean =>
  stage.toolResults.every((r) => r.name === 'commerce.search_meta' || r.data.error_code === 'product_not_found');

// ─── The coupon ───────────────────────────────────────────────────────────

export interface CouponOffer {
  /** The coupon the message names; null when none is on. */
  id: string | null;
  fact: ReadOnlyToolResult;
  /** The workspace's own words for it, in the visitor's language. */
  words: string;
}

/** What a turn that asks for a discount says: the newest coupon that is on for the page, never its code. */
export async function couponOffer(config: ServerConfig, workspaceId: string, pageOrigin: string | null, locale: string): Promise<CouponOffer> {
  const sb = getServiceClient(config);
  const coupon = (await readCoupons(sb, workspaceId).catch(() => {
    console.warn('[ai-agent] coupons unreadable', { workspaceId });
    return [];
  })).find((c) => isCouponOn(c, pageOrigin));
  if (!coupon) {
    return { id: null, words: '', fact: { name: 'commerce.coupon', data: { available: false, note: 'There is no code to give right now. Say so; never write, guess or promise a code or a discount.' } } };
  }
  const { title, terms } = await couponTexts(config, workspaceId, coupon, locale);
  return {
    id: coupon.id,
    words: [title, terms].filter(Boolean).join('\n'),
    fact: { name: 'commerce.coupon', data: {
      available: true, title, ...(terms ? { terms: terms.replace(/\s+/g, ' ') } : {}), ...(coupon.ends_at ? { valid_until: coupon.ends_at } : {}),
      note: 'The code is shown to the visitor in a card below your answer. Say what the offer is and that its code is in the card; never write a code yourself.',
    } },
  };
}

// ─── Which products the delivered text names ──────────────────────────────

/** One spelling for a comparison: letters and digits a reader takes for the same, single spaces. */
function plain(text: string): string {
  return text.normalize('NFKC').toLowerCase()
    .replace(/[يى]/g, 'ی').replace(/ك/g, 'ک')
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\s\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ')
    .trim();
}

const LINK = /https?:\/\/[^\s<>"'`)\]]+/giu;
/** The page of a link, however its letters are escaped. */
function pageOf(raw: string): string | null {
  try {
    const url = new URL(raw.replace(/[.,;:!?؟،؛»]+$/u, ''));
    const readable = (part: string) => { try { return decodeURIComponent(part); } catch { return part; } };
    return `${url.host}${readable(url.pathname).replace(/\/+$/, '')}${readable(url.search)}`.normalize('NFC').toLowerCase();
  } catch {
    return null;
  }
}

/**
 * The products whose exact name or link stands in the text, in the text's
 * order, at most five. A name inside a longer one that is a product too
 * ("Nova" in "Nova 12") is the longer one's.
 */
export function cardsInText(answer: string, products: readonly ShopFound[]): ShopFound[] {
  const at = new Map<string, number>();
  const seen = (product: ShopFound, index: number) => at.set(product.id, Math.min(index, at.get(product.id) ?? index));
  const list = [...new Map(products.map((p) => [p.id, p])).values()];

  // Links first, and out of the way: the words of an address are no name.
  const links: Array<{ page: string | null; index: number }> = [];
  let text = '';
  let rest = 0;
  for (const match of answer.matchAll(LINK)) {
    text += plain(`x${answer.slice(rest, match.index)}x`).slice(1, -1);
    links.push({ page: pageOf(match[0]), index: text.length });
    text += ' \u0000 ';
    rest = match.index + match[0].length;
  }
  text += plain(`x${answer.slice(rest)}x`).slice(1, -1);
  for (const { page, index } of links) for (const p of list) if (page && p.url && pageOf(p.url) === page) seen(p, index);

  const names = new Map<string, ShopFound[]>();
  for (const p of list) {
    const name = plain(p.name);
    if (name) names.set(name, [...(names.get(name) ?? []), p]);
  }
  const letter = /[\p{L}\p{M}\p{N}]/u;
  for (const [name, of] of [...names].sort(([a], [b]) => b.length - a.length)) {
    for (let i = text.indexOf(name); i !== -1; i = text.indexOf(name, i + 1)) {
      const before = [...text.slice(Math.max(0, i - 2), i)].pop() ?? '';
      const after = [...text.slice(i + name.length, i + name.length + 2)][0] ?? '';
      // Only where a word could go on: Chinese or Japanese names stand among letters.
      if ((letter.test(before) && letter.test(name[0]) && !UNSPACED.test(before)) || (letter.test(after) && letter.test(name[name.length - 1]) && !UNSPACED.test(after))) continue;
      for (const p of of) seen(p, i);
      text = `${text.slice(0, i)}${'\u0000'.repeat(name.length)}${text.slice(i + name.length)}`;
    }
  }
  return list.filter((p) => at.has(p.id)).sort((a, b) => at.get(a.id)! - at.get(b.id)!).slice(0, SHOP_LIMITS.products);
}

const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
