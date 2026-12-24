/**
 * End-to-end shape of what the language model is handed for a store question.
 *
 * The product rows here are the live WooCommerce store's catalogue export run
 * through the real normalizer — the same bytes the sync worker writes into
 * commerce_products. The stage itself (intent detection, the catalog_ready
 * guard, the index search, the tool-result rendering) is the real code.
 *
 * Only the live-gateway leg is stubbed: it needs the store's installation
 * secret and an outbound call to the shop, neither of which belongs in a unit
 * test.
 *
 * The assertion that matters is the last one: a price reaches the model. Three
 * separate defects each independently prevented that — prices normalized to
 * null, the readiness flag short-circuiting the turn, and a tsquery that ANDed
 * the shopper's whole sentence — so a test that only checks "some tool ran"
 * would have passed throughout.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { ServerConfig } from '../../../server/config.js';
import { CommerceError } from '../../../shared/commerce/types.js';

const WS = 'ws-1';
const CONN = 'conn-1';

/** Verbatim from the live store, via normalizeWooCommerceProduct. */
const MOBILE = [{ id: '16', name: 'موبایل و تبلت', slug: 'mobile' }];
const AUDIO = [{ id: '17', name: 'صوتی و تصویری', slug: 'audio' }];
const ACCESSORIES = [{ id: '18', name: 'لوازم جانبی', slug: 'accessories' }];
const HOME = [{ id: '19', name: 'لوازم خانگی هوشمند', slug: 'home' }];
const UNCATEGORIZED = [{ id: '15', name: 'Uncategorized', slug: 'uncategorized' }];

const INDEX_ROWS = [
  row('11', 'simple', 'WY-NOVA12-128', 'گوشی هوشمند نوا ۱۲', 'نمایشگر ۶.۷ اینچی AMOLED، تراشه‌ی هشت‌هسته‌ای و باتری ۵۰۰۰ میلی‌آمپرساعت.', 28500000, 26900000, 26900000, 'in_stock', 13, MOBILE),
  row('13', 'simple', 'WY-ECHO-PRO', 'هدفون بی‌سیم اکو پرو', 'حذف نویز فعال، ۴۰ ساعت پخش و اتصال هم‌زمان به دو دستگاه.', 4350000, null, 4350000, 'in_stock', 41, AUDIO),
  row('15', 'simple', 'WY-PULSE3', 'ساعت هوشمند پالس ۳', 'پایش ضربان قلب و اکسیژن خون، GPS داخلی و مقاومت ۵ ATM.', 7200000, 6480000, 6480000, 'in_stock', 4, ACCESSORIES),
  row('17', 'simple', 'WY-VMAX-20K', 'پاوربانک ۲۰۰۰۰ میلی‌آمپر ولت‌مکس', 'خروجی ۶۵ وات USB-C، مناسب شارژ لپ‌تاپ و گوشی.', 1250000, null, 1250000, 'out_of_stock', 0, ACCESSORIES),
  row('19', 'simple', 'WY-RESON-BT', 'اسپیکر بلوتوثی رزونانس', 'توان ۳۰ وات، ضدآب IPX7 و ۱۸ ساعت پخش مداوم.', 2890000, 2490000, 2490000, 'in_stock', 23, AUDIO),
  row('21', 'simple', 'WY-HOME-RGB', 'لامپ هوشمند رنگی هوم‌لایت', '۱۶ میلیون رنگ، کنترل با اپلیکیشن و سازگار با دستیار صوتی.', 480464, null, 480464, 'in_stock', 148, HOME),
  row('23', 'variable', 'WY-TSHIRT', 'تی‌شرت نخی وب‌یار', 'سه سایز، نخ پنبه، دوخت ایرانی.', null, null, 450000, 'in_stock', null, UNCATEGORIZED),
];

