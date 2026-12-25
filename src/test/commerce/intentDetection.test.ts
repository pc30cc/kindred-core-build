/**
 * Deterministic commerce-intent detection against the exact acceptance
 * scenario phrases from the spec (Persian). Model output is never
 * authorization — intent/filter extraction here is regex-based and
 * auditable, not an LLM guess (docs/commerce/ARCHITECTURE.md §AI
 * integration model).
 */
import { describe, it, expect } from 'vitest';
import { detectCommerceIntent, priceLimitsForStore } from '../../../server/services/ai-agent/commerce-tools/intent.js';
import { buildSearchTerms } from '../../../server/services/commerce/productIndex.js';

describe('commerce intent detection', () => {
  it('Scenario B — "این محصول موجوده؟" is a commerce availability question (routed via search since it names "this product", not a specific SKU)', () => {
    const intent = detectCommerceIntent('این محصول موجوده؟');
    expect(['get_availability', 'search_products']).toContain(intent.kind);
  });

  it('a bare availability phrase with no product-ish keyword is a direct availability check', () => {
    const intent = detectCommerceIntent('موجوده؟');
    expect(intent.kind).toBe('get_availability');
  });

  it('Scenario C — product discovery with a price ceiling in Toman', () => {
    // The `.replace('۵', '5')` that used to sit here was papering over the
    // bug below: a Persian keyboard types ۵, and the extractor could not read it.
    const intent = detectCommerceIntent('یک محصول مشکی تا ۵ میلیون معرفی کن');
    expect(intent.kind).toBe('search_products');
    if (intent.kind === 'search_products') {
      expect(intent.filters.attributes?.color).toBe('black');
      expect(intent.filters.maxPrice?.amountMinor).toBe('5000000');
    }
  });

  it('Scenario D — variant-qualified availability ("سایز 43 این مدل موجوده؟")', () => {
    const intent = detectCommerceIntent('سایز 43 این مدل موجوده؟');
    expect(intent.kind).toBe('search_products');
    if (intent.kind === 'search_products') {
      expect(intent.filters.attributes?.size).toBe('43');
    }
  });

  it('full example — black shoe, size 43, under 5 million', () => {
    const intent = detectCommerceIntent('یه کفش مردونه مشکی سایز 43 تا 5 میلیون میخوام');
    expect(intent.kind).toBe('search_products');
    if (intent.kind === 'search_products') {
      expect(intent.filters.attributes?.color).toBe('black');
      expect(intent.filters.attributes?.size).toBe('43');
      expect(intent.filters.maxPrice?.amountMinor).toBe('5000000');
    }
  });

  it('Scenario F — "سفارش آخرم کجاست؟" is an order-status question with no order number', () => {
    const intent = detectCommerceIntent('سفارش آخرم کجاست؟');
    expect(intent.kind).toBe('order_status');
  });

  it('Scenario G — "سفارش 1234 کجاست؟" extracts the order number', () => {
    const intent = detectCommerceIntent('سفارش 1234 کجاست؟');
    expect(intent.kind).toBe('order_lookup');
    if (intent.kind === 'order_lookup') {
      expect(intent.orderNumber).toBe('1234');
    }
  });

  it('English order tracking phrasing', () => {
    const intent = detectCommerceIntent('where is my order');
    expect(intent.kind).toBe('order_status');
  });

  it('unrelated small talk has no commerce intent', () => {
    expect(detectCommerceIntent('سلام، خوبی؟').kind).toBe('none');
    expect(detectCommerceIntent('what are your business hours').kind).toBe('none');
    expect(detectCommerceIntent('').kind).toBe('none');
  });
});

