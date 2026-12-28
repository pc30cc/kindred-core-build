/**
 * Canonical product index — writes go through the version-aware RPCs
 * defined in database/migrations/148_commerce_platform.sql
 * (commerce_upsert_product / commerce_upsert_variant and their tombstone
 * counterparts), which make duplicate and out-of-order delivery safe by
 * construction (see docs/commerce/CONNECTOR_PROTOCOL.md §Sync, §Events).
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import type { CommerceProduct, CommerceVariant, Money, ProductSearchFilters } from '../../../shared/commerce/types.js';
import { kbSearchTerms } from '../knowledge-base/foldedSearch.js';
import { kbFold } from '../knowledge-base/widgetSuggest.js';

function moneyMinor(m: Money | null): number | null {
  if (!m) return null;
  const n = Number(m.amountMinor);
  return Number.isFinite(n) ? n : null;
}

/** A failed write, with the database's own code: the sync tells a product it refuses from a database it cannot reach. */
function indexWriteError(what: 'product' | 'variant', error: { message: string; code?: string }): Error {
  return Object.assign(new Error(`${what} index upsert failed: ${error.message}`), { code: error.code });
}

export async function upsertProductInIndex(
  config: ServerConfig,
  workspaceId: string,
  connectionId: string,
  product: CommerceProduct,
): Promise<string | null> {
  const sb = getServiceClient(config);
  const { data, error } = await sb.rpc('commerce_upsert_product', {
    p_workspace_id: workspaceId,
    p_connection_id: connectionId,
    p_external_id: product.externalId,
    p_product_type: product.type,
    p_sku: product.sku,
    p_title: product.title,
    p_short_description: product.shortDescription,
    p_canonical_url: product.canonicalUrl,
    p_image_url: product.imageUrl,
    p_currency: product.currency,
    p_regular_price_minor: moneyMinor(product.regularPrice),
    p_sale_price_minor: moneyMinor(product.salePrice),
    p_effective_price_minor: moneyMinor(product.effectivePrice),
    p_stock_state: product.stockState,
    p_stock_quantity: product.stockQuantity,
    p_categories: product.categories,
    p_tags: product.tags,
    p_attributes: product.attributes,
    p_is_virtual: product.isVirtual,
    p_is_downloadable: product.isDownloadable,
    p_entity_version: product.updatedAt,
  });
  if (error) throw indexWriteError('product', error);
  const row = Array.isArray(data) ? data[0] : data;
  const productId = row?.product_id ?? null;

  if (productId) {
    for (const variant of product.variants) {
      await upsertVariantInIndex(config, workspaceId, connectionId, productId, variant);
    }
  }
  return productId;
}

export async function upsertVariantInIndex(
  config: ServerConfig,
  workspaceId: string,
  connectionId: string,
  productId: string,
  variant: CommerceVariant,
): Promise<void> {
  const sb = getServiceClient(config);
  const { error } = await sb.rpc('commerce_upsert_variant', {
    p_workspace_id: workspaceId,
    p_connection_id: connectionId,
    p_product_id: productId,
    p_external_id: variant.externalId,
    p_sku: variant.sku,
    p_attributes: variant.attributes,
    p_currency: variant.effectivePrice?.currency ?? variant.regularPrice?.currency ?? 'USD',
    p_regular_price_minor: moneyMinor(variant.regularPrice),
    p_sale_price_minor: moneyMinor(variant.salePrice),
    p_effective_price_minor: moneyMinor(variant.effectivePrice),
    p_stock_state: variant.stockState,
    p_stock_quantity: variant.stockQuantity,
    p_image_url: variant.imageUrl,
    p_entity_version: variant.updatedAt,
  });
  if (error) throw indexWriteError('variant', error);
}

export async function tombstoneProductInIndex(
  config: ServerConfig,
  connectionId: string,
  externalId: string,
  occurredAtIso: string,
): Promise<void> {
  const sb = getServiceClient(config);
  const { error } = await sb.rpc('commerce_tombstone_product', {
    p_connection_id: connectionId,
    p_external_id: externalId,
    p_entity_version: occurredAtIso,
  });
  if (error) throw new Error(`product tombstone failed: ${error.message}`);
}

/**
 * Drops the recorded deletions of products the store lists, when they were
 * recorded before that list was read: the store's own later word is that it
 * sells them. The version a deletion carries is when it was noticed (a full
 * sync's sweep writes its own time), which can be later than the product's
 * last edit, so without this commerce_upsert_product would refuse a product
 * the store lists until somebody edits it there. A deletion recorded after
 * `listedAtIso` stays: the list may predate it.
 */