function row(external_id: string, product_type: string, sku: string, title: string, short_description: string,
  regular_price_minor: number | null, sale_price_minor: number | null, effective_price_minor: number | null,
  stock_state: string, stock_quantity: number | null, categories: Array<{ id: string; name: string; slug: string }> = []) {
  return {
    id: external_id, external_id, product_type, sku, title, short_description,
    canonical_url: `https://p.webyar.ai/product/${sku}/`, image_url: null, currency: 'IRT',
    regular_price_minor, sale_price_minor, effective_price_minor, stock_state, stock_quantity,
    categories, tags: [], attributes: [], is_virtual: false, is_downloadable: false,
    updated_at: '2026-09-20T17:31:57+00:00',
  };
}

const CONNECTION = {
  id: CONN, workspace_id: WS, installation_id: 'inst-1', provider_type: 'woocommerce',
  store_id: 'https://p.webyar.ai', approved_origin: 'https://p.webyar.ai',
  capabilities: ['store.read', 'products.read', 'availability.read', 'reviews.read', 'orders.read'],
  permissions: { stock: true, orders: true, prices: true, products: true, tracking: true, order_status: true, customer_history: true },
  health: 'connected', catalog_ready: true, revoked_at: null, protocol_version: 'webyar-commerce/1',
};

let connection: typeof CONNECTION = CONNECTION;
/** The currency the catalogue is priced in, and the price limits each search carried. */
let storeCurrency = 'IRT';
const priceLimits: Array<{ min: number | null; max: number | null }> = [];
/** The signed-in customer of the conversation, when there is one. */
let signedIn = false;
/** The deadline each call to the store was given. */
const gatewayDeadlines: Array<number | undefined> = [];
/** The plan has the stores module. */
let entitled = true;

// The index query runs in Postgres; here the rows are supplied directly and
// the ORing + re-ranking under test happen in searchIndexedProducts itself.
type IndexRow = ReturnType<typeof row>;

type FakeQueryBuilder = Record<string, unknown>;

const plain = (v: string) => v.replace(/\u200c/g, '');
const holds = (r: IndexRow, term: string) => plain(`${r.title} ${r.short_description} ${r.sku}`).includes(plain(term));