describe('Persian-keyboard digits', () => {
  // The plugin's whole admin UI is Persian and the shoppers it serves type on
  // Persian keyboards, so ۴۳ — not 43 — is the ordinary input. Every numeric
  // extractor here is built on `\d`, which matches ASCII only, so without
  // normalization the structured filters silently came back empty: the
  // assistant would answer a "under 5 million" question with products over
  // budget, and a "size 43" question with every size in the catalogue.

  it('reads a price ceiling written with Persian digits', () => {
    const intent = detectCommerceIntent('گوشی زیر ۵ میلیون تومان میخوام');
    expect(intent.kind).toBe('search_products');
    if (intent.kind === 'search_products') expect(intent.filters.maxPrice?.amountMinor).toBe('5000000');
  });

  it('reads a size written with Persian digits', () => {
    const intent = detectCommerceIntent('این کفش سایز ۴۳ مشکی موجوده؟');
    expect(intent.kind).toBe('search_products');
    if (intent.kind === 'search_products') {
      expect(intent.filters.attributes?.size).toBe('43');
      expect(intent.filters.attributes?.color).toBe('black');
    }
  });

  it('looks up an order number written with Persian digits', () => {
    const intent = detectCommerceIntent('وضعیت سفارش ۱۲۳۴۵ چی شد؟');
    expect(intent.kind).toBe('order_lookup');
    if (intent.kind === 'order_lookup') expect(intent.orderNumber).toBe('12345');
  });

  it('reads Arabic-Indic digits too', () => {
    const intent = detectCommerceIntent('قیمت زیر ٣٠٠ هزار تومان');
    expect(intent.kind).toBe('search_products');
    if (intent.kind === 'search_products') expect(intent.filters.maxPrice?.amountMinor).toBe('300000');
  });

  it('hands the shopper’s original text to full-text search, digits untouched', () => {
    // The index's search_text column holds whatever the STORE typed, so
    // rewriting the shopper's digits here could only cost us matches.
    const intent = detectCommerceIntent('قیمت گوشی ۱۳ پرو');
    expect(intent.kind).toBe('search_products');
    if (intent.kind === 'search_products') expect(intent.filters.text).toContain('۱۳');
  });
});

describe('«… دارید؟» — how a shopper actually asks for stock', () => {
  // Before this, «پاوربانک دارید؟» produced NO commerce intent at all: the
  // keyword list knew موجود but not دارید, and a store that sells power banks
  // was invisible for the single most ordinary question it receives.

  it('treats a bare “do you have X?” as an availability question', () => {
    expect(detectCommerceIntent('پاوربانک دارید؟').kind).toBe('get_availability');
    expect(detectCommerceIntent('این مدل رو می‌فروشید؟').kind).toBe('get_availability');
  });

  it('keeps a stated budget as a search, not a stock check', () => {
    // Routing this to the single-product availability path would silently
    // throw away the ceiling the shopper just named.
    const intent = detectCommerceIntent('گوشی زیر ۳۰ میلیون دارید؟');
    expect(intent.kind).toBe('search_products');
    if (intent.kind === 'search_products') expect(intent.filters.maxPrice?.amountMinor).toBe('30000000');
  });

  it('does not read the singular «داری» as a stock question', () => {
    // «دوست داری» is not about the catalogue.
    expect(detectCommerceIntent('دوست داری کمکم کنی؟').kind).toBe('none');
  });

  it('reads «چی دارید؟» as browse the catalogue, not search for a product named "what"', () => {
    // From the live transcript. «محصولات الان چی دارید ؟» matched the product
    // keyword «محصول» and became a name search for the whole sentence, which
    // no product matches — so a full index answered nothing.
    for (const q of ['محصولات الان چی دارید ؟', 'چیا دارین؟', 'لیست محصولات رو بده', 'what do you sell?']) {
      expect(detectCommerceIntent(q).kind).toBe('browse_products');
    }
  });

  it('reads a request for the categories as one', () => {
    // Spelled with a space, with a نیم‌فاصله, and in English.
    for (const q of ['دسته بندی هارو بیار', 'دسته‌بندی‌های فروشگاه چیه؟', 'what categories do you have?']) {
      expect(detectCommerceIntent(q).kind).toBe('list_categories');
    }
  });

  it('does not swallow an ordinary product question into browsing', () => {
    // «دارید» appears in all of these; only the «چی دارید» shape is a browse.
    expect(detectCommerceIntent('پاور بانک دارید ؟').kind).toBe('get_availability');
    expect(detectCommerceIntent('قیمت ساعت هوشمند پالس چنده؟').kind).toBe('search_products');
    expect(detectCommerceIntent('یه هدفون خوب معرفی کن').kind).toBe('search_products');
  });

  it('answers shop questions about the shop, not about a product’s stock', () => {
    // These all end in «دارید؟» too, so they have to be claimed before the
    // availability branch or they come back as some product's stock level.
    for (const q of ['ساعت کاری دارید؟', 'ساعات کاری فروشگاه چیه؟', 'شعبه‌ی حضوری دارید؟', 'نمایندگی در شیراز دارید؟']) {
      expect(detectCommerceIntent(q).kind).toBe('store_info');
    }
  });
});