export async function takeBackDeletedProducts(
  config: ServerConfig,
  connectionId: string,
  externalIds: string[],
  listedAtIso: string,
): Promise<void> {
  if (!externalIds.length) return;
  const sb = getServiceClient(config);
  const { error } = await sb
    .from('commerce_deleted_entities')
    .delete()
    .eq('connection_id', connectionId)
    .eq('kind', 'product')
    .in('external_id', externalIds)
    .lt('deleted_at', listedAtIso);
  if (error) throw new Error(`product deletions clear failed: ${error.message}`);
}

export async function tombstoneVariantInIndex(
  config: ServerConfig,
  connectionId: string,
  externalId: string,
  occurredAtIso: string,
): Promise<void> {
  const sb = getServiceClient(config);
  const { error } = await sb.rpc('commerce_tombstone_variant', {
    p_connection_id: connectionId,
    p_external_id: externalId,
    p_entity_version: occurredAtIso,
  });
  if (error) throw new Error(`variant tombstone failed: ${error.message}`);
}

export interface IndexedProductRow {
  id: string;
  external_id: string;
  product_type: string;
  sku: string | null;
  title: string;
  short_description: string | null;
  canonical_url: string | null;
  image_url: string | null;
  currency: string;
  regular_price_minor: number | null;
  sale_price_minor: number | null;
  effective_price_minor: number | null;
  stock_state: string;
  stock_quantity: number | null;
  categories: unknown;
  tags: unknown;
  attributes: unknown;
  is_virtual: boolean;
  is_downloadable: boolean;
  updated_at: string;
}

/**
 * Words that make a sentence a question rather than a product.
 *
 * `search_text` is built with the `simple` text-search config, which has no
 * stopword list of its own, so every token handed to the tsquery has to be
 * present in the row. Left in, one filler word is enough to match nothing:
 * "هدفون" finds two products, "هدفون & خوب" finds none.
 */
const QUESTION_WORDS = new Set([
  // Persian fillers, pronouns, particles and question words.
  'یه', 'یک', 'این', 'اون', 'آن', 'رو', 'را', 'از', 'با', 'به', 'در', 'که', 'تا', 'و', 'یا',
  'برای', 'هم', 'چه', 'چی', 'چیه', 'چند', 'چنده', 'چقدر', 'کدوم', 'کدام', 'کجا', 'کجاست',
  'دارید', 'دارین', 'داری', 'دارد', 'هست', 'هستش', 'باشه', 'بود', 'میشه', 'می‌شه', 'شود',
  'خوب', 'بهترین', 'عالی', 'مناسب', 'ارزان', 'ارزون', 'ارزانترین', 'ارزونترین', 'گران', 'گرون',
  'معرفی', 'پیشنهاد', 'بده', 'بدید', 'کن', 'کنید', 'کنین', 'میخوام', 'می‌خوام', 'میخواستم',
  'لطفا', 'لطفاً', 'سلام', 'ممنون', 'موجوده', 'موجود', 'میفروشید', 'می‌فروشید',
  'زیر', 'بالای', 'کمتر', 'بیشتر', 'حدود', 'تومان', 'تومن', 'ریال', 'میلیون', 'هزار',
  // English equivalents.
  'a', 'an', 'the', 'is', 'are', 'do', 'you', 'have', 'got', 'any', 'some', 'me', 'my', 'i',
  'show', 'find', 'want', 'need', 'looking', 'for', 'under', 'over', 'best', 'good', 'cheap',
  'please', 'hi', 'hello', 'what', 'which', 'how', 'much', 'price', 'in', 'stock', 'available',
  // Persian price/stock phrasing that names no product.
  'قیمت', 'قیمتش', 'قیمته', 'قیمتها', 'قیمتهاش', 'قیمتاش', 'قیمتشون', 'چنده', 'چندن', 'چقدره', 'تومنه', 'تومانه',
  'موجودی', 'داره', 'دارن',
  // What was just said, pointed at: «همین یکی الان چنده؟», "how much does it cost?", «peki bunun tanesi ne kadar?».
  'اینا', 'اینها', 'اونا', 'اونها', 'آنها', 'همین', 'همون', 'یکی', 'مدل', 'دونه', 'دونهای', 'همش', 'جفتش', 'هر', 'است',
  'الان', 'حالا', 'هنوز', 'خب', 'پس', 'بگید', 'بگین', 'مرسی', 'ببخشید',
  'it', 'its', 'this', 'that', 'these', 'those', 'model', 'one', 'ones', 'they', 'them', 'of', 'does', 'cost', 'costs', 'whats',
  'so', 'ok', 'okay', 'and', 'then', 'now', 'hey', 'thanks', 'all',
  'bunun', 'bunlar', 'tane', 'tanesi', 'kadar', 'nedir', 'para', 'lira', 'tl', 'tutar', 'peki', 'şimdi', 'selam',
  // Turkish equivalents (additive; used by every connector's term builder).
  'var', 'mı', 'mi', 'mu', 'mü', 'ne', 'kaç', 'fiyat', 'fiyatı', 'ürün', 'ürünü', 'bir', 've', 'ile', 'için',
  'bu', 'şu', 'lütfen', 'merhaba', 'istiyorum', 'arıyorum', 'stokta', 'mevcut', 'en', 'iyi', 'ucuz', 'altında',
].map(kbFold)); // compared folded, so «قيمت» (Arabic yeh) is one too