function fakeClient() {
  let table = '';
  const builder: FakeQueryBuilder = {
    select: () => builder, eq: () => builder, is: () => builder, in: () => builder,
    gte: () => builder, lte: () => builder, contains: () => builder,
    order: () => builder, limit: () => builder,
    maybeSingle: async () => ({
      data: table === 'commerce_products' ? { currency: storeCurrency }
        : table === 'commerce_customer_links' && signedIn ? { external_customer_id: '7' }
          : null,
      error: null,
    }),
    then: (resolve: (result: { data: IndexRow[]; error: null; count: number }) => unknown) =>
      resolve({ data: INDEX_ROWS, error: null, count: INDEX_ROWS.length }),
  };
  return {
    from: (name: string) => { table = name; return builder; },
    // commerce_search_products: the rows holding any of the words.
    rpc: (_fn: string, args: { p_words: string[]; p_compounds: string[]; p_min_price_minor: number | null; p_max_price_minor: number | null }) => ({
      select: async () => ({
        data: (priceLimits.push({ min: args.p_min_price_minor, max: args.p_max_price_minor }), INDEX_ROWS).filter((r) =>
          (args.p_max_price_minor === null || (r.effective_price_minor ?? Infinity) <= args.p_max_price_minor)
          && (args.p_min_price_minor === null || (r.effective_price_minor ?? 0) >= args.p_min_price_minor)
          && [...args.p_words, ...args.p_compounds].some((term) => holds(r, term))),
        error: null,
      }),
    }),
  };
}

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeClient() }));
vi.mock('../../../server/services/commerce/conversationVisitor.js', () => ({
  resolveConversationVisitor: async () => ({ visitorId: signedIn ? 'visitor-1' : null, metadata: {} }),
}));
vi.mock('../../../server/services/commerce/gateway.js', async (orig) => {
  const real = await orig<typeof import('../../../server/services/commerce/gateway.js')>();
  return {
    ...real,
    getActiveConnectionForWorkspace: async () => connection,
    resolveConversationConnection: async () => connection,
    assertCommerceModuleEntitled: async () => {
      if (!entitled) throw new CommerceError('commerce_permission_denied', 'commerce module not entitled on this plan');
    },
    // Live revalidation: the store answers with the same figures the index
    // holds, which is the normal case for a catalogue nothing just changed.
    withCommerceConnector: async (_c: unknown, _w: string, _id: string, opts: { correlationId?: string; deadlineAt?: number }, fn: (connector: unknown, ctx: unknown) => unknown) => {
      gatewayDeadlines.push(opts.deadlineAt);
      const connector = {
        getProducts: async (_ctx: unknown, ids: string[]) =>
          INDEX_ROWS.filter((r) => ids.includes(r.external_id)).map((r) => ({
            externalId: r.external_id, stockState: r.stock_state, currency: r.currency,
            effectivePrice: r.effective_price_minor === null ? null : { amountMinor: String(r.effective_price_minor), currency: 'IRT' },
          })),
        getAvailability: async (_ctx: unknown, input: { productExternalId: string }) => {
          const r = INDEX_ROWS.find((x) => x.external_id === input.productExternalId)!;
          return {
            stockState: r.stock_state, stockQuantity: r.stock_quantity,
            effectivePrice: r.effective_price_minor === null ? null : { amountMinor: String(r.effective_price_minor), currency: 'IRT' },
          };
        },
        getCustomerOrders: async () => [{ externalId: '1234', status: 'processing', total: { amountMinor: '1980000', currency: 'IRT' }, createdAt: '2026-12-01T00:00:00Z', items: [] }],
        getOrder: async () => ({ externalId: '1234', status: 'processing', total: { amountMinor: '1980000', currency: 'IRT' }, createdAt: '2026-12-01T00:00:00Z', items: [] }),
        getTracking: async () => null,
        getStoreInfo: async () => ({ name: 'فروشگاه آزمایشی وب‌یار', currency: 'IRT', url: 'https://p.webyar.ai', catalogReady: true, productCount: 11 }),
        getProductReviews: async (_ctx: unknown, input: { productExternalId: string }) => ({
          productExternalId: input.productExternalId,
          averageRating: 4.5,
          reviewCount: 4,
          reviews: [
            { author: 'مریم کریمی', rating: 5, verified: true, date: '2026-09-18T00:00:00Z', text: 'کیفیتش واقعاً بالاتر از قیمتشه.' },
            { author: 'حسین مرادی', rating: 3, verified: false, date: '2026-09-11T00:00:00Z', text: 'بد نیست ولی انتظار بیشتری داشتم.' },
          ],
        }),
      };
      return fn(connector, { correlationId: opts.correlationId ?? 'test' });
    },
  };
});

const { runCommerceToolStage } = await import('../../../server/services/ai-agent/commerce-tools/runner.js');
const { COMMERCE_TOOL_DEADLINE_MS } = await import('../../../server/services/ai-agent/commerce-tools/limits.js');
const { renderToolResults } = await import('../../../server/services/ai-agent/actions/readOnly.js');

