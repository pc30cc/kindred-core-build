/**
 * Free-text product search — the query the assistant actually runs.
 *
 * `commerce_products.search_text` is a `simple`-config tsvector, which has no
 * stopword list, so every token handed to the tsquery must be present in the
 * row. The search used to AND the shopper's whole sentence together, and
 * against the real store that returned NOTHING for every realistic question:
 *
 *     'هدفون'                          → 2 products
 *     'هدفون & خوب'                    → 0
 *     'یه & هدفون & خوب & معرفی & کن'  → 0
 *
 * A fully populated, perfectly priced index was therefore invisible to the
 * assistant. These tests pin the two halves of the fix: which words are
 * searched for, and which product comes back first.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { ServerConfig } from '../../../server/config';

type Row = ReturnType<typeof product>;
type SearchOptions = { type?: string; config?: string };

let candidateRows: Row[] = [];
const captured: { textSearch?: { query: string; opts?: SearchOptions }; limit?: number; filters: Array<[string, string, unknown]>; rpc?: { fn: string; args: unknown } } = { filters: [] };
/** What the database's ranked search answers; null is a database without it (before migration 378b). */
let rankedRows: Row[] | null = null;
let rankedError: { code?: string; message: string } | null = null;

function fakeClient() {
  const builder: Record<string, unknown> = {
    select: () => builder,
    eq: (c: string, v: unknown) => { captured.filters.push(['eq', c, v]); return builder; },
    is: () => builder,
    gte: (c: string, v: unknown) => { captured.filters.push(['gte', c, v]); return builder; },
    lte: (c: string, v: unknown) => { captured.filters.push(['lte', c, v]); return builder; },
    contains: (c: string, v: unknown) => { captured.filters.push(['contains', c, v]); return builder; },
    textSearch: (_col: string, query: string, opts?: SearchOptions) => { captured.textSearch = { query, opts }; return builder; },
    order: () => builder,
    limit: (n: number) => { captured.limit = n; return builder; },
    // The real driver filters in Postgres; here the candidate set is supplied
    // directly, because what is under test is the tsquery we ask for and the
    // order we return.
    then: (resolve: (result: { data: Row[]; error: null; count: number }) => unknown) => resolve({ data: candidateRows, error: null, count: candidateRows.length }),
  };
  return {
    from: () => builder,
    rpc: (fn: string, args: unknown) => {
      captured.rpc = { fn, args };
      const answer = rankedError
        ? { data: null, error: rankedError }
        : rankedRows ? { data: rankedRows, error: null } : { data: null, error: { code: 'PGRST202', message: 'not found' } };
      return { select: async () => answer };
    },
  };
}

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeClient() }));

const { searchIndexedProducts, buildSearchTerms } = await import('../../../server/services/commerce/productIndex.js');