const isContentWord = (word: string) => !QUESTION_WORDS.has(kbFold(word));

/**
 * Whether a question names anything to look for. «این چنده؟», "how much is
 * it?" and "bu ne kadar?" do not: they ask about what was just said, and a
 * search for their own words finds something else or nothing.
 */
export function namesSomething(text: string): boolean {
  return wordsOf(text).some(isContentWord);
}

/** The first words of a text, without their marks. */
function wordsOf(text: string): string[] {
  // U+200C ZERO WIDTH NON-JOINER is a letter-level part of Persian spelling
  // («تی‌شرت», «ارزان‌ترین»), not punctuation, and `to_tsvector` keeps it
  // inside the token. Stripping it here — as the old `[^\p{L}\p{N}]` did,
  // since it is a format character rather than a letter — turned «تی‌شرت»
  // into «تیشرت», which matches nothing in an index that stored «تی‌شرت».
  return text
    .trim()
    .split(/\s+/)
    .slice(0, 12)
    .map((t) => t.replace(/[^\p{L}\p{N}\u200c]/gu, ''))
    .filter(Boolean);
}

/** The words of a shopper's text worth searching for, as typed: at most eight. */
function searchWords(text: string | null | undefined): string[] {
  if (!text || !text.trim()) return [];
  const all = wordsOf(text);
  // Keep the content words. If the question was nothing BUT question words we
  // fall back to all of them rather than matching the whole catalogue.
  const content = all.filter(isContentWord);
  return (content.length ? content : all).slice(0, 8);
}

const withoutJoiner = (word: string) => word.replace(/\u200c/g, '');

/**
 * Persian compounds are written with a space as often as without one, and
 * `to_tsvector` splits on the space — so «پاور بانک» is two tokens that
 * appear in no row, while the catalogue holds the single token «پاوربانک».
 * Measured against the live index: `to_tsquery('simple','پاور | بانک')`
 * matched 0 rows, `'پاوربانک'` matched 1. The shopper asked «پاور بانک
 * دارید ؟» and was told the stock could not be verified.
 *
 * So each adjacent pair is also searched joined. Pairs only, and only over
 * the words already kept, so the query stays bounded; the ranking then
 * decides which row actually wins. The reverse direction — a shopper
 * typing «پاوربانک» when the store wrote «پاور بانک» — cannot be done this
 * way, since splitting a compound needs a dictionary we do not have.
 */
function joinedPairs(words: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i + 1 < words.length; i += 1) {
    const joined = withoutJoiner(words[i] + words[i + 1]);
    if (joined !== words[i] && joined !== words[i + 1] && !out.includes(joined)) out.push(joined);
  }
  return out;
}

/**
 * The shopper's free text reduced to the terms worth searching for: its
 * words, each also without its joiner, and the neighbours written as one.
 * Exported so the tokenisation is testable without a database.
 */
export function buildSearchTerms(text: string | null | undefined): string[] {
  const kept = searchWords(text);

  // Shoppers type both spellings, and so do store owners, so search for
  // both: whichever side used the joiner, the other still matches.
  const out: string[] = [];
  const push = (term: string) => { if (term && !out.includes(term)) out.push(term); };
  for (const t of kept) {
    push(t);
    push(withoutJoiner(t));
  }
  for (const joined of joinedPairs(kept)) push(joined);
  return out;
}