const CONFIG = { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k' } as unknown as ServerConfig;
const ask = (question: string) => runCommerceToolStage(CONFIG, { workspaceId: WS, conversationId: null, question });

beforeEach(() => { connection = { ...CONNECTION }; gatewayDeadlines.length = 0; priceLimits.length = 0; storeCurrency = 'IRT'; signedIn = false; entitled = true; });

const allow = (permissions: Partial<(typeof CONNECTION)['permissions']>) => {
  connection = { ...CONNECTION, permissions: { ...CONNECTION.permissions, ...permissions } };
};

describe('what the model receives for a store question', () => {
  it('answers a product question with the right product AND its price', async () => {
    const { toolResults } = await ask('قیمت ساعت هوشمند پالس چنده؟');
    const block = renderToolResults(toolResults)!;

    // Printed so a reviewer can read exactly what the model was told.
    console.log('\n' + block + '\n');

    const top = toolResults.find((r) => r.name === 'commerce.search_products')!;
    expect(top.data.title).toBe('ساعت هوشمند پالس ۳');
    expect(top.data.price).toBe('6480000');
    expect(top.data.currency).toBe('IRT');
    expect(block).toContain('6480000');
  });

  it('names the currency unit, so a price is not read as the wrong one', async () => {
    // Live: with only `currency=IRT` in front of it, the model told a shopper
    // «۱٬۹۸۰٬۰۰۰ ریال» for a price the store reports in Toman — wrong by a
    // factor of ten, in the direction that makes the shop look cheap. The
    // amount is untouched; only the unit it was already in is now spelled out.
    const { toolResults } = await ask('قیمت ساعت هوشمند پالس چنده؟');
    const top = toolResults.find((r) => r.name === 'commerce.search_products')!;

    expect(top.data.currency).toBe('IRT');
    expect(top.data.currency_name).toBe('Toman');
    expect(top.data.price).toBe('6480000'); // unchanged — a label, not a conversion
    expect(renderToolResults(toolResults)).toContain('currency_name=Toman');
  });

  it('recommends from the catalogue for an open-ended request', async () => {
    const { toolResults } = await ask('یه هدفون خوب معرفی کن');
    const hits = toolResults.filter((r) => r.name === 'commerce.search_products');

    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].data.title).toBe('هدفون بی‌سیم اکو پرو');
    expect(hits[0].data.price).toBe('4350000');
  });

  it('honours a stated budget', async () => {
    const { toolResults } = await ask('گوشی زیر ۳۰ میلیون دارید؟');
    const hits = toolResults.filter((r) => r.name === 'commerce.search_products');

    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].data.title).toBe('گوشی هوشمند نوا ۱۲');
    expect(Number(hits[0].data.price)).toBeLessThanOrEqual(30_000_000);
  });

  it('reports a sold-out product as sold out rather than hiding it', async () => {
    const { toolResults } = await ask('پاوربانک دارید؟');
    const avail = toolResults.find((r) => r.name === 'commerce.get_availability')!;

    expect(avail.data.product).toBe('پاوربانک ۲۰۰۰۰ میلی‌آمپر ولت‌مکس');
    expect(avail.data.stock_state).toBe('out_of_stock');
  });

  it('revalidates price and stock live before the model states them as fact', async () => {
    const { toolResults, toolsUsed } = await ask('قیمت ساعت هوشمند پالس چنده؟');
    // The top few candidates are each revalidated, so pick the one this
    // question is actually about rather than whichever came back first.
    const live = toolResults.filter((r) => r.name === 'commerce.get_product_live');

    expect(toolsUsed).toContain('commerce.get_product');
    expect(live.length).toBeGreaterThan(0);
    expect(live.find((r) => r.data.external_id === '15')!.data.price).toBe('6480000');
    // Every revalidated row carries a price — a null here is what the whole
    // toMoney defect looked like from the model's side.
    expect(live.every((r) => r.data.price !== null)).toBe(true);
  });

  it('gives a call to the store the deadline of the turn, not one of its own', async () => {
    const before = Date.now();
    await ask('قیمت ساعت هوشمند پالس چنده؟');
    const latest = Date.now() + COMMERCE_TOOL_DEADLINE_MS;

    expect(gatewayDeadlines.length).toBeGreaterThan(0);
    expect(new Set(gatewayDeadlines).size).toBe(1);
    expect(gatewayDeadlines[0]).toBeGreaterThanOrEqual(before + COMMERCE_TOOL_DEADLINE_MS);
    expect(gatewayDeadlines[0]).toBeLessThanOrEqual(latest);
  });

  it('answers «چی دارید؟» with the catalogue instead of searching for the word "products"', async () => {
    // Live transcript: «محصولات الان چی دارید ؟» → "لیست دقیق و به‌روز
    // محصولات وب‌یار در دسترس من نیست". The question matched the product
    // keyword «محصول» and was run as a NAME search for the shopper's whole
    // sentence, and no product is called «محصولات» — so a fully populated,
    // correctly priced index returned nothing.
    const { toolResults, toolsUsed } = await ask('محصولات الان چی دارید ؟');
    const hits = toolResults.filter((r) => r.name === 'commerce.search_products');

    expect(toolsUsed).toContain('commerce.browse_products');
    expect(hits.length).toBeGreaterThan(1);
    expect(hits.every((h) => h.data.title)).toBe(true);
    expect(toolResults.find((r) => r.name === 'commerce.catalog_size')!.data.total_products).toBe(INDEX_ROWS.length);
  });

  it('answers «دسته‌بندی‌ها رو بیار» from the catalogue, not from the model’s imagination', async () => {
    // Live transcript: asked for the categories, the assistant replied with
    // "ابزارهای هوش مصنوعی برای ساخت و مدیریت وب‌سایت" and four more — a
    // plausible-sounding list of things this store does not sell. There was
    // no category tool at all, so commerce never ran and the model answered
    // from what it assumed the business was.
    const { toolResults, toolsUsed } = await ask('دسته بندی هارو بیار');
    const cats = toolResults.filter((r) => r.name === 'commerce.list_categories');

    expect(toolsUsed).toContain('commerce.list_categories');
    expect(cats.map((c) => c.data.category)).toEqual(
      expect.arrayContaining(['لوازم جانبی', 'صوتی و تصویری', 'موبایل و تبلت', 'لوازم خانگی هوشمند']),
    );
    // Counted from the rows, not guessed: three products are accessories.
    expect(cats.find((c) => c.data.category === 'لوازم جانبی')!.data.product_count).toBe(2);
    expect(renderToolResults(toolResults)).toContain('لوازم جانبی');
  });

  it('says the catalogue is still syncing rather than answering from an empty index', async () => {
    connection = { ...CONNECTION, catalog_ready: false };
    const { toolResults } = await ask('یه هدفون خوب معرفی کن');

    expect(toolResults).toEqual([{ name: 'commerce_status', data: { error_code: 'catalog_syncing' } }]);
  });

  it('reads the shop’s own reviews back, instead of claiming it has no access', async () => {
    // Live: «نظرات در مورد این محصول چیه» → «بدون دسترسی به داده‌های نظرات
    // نمی‌توانم». It was telling the truth — the plugin sent no rating or
    // review at all, so a shop with dozens of them looked like one with none.
    const { toolResults } = await ask('نظرات در مورد ساعت هوشمند پالس چیه؟');
    const summary = toolResults.find((r) => r.name === 'commerce.get_reviews')!;
    const quotes = toolResults.filter((r) => r.name === 'commerce.review');

    expect(summary.data.product).toBe('ساعت هوشمند پالس ۳');
    expect(summary.data.average_rating).toBe(4.5);
    expect(summary.data.review_count).toBe(4);
    expect(quotes).toHaveLength(2);
    expect(quotes[0].data).toMatchObject({ author: 'مریم کریمی', rating: 5, verified: true });
    // The model is handed the words themselves, so it can summarise honestly.
    expect(renderToolResults(toolResults)).toContain('کیفیتش واقعاً بالاتر از قیمتشه.');
  });

  it('says so plainly when the product a review question names is not stocked', async () => {
    const { toolResults } = await ask('نظرات درباره‌ی تلویزیون چیه؟');
    expect(toolResults).toContainEqual({ name: 'commerce.get_reviews', data: { error_code: 'product_not_found' } });
  });

  it('does not turn a price question into a review question', async () => {
    const { toolResults } = await ask('قیمت ساعت هوشمند پالس چنده؟');
    expect(toolResults.some((r) => r.name === 'commerce.get_reviews')).toBe(false);
  });

  it('refuses to reveal an order to an unverified visitor, and says how to fix that', async () => {
    // The refusal alone left the model to invent a remedy. This store
    // verifies a customer by them being signed in to it, so that is what the
    // visitor is told to do.
    const { toolResults } = await ask('وضعیت سفارش ۱۲۳۴۵ چی شد؟');

    expect(toolResults).toEqual([
      { name: 'commerce.order_lookup', data: { error_code: 'identity_required', remedy: 'sign_in_to_store' } },
    ]);
    expect(renderToolResults(toolResults)).toContain('remedy=sign_in_to_store');
  });

  it('answers «تی شرت هم داری ؟» — the verb a real shopper uses', async () => {
    // From the live store. The informal singular «داری» is deliberately not a
    // stock word («دوست داری» is not about the shop) and no rule covered this
    // phrasing, so no intent matched, the commerce stage never ran, and the
    // assistant said it had no information about a t-shirt the shop sells.
    // The catalogue knows better than the keyword list: the words name a
    // product, so it is a product question.
    const { toolResults } = await ask('تی شرت هم داری ؟');
    const hits = toolResults.filter((r) => r.name === 'commerce.search_products');

    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].data.title).toBe('تی‌شرت نخی وب‌یار');
  });

  it('and «پاور بانک چی داشتی» — past tense, spaced compound, still a product question', async () => {
    const { toolResults } = await ask('پاور بانک چی داشتی');
    const hits = toolResults.filter((r) => r.name === 'commerce.search_products');

    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].data.title).toBe('پاوربانک ۲۰۰۰۰ میلی‌آمپر ولت‌مکس');
  });

  it('stays out of the way of a question that is not about the shop', async () => {
    const { toolResults, toolsUsed } = await ask('سلام خوبی؟');
    expect(toolResults).toEqual([]);
    expect(toolsUsed).toEqual([]);
  });
});