describe('the track-order row’s first message (t2 home, simpleTrackOrderMessage)', () => {
  // The widget sends exactly these strings; each must reach the order tools.
  it.each(['پیگیری سفارشم', 'Track my order', 'Siparişimi takip et'])('«%s» → order_status', (text) => {
    expect(detectCommerceIntent(text)).toEqual({ kind: 'order_status' });
  });
});

describe('which numbers are a price', () => {
  const limits = (q: string) => {
    const intent = detectCommerceIntent(q);
    if (intent.kind !== 'search_products') return { kind: intent.kind };
    return {
      ...(intent.filters.minPrice ? { min: Number(intent.filters.minPrice.amountMinor), minUnit: intent.filters.minPrice.currency } : {}),
      ...(intent.filters.maxPrice ? { max: Number(intent.filters.maxPrice.amountMinor), maxUnit: intent.filters.maxPrice.currency } : {}),
    };
  };

  it.each([
    'قیمت لپ تاپ RTX 4090 چنده؟',
    'قیمت گوشی مدل 2024 چنده؟',
    'قیمت محصول کد 10234',
    'قیمت پاوربانک ۲۰۰۰۰ میلی آمپر چنده؟',
    'قیمت پاوربانک ۲۰ هزار میلی‌آمپر چنده؟',
    'قیمت پاوربانک زیر ۲۰۰۰۰ میلی آمپر',
    'قیمت لامپ ۱۶ میلیون رنگ چنده؟',
    'price of RTX 4090?',
    'price of the Sony WH-1000XM5',
    'price of a 20000mAh power bank',
    'RTX 4090 fiyatı nedir?',
    'price of a 4K TV',
    'iPhone 15 Pro Max 2024 price',
  ])('a model, a capacity, a year or a code is not: %s', (q) => {
    expect(limits(q)).toEqual({});
  });

  it('a capacity does not turn a stock question into a priced search', () => {
    expect(detectCommerceIntent('پاوربانک ۲۰۰۰۰ میلی آمپر دارید؟').kind).toBe('get_availability');
  });

  it.each([
    ['گوشی زیر ۵ میلیون تومان میخوام', { max: 5_000_000, maxUnit: 'IRT' }],
    ['گوشی زیر ۵۰ میلیون ریال میخوام', { max: 50_000_000, maxUnit: 'IRR' }],
    ['قیمت گوشی تا ۵۰۰۰۰۰۰', { max: 5_000_000, maxUnit: '' }],
    ['گوشی تا ۱٬۵۰۰٬۰۰۰ تومان میخوام', { max: 1_500_000, maxUnit: 'IRT' }],
    ['یه گوشی ۲۰ میلیونی میخوام', { max: 20_000_000, maxUnit: '' }],
    ['لپ تاپ RTX 4090 کمتر از ۱.۵ میلیارد تومان دارید؟', { max: 1_500_000_000, maxUnit: 'IRT' }],
    ['زیر ۱۰ میلیون دوربین میخوام', { max: 10_000_000, maxUnit: '' }],
    ['تا ۵ میلیون ساعت هوشمند میخوام', { max: 5_000_000, maxUnit: '' }],
    ['گوشی زیر ۱ میلیون و ۵۰۰ هزار ریال میخوام', { max: 1_500_000, maxUnit: 'IRR' }],
    ['گوشی زیر ۲ میلیارد و ۵۰۰ میلیون ریال میخوام', { max: 2_500_000_000, maxUnit: 'IRR' }],
    ['گوشی زیر ۲ میلیون و پانصد هزار تومن میخوام', { max: 2_500_000, maxUnit: 'IRT' }],
    ['گوشی زیر ۲ میلیون و نیم میخوام', { max: 2_500_000, maxUnit: '' }],
    ['گوشی زیر ۲/۵ میلیون تومان میخوام', { max: 2_500_000, maxUnit: 'IRT' }],
    ['قیمت گوشی زیر ۱،۵۰۰،۰۰۰ تومان', { max: 1_500_000, maxUnit: 'IRT' }],
    ['قیمت گوشی زیر ۱/۵۰۰/۰۰۰ تومان', { max: 1_500_000, maxUnit: 'IRT' }],
    ['قیمت آیفون ۱۳ تا ۲۰ میلیون', { max: 20_000_000, maxUnit: '' }],
    ['1.500,00 TL altında telefon fiyatı', { max: 1500, maxUnit: 'TRY' }],
    ['phones under $500 price', { max: 500, maxUnit: 'USD' }],
    ['phone price up to 1,500 dollars', { max: 1500, maxUnit: 'USD' }],
    ['5000 TL altında telefon fiyatı', { max: 5000, maxUnit: 'TRY' }],
    ["5000 TL'ye kadar telefon fiyatı", { max: 5000, maxUnit: 'TRY' }],
    ['en fazla 5.000 TL telefon arıyorum', { max: 5000, maxUnit: 'TRY' }],
  ])('a ceiling: %s', (q, expected) => {
    expect(limits(q)).toEqual(expected);
  });

  it.each([
    ['گوشی بالای ۲۰ میلیون دارید؟', { min: 20_000_000, minUnit: '' }],
    ['گوشی بیشتر از ۲۰ میلیون تومان میخوام', { min: 20_000_000, minUnit: 'IRT' }],
    ['قیمت گوشی از ۲۰ میلیون به بالا', { min: 20_000_000, minUnit: '' }],
    ['phones over 1000 dollars price', { min: 1000, minUnit: 'USD' }],
    ['5000 TL üzeri telefon fiyatı', { min: 5000, minUnit: 'TRY' }],
  ])('a floor is a floor, never a ceiling: %s', (q, expected) => {
    expect(limits(q)).toEqual(expected);
  });

  it.each([
    ['گوشی بین ۵ تا ۱۰ میلیون تومان میخوام', { min: 5_000_000, minUnit: 'IRT', max: 10_000_000, maxUnit: 'IRT' }],
    ['گوشی از ۵۰۰ هزار تا ۲ میلیون میخوام', { min: 500_000, minUnit: '', max: 2_000_000, maxUnit: '' }],
    ['ürün fiyatı 500 TL ile 1000 TL arası', { min: 500, minUnit: 'TRY', max: 1000, maxUnit: 'TRY' }],
    ['shoes price $50-$100', { min: 50, minUnit: 'USD', max: 100, maxUnit: 'USD' }],
    ['price of phones between 500 and 1000 dollars', { min: 500, minUnit: 'USD', max: 1000, maxUnit: 'USD' }],
  ])('a range: %s', (q, expected) => {
    expect(limits(q)).toEqual(expected);
  });
});