/** The database does not have the called function yet (its migration is still to come). */
function isMissingFunction(error: { code?: string }): boolean {
  return error.code === '42883' || error.code === 'PGRST202';
}

const PRODUCT_COLUMNS =
  'id, external_id, product_type, sku, title, short_description, canonical_url, image_url, currency, regular_price_minor, sale_price_minor, effective_price_minor, stock_state, stock_quantity, categories, tags, attributes, is_virtual, is_downloadable, updated_at';

/** Rows read before ranking, whatever the caller's limit (the database's own cap: commerce_search_products). */
const SEARCH_WINDOW = 60;

/**
 * The products holding any of the shopper's words, those holding the most of
 * them first: the database ranks every match of the shop
 * (public.commerce_search_products, migration 378b), folded on both sides, so
 * neither a crowd of products sharing one word nor the keyboard either side
 * typed on hides the one that was named. Null when the database cannot rank
 * (before 378b): the caller then runs the plain query.
 */
async function rankedCandidates(
  config: ServerConfig,
  connectionId: string,
  filters: ProductSearchFilters,
): Promise<IndexedProductRow[] | null> {
  const words = searchWords(filters.text);
  const { data, error } = await getServiceClient(config)
    .rpc('commerce_search_products', {
      p_connection_id: connectionId,
      p_words: kbSearchTerms(words), // a number in the digits its fold leaves too
      p_compounds: joinedPairs(words),
      p_min_price_minor: filters.minPrice ? Number(filters.minPrice.amountMinor) : null,
      p_max_price_minor: filters.maxPrice ? Number(filters.maxPrice.amountMinor) : null,
      p_in_stock_only: !!filters.inStockOnly,
      p_category_slug: filters.categorySlug || null,
      p_limit: SEARCH_WINDOW,
    })
    .select(PRODUCT_COLUMNS);
  if (error) {
    if (isMissingFunction(error)) return null;
    throw new Error(`product search failed: ${error.message}`);
  }
  return (data ?? []) as IndexedProductRow[];
}

/**
 * Structured filters (price/stock/category) are plain column predicates —
 * NEVER inferred semantically. Free text uses the tsvector column. See
 * docs/commerce/ARCHITECTURE.md §23.
 *
 * Free text is matched with OR and ranked by how many of the shopper's
 * words a row actually contains: first in the database, over every match of
 * the shop (rankedCandidates), then here over that bounded window, where a
 * word inside a longer one counts too. It used to AND every token of the
 * question together, which meant a real shopper sentence — "یه هدفون خوب
 * معرفی کن" — matched nothing at all even against a fully populated index,
 * because no product contains the words "یه" or "معرفی".
 *
 * `totalMatched` counts the shop's rows without a text; with one, at most the
 * window that was ranked.
 */
export async function searchIndexedProducts(
  config: ServerConfig,
  connectionId: string,
  filters: ProductSearchFilters,
): Promise<{ rows: IndexedProductRow[]; totalMatched: number }> {
  const sb = getServiceClient(config);
  const limit = Math.min(Math.max(filters.limit ?? 8, 1), 20);
  const terms = buildSearchTerms(filters.text);
  const candidates = terms.length ? await rankedCandidates(config, connectionId, filters) : null;
  if (candidates) return { rows: rankByTerms(candidates, terms, limit), totalMatched: candidates.length };

  let query = sb.from('commerce_products').select(PRODUCT_COLUMNS, { count: 'exact' }).eq('connection_id', connectionId);
  if (terms.length) {
    // `to_tsquery` syntax (no `type`), so `|` is the OR operator; the terms
    // are already stripped to letters and digits, so nothing here can inject
    // query syntax.
    query = query.textSearch('search_text', [...new Set([...terms, ...terms.map(kbFold)])].filter(Boolean).join(' | '), { config: 'simple' });
  }
  if (filters.minPrice) query = query.gte('effective_price_minor', Number(filters.minPrice.amountMinor));
  if (filters.maxPrice) query = query.lte('effective_price_minor', Number(filters.maxPrice.amountMinor));
  if (filters.inStockOnly) query = query.eq('stock_state', 'in_stock');
  if (filters.categorySlug) query = query.contains('categories', JSON.stringify([{ slug: filters.categorySlug }]));

  // Over-fetch only when there is something to re-rank; a bounded window so
  // a large catalogue cannot turn this into a full scan.
  query = query.order('updated_at', { ascending: false }).limit(terms.length ? SEARCH_WINDOW : limit);

  const { data, error, count } = await query;
  if (error) throw new Error(`product search failed: ${error.message}`);
  const rows = (data ?? []) as IndexedProductRow[];

  if (!terms.length) return { rows, totalMatched: count ?? rows.length };
  return { rows: rankByTerms(rows, terms, limit), totalMatched: count ?? rows.length };
}