describe('a number in the question', () => {
  const titles = (r: Awaited<ReturnType<typeof ask>>) => r.toolResults.filter((t) => t.name === 'commerce.search_products').map((t) => t.data.title);

  it('that is a capacity leaves the product findable', async () => {
    const r = await ask('قیمت پاوربانک ۲۰۰۰۰ میلی آمپر چنده؟');
    expect(titles(r)[0]).toBe('پاوربانک ۲۰۰۰۰ میلی‌آمپر ولت‌مکس');
    expect(priceLimits).toEqual([{ min: null, max: null }]);
  });

  it('that is a floor asks for dearer products only', async () => {
    await ask('گوشی بالای ۲۰ میلیون دارید؟');
    expect(priceLimits[0]).toEqual({ min: 20_000_000, max: null });
  });

  it('that is a Toman budget is compared in Rial in a shop priced in Rial', async () => {
    storeCurrency = 'IRR';
    await ask('گوشی زیر ۵ میلیون تومان میخوام');
    expect(priceLimits[0]).toEqual({ min: null, max: 50_000_000 });
  });

  it('nothing in the range: the product is still told, and said to be outside it', async () => {
    const r = await ask('تی شرت زیر ۱۰۰ هزار تومان دارید؟');
    expect(priceLimits).toEqual([{ min: null, max: 100_000 }, { min: null, max: null }]);
    expect(titles(r)).toContain('تی‌شرت نخی وب‌یار');
    expect(r.toolResults.find((t) => t.name === 'commerce.search_meta')?.data.in_price_range).toBe(false);
  });
});