describe('a stated limit in the store’s own currency', () => {
  const max = (amountMinor: string, currency: string, text = 'گوشی') => ({ text, maxPrice: { amountMinor, currency } });

  it('Toman and Rial convert into each other', () => {
    expect(priceLimitsForStore(max('5000000', 'IRT'), 'IRR').maxPrice).toEqual({ amountMinor: '50000000', currency: 'IRR' });
    expect(priceLimitsForStore(max('50000000', 'IRR'), 'IRT').maxPrice).toEqual({ amountMinor: '5000000', currency: 'IRT' });
    expect(priceLimitsForStore(max('5000000', 'IRT'), 'IRT').maxPrice).toEqual({ amountMinor: '5000000', currency: 'IRT' });
  });

  it('a Persian amount with no unit is Toman in an Iranian store, the store’s unit elsewhere', () => {
    expect(priceLimitsForStore(max('5000000', ''), 'IRR').maxPrice?.amountMinor).toBe('50000000');
    expect(priceLimitsForStore(max('5000', ''), 'USD').maxPrice?.amountMinor).toBe('5000');
    expect(priceLimitsForStore(max('5000', '', 'phone'), 'IRR').maxPrice?.amountMinor).toBe('5000');
  });

  it('a limit in an unrelated currency filters nothing', () => {
    expect(priceLimitsForStore(max('5000000', 'IRT'), 'USD')).toEqual({});
    expect(priceLimitsForStore(max('500', 'USD', 'phone'), 'IRT')).toEqual({});
  });

  it('while the store’s currency is not known, nothing is filtered', () => {
    expect(priceLimitsForStore(max('5000000', 'IRT'), null)).toEqual({});
    expect(priceLimitsForStore(max('5000000', ''), '')).toEqual({});
  });

  it('a currency this list does not know converts nothing, and a Toman or Rial store by another code does', () => {
    expect(priceLimitsForStore(max('50', 'USD', 'shoes'), 'SEK')).toEqual({});
    expect(priceLimitsForStore(max('5000000', 'IRT'), 'RLS').maxPrice?.amountMinor).toBe('50000000');
    expect(priceLimitsForStore(max('50000000', 'IRR'), 'TOM').maxPrice?.amountMinor).toBe('5000000');
  });
});