/** The rows holding the most of the terms, folded on both sides, at most `limit`. */
function rankByTerms(rows: IndexedProductRow[], terms: string[], limit: number): IndexedProductRow[] {
  // Folded on both sides, so the spellings of one word do not score as
  // separate hits.
  const folded = [...new Set(terms.map(kbFold))].filter(Boolean);
  const score = (r: IndexedProductRow) => {
    const hay = kbFold(`${r.title ?? ''} ${r.short_description ?? ''} ${r.sku ?? ''}`);
    return folded.reduce((acc, t) => acc + (hay.includes(t) ? 1 : 0), 0);
  };
  return rows
    .map((r, i) => ({ r, s: score(r), i }))
    // Most of the shopper's words first; the query's own ordering breaks
    // ties, so the comparison stays stable.
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.r);
}

export interface IndexedCategory {
  name: string;
  slug: string | null;
  /** Products of the shop in it; null when only a part of them was counted. */
  productCount: number | null;
}

/**
 * The catalogue's categories, counted from the index.
 *
 * A shopper asking «دسته‌بندی‌ها رو بیار» had no tool at all: the question
 * matched no intent, commerce never ran, and the assistant answered from the
 * model's own idea of what the business sells — which for this store was a
 * list of AI website products that do not exist in its catalogue.
 *
 * Counted by the database over every product of the shop
 * (public.commerce_category_counts, migration 378d): the assistant gives the
 * numbers as facts.
 */
export async function listIndexedCategories(
  config: ServerConfig,
  connectionId: string,
  limit = 12,
): Promise<IndexedCategory[]> {
  const { data, error } = await getServiceClient(config)
    .rpc('commerce_category_counts', { p_connection_id: connectionId, p_limit: limit });
  if (error && !isMissingFunction(error)) throw new Error(`category read failed: ${error.message}`);
  if (error || !Array.isArray(data)) return categoriesOfWindow(config, connectionId, limit);
  return (data as Array<{ name: string; slug: string | null; product_count: number }>)
    .map((row) => ({ name: row.name, slug: row.slug, productCount: row.product_count }));
}

/** Row window of the category count without its function. */
const CATEGORY_SCAN_ROWS = 500;

/**
 * The same from a bounded window of rows, for a database without the function
 * (before 378d). A shop larger than the window gets its categories without
 * their numbers.
 */
async function categoriesOfWindow(config: ServerConfig, connectionId: string, limit: number): Promise<IndexedCategory[]> {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('commerce_products')
    .select('categories')
    .eq('connection_id', connectionId)
    .limit(CATEGORY_SCAN_ROWS);
  if (error) throw new Error(`category read failed: ${error.message}`);
  const rows = (data ?? []) as Array<{ categories: unknown }>;

  const counts = new Map<string, { name: string; slug: string | null; productCount: number }>();
  for (const row of rows) {
    if (!Array.isArray(row.categories)) continue;
    for (const raw of row.categories) {
      if (!raw || typeof raw !== 'object') continue;
      const cat = raw as { name?: unknown; slug?: unknown };
      const name = typeof cat.name === 'string' ? cat.name.trim() : '';
      const slug = typeof cat.slug === 'string' ? cat.slug : null;
      const key = slug ?? name;
      if (!name || !key) continue;
      const existing = counts.get(key);
      if (existing) existing.productCount += 1;
      else counts.set(key, { name, slug, productCount: 1 });
    }
  }
  const listed = [...counts.values()].sort((a, b) => b.productCount - a.productCount || a.name.localeCompare(b.name)).slice(0, limit);
  return rows.length < CATEGORY_SCAN_ROWS ? listed : listed.map((c) => ({ ...c, productCount: null }));
}

export async function getIndexedProductsByIds(
  config: ServerConfig,
  connectionId: string,
  externalIds: string[],
): Promise<IndexedProductRow[]> {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('commerce_products')
    .select(PRODUCT_COLUMNS)
    .eq('connection_id', connectionId)
    .in('external_id', externalIds.slice(0, 20));
  if (error) throw new Error(`product lookup failed: ${error.message}`);
  return (data ?? []) as IndexedProductRow[];
}