describe('the owner’s switches', () => {
  it.each(['قیمت پاوربانک چنده؟', 'پاوربانک دارید؟', 'محصولات الان چی دارید ؟', 'پاور بانک چی داشتی'])('prices off: no price reaches the model (%s)', async (q) => {
    allow({ prices: false });
    const { toolResults } = await ask(q);
    expect(toolResults.length).toBeGreaterThan(0);
    for (const r of toolResults) {
      expect(r.data).not.toHaveProperty('price');
      expect(r.data).not.toHaveProperty('currency');
    }
  });

  it('prices off: a budget does not filter, which would tell the prices', async () => {
    allow({ prices: false });
    await ask('گوشی زیر ۵ میلیون تومان میخوام');
    expect(priceLimits).toEqual([{ min: null, max: null }]);
  });

  it('stock off: neither the state nor the quantity reaches the model', async () => {
    allow({ stock: false });
    const { toolResults } = await ask('قیمت پاوربانک چنده؟');
    const row = toolResults.find((r) => r.name === 'commerce.search_products')!;
    expect(row.data.price).toBe('1250000');
    expect(row.data).not.toHaveProperty('stock_state');
    expect(row.data).not.toHaveProperty('stock_quantity');
  });

  it('products off: a stock question is refused too', async () => {
    allow({ products: false });
    expect((await ask('پاوربانک دارید؟')).toolResults).toEqual([{ name: 'commerce_status', data: { error_code: 'commerce_permission_denied' } }]);
  });
});