const CONFIG = { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k' } as unknown as ServerConfig;
const CONN = 'conn-1';

/** Shapes mirror the live store's index rows. */
const product = (sku: string, title: string, desc = '') => ({
  id: sku, external_id: sku, product_type: 'simple', sku, title, short_description: desc,
  canonical_url: null, image_url: null, currency: 'IRT',
  regular_price_minor: 1000, sale_price_minor: null, effective_price_minor: 1000,
  stock_state: 'in_stock', stock_quantity: 1, categories: [], tags: [], attributes: [],
  is_virtual: false, is_downloadable: false, updated_at: '2026-09-20T00:00:00Z',
});

beforeEach(() => {
  candidateRows = [];
  captured.textSearch = undefined;
  captured.limit = undefined;
  captured.filters.length = 0;
  captured.rpc = undefined;
  rankedRows = null;
  rankedError = null;
});

describe('the ranked search of the whole shop (migration 378b)', () => {
  it('hands the database the words, the compounds and the filters, and ranks what it answers', async () => {
    rankedRows = [product('A', 'گوشی نوا'), product('B', 'پاوربانک ولت‌مکس')];
    const { rows } = await searchIndexedProducts(CONFIG, CONN, {
      text: 'پاور بانک دارید؟', limit: 1, maxPrice: { amountMinor: '5000', currency: 'IRT' }, inStockOnly: true,
    });

    expect(captured.rpc).toEqual({
      fn: 'commerce_search_products',
      args: {
        p_connection_id: CONN, p_words: ['پاور', 'بانک'], p_compounds: ['پاوربانک'],
        p_min_price_minor: null, p_max_price_minor: 5000, p_in_stock_only: true, p_category_slug: null, p_limit: 60,
      },
    });
    expect(captured.textSearch).toBeUndefined();
    expect(rows.map((r) => r.sku)).toEqual(['B']);
  });

  it.each(['ヘッドホン ２００', 'हेडफ़ोन २००', 'headphones 200'])('a model number is asked for in Latin, Japanese and Hindi digits, however it was typed: %s', async (text) => {
    rankedRows = [];
    await searchIndexedProducts(CONFIG, CONN, { text });
    expect((captured.rpc!.args as { p_words: string[] }).p_words).toEqual(expect.arrayContaining(['200', '２００', '२००']));
  });

  it('is not asked when there is no text to rank by', async () => {
    candidateRows = [product('A', 'هدفون')];
    await searchIndexedProducts(CONFIG, CONN, { limit: 5 });
    expect(captured.rpc).toBeUndefined();
  });

  it('a failed search is a failure, not an empty shop', async () => {
    rankedError = { code: '57014', message: 'canceling statement' };
    await expect(searchIndexedProducts(CONFIG, CONN, { text: 'هدفون' })).rejects.toThrow('canceling statement');
  });

  it('without it the plain query searches the word as typed and folded', async () => {
    candidateRows = [product('A', 'گوشی ۱۵')];
    await searchIndexedProducts(CONFIG, CONN, { text: 'گوشي ۱۵' });
    expect(captured.textSearch!.query.split(' | ')).toEqual(expect.arrayContaining(['گوشي', 'گوشی', '۱۵', '15']));
  });
});

describe('what the search asks Postgres for', () => {
  it('drops the words that make a sentence a question', async () => {
    expect(buildSearchTerms('یه هدفون خوب معرفی کن')).toEqual(['هدفون']);
    expect(buildSearchTerms('do you have any headphones')).toEqual(['headphones']);
    // Whatever keyboard they were typed on.
    expect(buildSearchTerms('قيمت هدفون چنده')).toEqual(['هدفون']);
  });

  it('keeps both spellings of a word written with a نیم‌فاصله', () => {
    // U+200C is part of the Persian spelling and `to_tsvector` keeps it inside
    // the token, so stripping it turned «تی‌شرت» into a term that matched no
    // row in an index holding «تی‌شرت».
    expect(buildSearchTerms('تی‌شرت دارید؟')).toEqual(['تی‌شرت', 'تیشرت']);
  });

  it('joins adjacent words, because Persian compounds are written both ways', () => {
    // «پاور بانک» is two tokens; the catalogue holds the single token
    // «پاوربانک». Checked against the live index at the time this was
    // written: to_tsquery('simple','پاور | بانک') matched 0 rows and
    // 'پاوربانک' matched 1. The shopper asked «پاور بانک دارید ؟» and the
    // assistant answered that it could not verify the stock.
    expect(buildSearchTerms('پاور بانک دارید ؟')).toEqual(['پاور', 'بانک', 'پاوربانک']);
  });

  it('joins pairs only, so the query stays bounded', () => {
    // Three content words give three singles and two adjacent joins — never
    // every combination of them.
    expect(buildSearchTerms('کیف چرم مردانه')).toEqual(['کیف', 'چرم', 'مردانه', 'کیفچرم', 'چرممردانه']);
  });

  it('falls back to the raw words when the question is nothing but filler', () => {
    // Better to search for something and find nothing than to drop the filter
    // entirely and hand back the whole catalogue.
    expect(buildSearchTerms('دارید؟')).toEqual(['دارید']);
  });

  it('ORs the terms instead of requiring every one of them', async () => {
    candidateRows = [product('A', 'هدفون بی‌سیم اکو پرو')];
    await searchIndexedProducts(CONFIG, CONN, { text: 'یه هدفون خوب معرفی کن' });

    expect(captured.textSearch!.query).toBe('هدفون');
    // No `type` means to_tsquery, where `|` is the OR operator.
    expect(captured.textSearch!.opts?.type).toBeUndefined();
    expect(captured.textSearch!.opts?.config).toBe('simple');
  });

  it('asks for a category as JSON text, the only form a jsonb column takes', async () => {
    // The client writes an array argument as a PostgreSQL array literal,
    // which the jsonb column `categories` refuses with an error.
    await searchIndexedProducts(CONFIG, CONN, { categorySlug: 'audio' });
    expect(captured.filters).toContainEqual(['contains', 'categories', '[{"slug":"audio"}]']);
  });

  it('still sends price and stock as plain column predicates', async () => {
    candidateRows = [product('A', 'گوشی هوشمند نوا ۱۲')];
    await searchIndexedProducts(CONFIG, CONN, {
      text: 'گوشی', maxPrice: { amountMinor: '30000000', currency: 'IRT' }, inStockOnly: true,
    });

    expect(captured.filters).toContainEqual(['lte', 'effective_price_minor', 30000000]);
    expect(captured.filters).toContainEqual(['eq', 'stock_state', 'in_stock']);
  });
});

describe('which product comes back first', () => {
  it('ranks the row matching the most of the shopper’s words highest', async () => {
    // Every one of these matches the OR query; only one is the answer.
    candidateRows = [
      product('WY-NOVA12-128', 'گوشی هوشمند نوا ۱۲'),
      product('WY-HOME-RGB', 'لامپ هوشمند رنگی هوم‌لایت'),
      product('WY-PULSE3', 'ساعت هوشمند پالس ۳'),
    ];
    const { rows } = await searchIndexedProducts(CONFIG, CONN, { text: 'قیمت ساعت هوشمند پالس چنده؟', limit: 3 });

    expect(rows[0].sku).toBe('WY-PULSE3'); // ساعت + هوشمند + پالس
  });

  it('folds the نیم‌فاصله away when scoring, so one word is not two hits', async () => {
    candidateRows = [
      product('WY-BUNDLE', 'پک کامل صوتی وب‌یار', 'هدفون و اسپیکر با هم.'),
      product('WY-TSHIRT', 'تی‌شرت نخی وب‌یار'),
    ];
    const { rows } = await searchIndexedProducts(CONFIG, CONN, { text: 'تی‌شرت دارید؟', limit: 2 });

    expect(rows[0].sku).toBe('WY-TSHIRT');
  });

  it('puts the compound above the words it was split from', async () => {
    candidateRows = [
      product('WY-POWER-ADAPTER', 'آداپتور پاور رومیزی'),
      product('WY-VMAX-20K', 'پاوربانک ۲۰۰۰۰ میلی‌آمپر ولت‌مکس'),
    ];
    const { rows } = await searchIndexedProducts(CONFIG, CONN, { text: 'پاور بانک دارید ؟', limit: 2 });

    expect(rows[0].sku).toBe('WY-VMAX-20K'); // پاور + بانک + پاوربانک
  });

  it('reads one bounded window to rank, however few rows the caller wants', async () => {
    candidateRows = [product('A', 'هدفون')];
    for (const limit of [1, 5, 20]) {
      captured.limit = undefined;
      await searchIndexedProducts(CONFIG, CONN, { text: 'هدفون', limit });
      expect(captured.limit).toBe(60);
    }
  });

  it('does not over-fetch when there is no text to rank by', async () => {
    candidateRows = [product('A', 'هدفون')];
    await searchIndexedProducts(CONFIG, CONN, { limit: 5 });
    expect(captured.textSearch).toBeUndefined();
    expect(captured.limit).toBe(5);
  });

  it('never returns more than the caller asked for', async () => {
    candidateRows = Array.from({ length: 30 }, (_, i) => product(`P${i}`, `محصول هوشمند ${i}`));
    const { rows } = await searchIndexedProducts(CONFIG, CONN, { text: 'هوشمند', limit: 4 });
    expect(rows).toHaveLength(4);
  });
});