describe('the questions the store guides give, and how customers really put them', () => {
  it.each([
    'سفارش من کجاست؟', 'کد رهگیری من چیه؟', 'مرسوله من کجاست؟', 'آخرین خریدم ارسال شد؟',
    'Where is my order?', 'Where is my last order?', 'Has my order shipped?', 'What is the tracking code of my order?', 'Can I track my package?',
    'Siparişim nerede?', 'Takip numaram nedir?', 'Paketim nerede?',
  ])('%s → order_status', (text) => {
    expect(detectCommerceIntent(text)).toEqual({ kind: 'order_status' });
  });

  it.each([
    'قیمت کیف چرمی چند است؟', 'کیف چرمی چنده؟', 'کیف چرمی چند تومنه؟',
    'What is the price of the leather bag?', 'How much is the leather bag?', 'What does the leather bag cost?',
    'Deri çantanın fiyatı nedir?', 'Deri çanta ne kadar?', 'Deri çanta kaç lira?',
    'این کیف چرمی چنده؟', 'White sneakers', 'the black one please',
  ])('%s → search_products', (text) => {
    expect(detectCommerceIntent(text).kind).toBe('search_products');
  });

  it.each([
    'هزینه ارسال چقدره؟', 'مدت گارانتی چقدره؟', 'شماره تماس شما چنده؟', 'بدهی من چقدره؟', 'Kargo ne kadar?', 'Borcum ne kadar?',
    'How much is shipping?', 'How much does it cost to ship to Berlin?', 'How much time does it take?', 'How much do I owe?',
    // «red» is inside nerede, sürede and credit; it is not a color there.
    'Mağazanız nerede?', 'Ne kadar sürede gelir?', 'Can I pay with a credit card?',
    // Nor is a name.
    'My name is James Brown', 'Are you open on Black Friday?', 'تلفن شما چنده؟', 'این مدل چنده؟', 'How much is this model?', 'What does your phone number cost to call?',
  ])('%s does not ask the store', (text) => {
    expect(detectCommerceIntent(text)).toEqual({ kind: 'none' });
  });

  it.each([
    'چنده؟', 'این چنده؟', 'سلام، همین یکی الان چنده؟', 'قیمتش چنده؟', 'قیمتش چقدره؟', 'قیمت لطفا', 'دونه‌ای چند تومنه؟',
    'How much is it?', 'how much does this one cost?', "What's the price?", 'price please', 'Bu ne kadar?', 'Tanesi ne kadar?', 'Bunun fiyatı ne kadar?', 'Kaç para?',
  ])('%s is about what was just said: there is nothing to look for', (text) => {
    expect(detectCommerceIntent(text)).toEqual({ kind: 'none' });
  });

  it.each(['این کیف چرمی چنده؟', 'تلفن همراه چنده؟', 'How much is an iPhone 15?', 'how much is the phone case?', 'Telefon kılıfı ne kadar?', 'مشکی چنده؟', 'زیر ۵ میلیون چنده؟'])(
    '%s names something to look for', (text) => {
      expect(detectCommerceIntent(text).kind).toBe('search_products');
    });

  it.each(['نظر خریداران دربارهٔ کیف چرمی چیست؟', 'نظرات کیف چرمی چیه؟', 'Deri çantanın müşteri yorumları nasıl?', 'Alıcı yorumu var mı?'])('%s → product_reviews', (text) => {
    expect(detectCommerceIntent(text).kind).toBe('product_reviews');
  });
});

it('the shop is searched for what a question names, not for the words around it', () => {
  expect(buildSearchTerms('How much does the blue one of these cost?')).toEqual(['blue']);
  expect(buildSearchTerms('همین گوشی الان چنده؟')).toEqual(['گوشی']);
});