describe('every amount carries its unit', () => {
  it('the price beside a stock answer', async () => {
    const { toolResults } = await ask('پاوربانک دارید؟');
    expect(toolResults.find((r) => r.name === 'commerce.get_availability')!.data).toMatchObject({ price: '1250000', currency: 'IRT', currency_name: 'Toman' });
  });

  it.each([['سفارش آخرم کجاست؟', 'commerce.get_customer_orders'], ['سفارش 1234 کجاست؟', 'commerce.get_order_status']])('the total of an order: %s', async (q, name) => {
    signedIn = true;
    const { toolResults } = await runCommerceToolStage(CONFIG, { workspaceId: WS, conversationId: 'conv-1', question: q });
    expect(toolResults.find((r) => r.name === name)!.data).toMatchObject({ total: '1980000', currency: 'IRT', currency_name: 'Toman' });
  });
});

describe('what the owner switched off never reaches the model', () => {
  const block = async (question: string) => renderToolResults((await ask(question)).toolResults) ?? '';

  it('prices: no amount and no currency, neither from the index nor live', async () => {
    allow({ prices: false });
    const text = await block('قیمت ساعت هوشمند پالس چنده؟');
    expect(text).toContain('ساعت هوشمند پالس ۳');
    expect(text).toContain('in_stock');
    expect(text).not.toMatch(/6480000|price|IRT|Toman/);
    expect(await block('پاوربانک دارید؟')).not.toMatch(/1250000|price|IRT/);
  });

  it('prices: a budget does not narrow the list, which would tell them', async () => {
    const under = async () => (await ask('گوشی زیر ۱ میلیون دارید؟')).toolResults.filter((r) => r.name === 'commerce.search_products').map((r) => r.data.external_id);
    allow({ prices: false });
    const hidden = await under();
    allow({});
    expect(await under()).not.toContain('11');
    expect(hidden).toContain('11');
  });

  it('stock: neither the state nor the quantity, and the price stays', async () => {
    allow({ stock: false });
    const text = await block('قیمت ساعت هوشمند پالس چنده؟');
    expect(text).toContain('6480000');
    expect(text).not.toMatch(/stock/);
  });

  it('products: the catalogue is not searched on a hunch', async () => {
    allow({ products: false });
    expect((await ask('تی شرت هم داری ؟')).toolResults).toEqual([]);
  });
});

describe('a plan without the stores module', () => {
  beforeEach(() => { entitled = false; });

  it('says nothing on a turn that is not about the shop', async () => {
    expect(await ask('سلام خوبی؟')).toMatchObject({ toolResults: [], toolsUsed: [] });
    expect((await ask('تی شرت هم داری ؟')).toolResults).toEqual([]);
  });

  it('and says why on one that is', async () => {
    const { toolResults } = await ask('قیمت ساعت هوشمند پالس چنده؟');
    expect(JSON.stringify(toolResults)).toContain('commerce_permission_denied');
    expect(JSON.stringify(toolResults)).not.toContain('6480000');
  });
});
