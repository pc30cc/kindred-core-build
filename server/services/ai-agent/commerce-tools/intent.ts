/**
 * Deterministic commerce-intent detection.
 *
 * This repo's AI Agent does not run a native multi-round tool-calling loop
 * (see docs/commerce/ARCHITECTURE.md §AI integration model) — commerce
 * tools are invoked from a fixed, bounded pre-generation stage, the same
 * way Knowledge Base retrieval is. Intent + structured filters are
 * extracted deterministically (regex/keyword heuristics, Persian +
 * English), never by asking the model to invent a tool call: model output
 * is never authorization (spec's core invariant).
 *
 * This is intentionally a heuristic, not an LLM call — it adds zero extra
 * provider latency/cost per turn. See the engineering report's Known
 * Limitations for the documented upgrade path (a structured-output
 * extraction call) if recall on more varied phrasing is needed later.
 */
import type { Money, ProductSearchFilters } from '../../../../shared/commerce/types.js';
import { namesSomething } from '../../commerce/productIndex.js';

export type CommerceIntent =
  | { kind: 'none' }
  | { kind: 'search_products'; filters: ProductSearchFilters }
  | { kind: 'get_availability'; text: string }
  | { kind: 'order_status' }
  | { kind: 'order_lookup'; orderNumber: string }
  | { kind: 'browse_products' }
  | { kind: 'product_reviews'; text: string }
  | { kind: 'list_categories' }
  | { kind: 'order_returns' }
  | { kind: 'store_info' };

// Turkish (sipariş/kargo/takip) is additive: it only ever turns "no intent"
// into an order question, never changes how a Persian or English one reads.
const ORDER_KEYWORDS = /سفارش|مرسوله|کد رهگیری|order status|\bmy (?:(?:last|latest|previous|recent|most recent) )?orders?\b|\bmy (?:package|parcel|shipment)\b|tracking (?:number|code)|sipariş|kargom|kargo takip|takip (?:no|numara|kod)|paketim/i;
const ORDER_NUMBER_RE = /(?:سفارش|order|sipariş)\D{0,15}#?\s*(\d{3,12})/i;
// Turkish puts the number first: «12345 numaralı sipariş», «#12345 siparişim».
const ORDER_NUMBER_BEFORE_RE = /#?(\d{3,12})\s*(?:numaralı|nolu|no'lu)?\s*sipariş/i;
// «مرجوعی من کجاست» / "my return status" / «iade durumum» — the customer's OWN
// returns, not the return POLICY (a knowledge-base question).
const RETURN_STATUS_KEYWORDS = /(?:مرجوعی|مرجوع|برگشت)\s*(?:من|ام|م\b)|وضعیت\s*(?:مرجوعی|مرجوع)|my returns?\b|return status|iade(?:m|lerim| durum)/i;
// "«X» دارید؟" is how a Persian shopper asks whether a store stocks
// something at all — far more common than the word موجود — and it used to
// produce no commerce intent whatsoever, so the store stayed invisible for
// the most ordinary question it receives. Bare «داری» is deliberately
// excluded: it is the second person singular that shows up in phrases like
// «دوست داری», which are not about stock.
const AVAILABILITY_KEYWORDS = /موجود(ه|است|ی)?|in stock|available\??|هست؟?$|دارید|دارین|می‌فروشید|میفروشید|stokta|stok var|var mı|mevcut mu|do you (?:have|sell|carry|stock)|have you got|got any/i;
// Checked BEFORE availability, so that the handful of «… دارید؟» questions
// that are about the shop rather than its catalogue — opening hours,
// branches, an address — do not get answered with a product's stock level.
export const STORE_INFO_KEYWORDS = /(?:نام|اسم)\s*(?:این\s*)?فروشگاه|(?:store|shop)\s*name|name of (?:this|the|your) (?:store|shop)|mağaza(?:nın)? adı|ساعا?ت کاری|فروشگاه شما کجاست|آدرس فروشگاه|شعبه|نمایندگی|store hours|about your store|çalışma saatleri|mağaza adresi/i;
// A shopper asking what the shop sells, rather than for one named thing.
// «محصولات الان چی دارید ؟» used to match PRODUCT_INTENT_KEYWORDS on the word
// «محصول» and be run as a NAME search for the word "products" — which matches
// no product in any catalogue, so the assistant answered that it had no list.
// The question is a request to browse, and browsing needs no text filter at
// all. Both of these are checked before the search branches below, because
// «چی دارید» also contains the availability word «دارید».
// «نظرات در مورد این محصول چیه» / «ریویو بخون» / «چند ستاره گرفته». Checked
// before the product branches, because a review question names a product too
// and would otherwise come back as a price.
// No `\b` anywhere in here: JavaScript word boundaries are ASCII-only, so
// «نظرات» followed by a space is NOT a boundary and the pattern silently
// missed the most obvious phrasing of all — «نظرات در مورد این محصول چیه».
// The plural/compound forms are listed instead, which also keeps «نظرت چیه»
// (the visitor asking the ASSISTANT's opinion) out of it.
const REVIEW_KEYWORDS = /نظرات|نظرها|نظرهای|نظر مشتری|نظر کاربر|نظر خریدار|ریویو|reviews?|امتیاز|چند ستاره|ستاره گرفته|rating|yorumlar|yorumları|(?:alıcı|müşteri) yorum|değerlendirme|kaç yıldız/i;
const BROWSE_KEYWORDS = /چی\s*(?:دارید|دارین|داری)|چیا\s*(?:دارید|دارین)|چه\s*محصولات|لیست\s*محصولات|همه[\s\u200c]*محصولات|محصولات\s*(?:شما|تون|خودتون)|what\s+(?:do\s+you\s+)?(?:have|sell)|product\s+list|show\s+me\s+(?:your\s+)?products|neler var|ne satıyorsunuz|ürünleriniz|ürün listesi/i;
// «دسته بندی», «دسته‌بندی» and «دسته‌بندی‌ها» — the space and the ZWNJ are
// both ordinary spellings of the same word.
const CATEGORY_KEYWORDS = /دسته[\s\u200c]*بندی|دسته[\s\u200c]*ها\b|categor(?:y|ies)|kategori/i;
const PRODUCT_INTENT_KEYWORDS = /محصول|کفش|لباس|قیمت|خرید|بخرم|می‌خوام|میخوام|می‌خواستم|میخواستم|معرفی کن|پیشنهاد|product|buy|price|recommend|looking for|ürün|fiyat|satın al|önerir misin|arıyorum/i;

// «کیف چرمی چنده؟», "how much is the leather bag?", «deri çanta ne kadar?»: a price asked for without the word itself.
// What sending costs, how long it takes, the shop's phone number or what somebody owes is not a product.
const PRICE_QUESTION = /چنده|چند\s*(?:است|هست|توم(?:ن|ان))|چقدره|how much (?:is|are|does|do|for)\b|what (?:does|do) .{1,60} cost|ne kadar(?!\s*s[üu]r)|kaç\s*(?:para|lira|tl)/i;
const NOT_A_PRODUCT = /ارسال|حمل و نقل|پست(?!ان)|پیک|تحویل|مدت|ساعت چند|شماره|تلفن[\s\u200c]*(?:تون|تان|شما|فروشگاه)|تماس|بدهی|\bship|deliver|postage|\bowe\b|my balance|kargo|gönderim|teslimat|zaman|bor[cç]u|phone (?:number|no)\b|your phone\b|telefon(?:unuz| numara)/i;

const SIZE_RE = /سایز\s*(\d{2,3})|size\s*(\d{2,3})/i;

const COLOR_MAP: Record<string, string> = {
  'مشکی': 'black', 'سیاه': 'black', 'سفید': 'white', 'قرمز': 'red',
  'آبی': 'blue', 'سبز': 'green', 'زرد': 'yellow', 'خاکستری': 'gray',
  'قهوه‌ای': 'brown', 'صورتی': 'pink', 'بنفش': 'purple',
  black: 'black', white: 'white', red: 'red', blue: 'blue',
  green: 'green', yellow: 'yellow', gray: 'gray', brown: 'brown',
};

/**
 * Persian (۰-۹) and Arabic-Indic (٠-٩) digits → ASCII, so the numeric
 * extractors below see something `\d` can match.
 *
 * A Persian keyboard produces ۴۳, not 43, so without this "سایز ۴۳" yielded
 * no size attribute, "زیر ۵ میلیون" no price ceiling, and "سفارش ۱۲۳۴۵" fell
 * back to a generic order-status answer instead of looking that order up.
 * Only the STRUCTURED extraction reads the normalized string — the free-text
 * query keeps the shopper's original characters, because the product index's
 * full-text column holds whatever digits the store itself typed.
 *
 * Group separators (',' and '٬') are left alone here; the price reading
 * (extractPriceLimits) joins them itself.
 */
function normalizeDigits(text: string): string {
  return text
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/٫/g, '.');
}

// ── The price range a shopper states ─────────────────────────────────
//
// A number is a price only when the shopper marks it as one: a currency
// beside it («۵۰۰۰۰۰ تومان», "$500"), a limit word («زیر», «بالای», "under",
// "altında"), or «میلیون» / «هزار» with no other unit after it. Every other
// number — a capacity, a model, a year, a product code — belongs to the
// product's name and never filters by price.

const NUMBER_RE = /(?<![\p{L}\p{N}.,٬_-])\d{1,3}(?:[,٬.]\d{3})+(?:[.,]\d{1,2})?(?![\p{N}])|(?<![\p{L}\p{N}.,٬_-])\d{1,13}(?:[.,]\d{1,2})?(?![\p{N}])/gu;
const GROUPED_RE = /^(\d{1,3}(?:[,٬.]\d{3})+)(?:[.,](\d{1,2}))?$/;
const GAP = '[\\s\\u200c]*';
const END = '(?![\\p{L}\\p{N}])';
const MULTIPLIERS: Array<[RegExp, number]> = [
  [new RegExp(`^${GAP}(?:میلیارد|billion|milyar)`, 'iu'), 1_000_000_000],
  [new RegExp(`^${GAP}(?:میلیون|ملیون|million|milyon)`, 'iu'), 1_000_000],
  [new RegExp(`^${GAP}(?:هزار|thousand${END}|bin${END}|k${END})`, 'iu'), 1_000],
];
const UNITS: Array<[RegExp, string]> = [
  [new RegExp(`^${GAP}ی?${GAP}(?:تومان|تومن|tomans?${END})`, 'iu'), 'IRT'],
  [new RegExp(`^${GAP}ی?${GAP}(?:ریال|rials?${END})`, 'iu'), 'IRR'],
  [new RegExp(`^${GAP}(?:\\$|دلار|dollars?|dolar|usd${END})`, 'iu'), 'USD'],
  [new RegExp(`^${GAP}(?:€|یورو|euros?|eur${END}|avro)`, 'iu'), 'EUR'],
  [new RegExp(`^${GAP}(?:₺|لیر|lira|tl${END})`, 'iu'), 'TRY'],
];
const SYMBOL_BEFORE: Record<string, string> = { $: 'USD', '€': 'EUR', '₺': 'TRY' };
/** «۵۰۰ هزار» after «۱ میلیون و»: the rest of one amount, in words or digits. */
const HALF_RE = new RegExp(`^${GAP}و${GAP}نیم`, 'u');
const HUNDREDS: Record<string, number> = { صد: 100, دویست: 200, سیصد: 300, چهارصد: 400, پانصد: 500, پونصد: 500, ششصد: 600, شیشصد: 600, هفتصد: 700, هشتصد: 800, نهصد: 900 };
const REST_RE = new RegExp(`^${GAP}(?:(?:و${GAP})?(\\d{1,3})${GAP}(?:هزار|thousand${END}|bin${END}|(میلیون|ملیون|milyon|million))|و${GAP}(${Object.keys(HUNDREDS).join('|')})(?:${GAP}هزار)?(?![\\p{L}\\p{N}]))`, 'iu');
/** What follows a quantity that is not money: «۲۰ هزار میلی‌آمپر», «۱۶ میلیون رنگ». */
const OTHER_UNIT_RE = new RegExp(`^${GAP}ی?${GAP}(?:(?:میلی${GAP}آمپر|میلی|آمپر|رنگ|رنگی|پیکسل|مگا${GAP}پیکسل|دور|روز|سال|ماه|لیتر|گرم|کیلو|کیلوگرم|متر|وات|ولت|گیگ|مگ|نفر|عدد|m?ah|(?:mega)?pixels?|mp|colou?rs?|renk|rpm|watts?|w|v|[kmgt]b|ml|k?g|[cm]?m|hours?|days?|years?|people|gün|devir|adet)${END}|تا${GAP}(?:دارید|دارین|می|موجود))`, 'iu');
const FILLER = `(?:(?:قیمت|مبلغ|حدود|حدودا|about|around|the|yaklaşık)${GAP})?[$€₺]?${GAP}$`;
const START = '(?<![\\p{L}\\p{N}])';
const UPPER_BEFORE_RE = new RegExp(`${START}(?:زیر|تا|حداکثر|نهایتا|نهایتاً|سقف|(?:کمتر|کم${GAP}تر|ارزان${GAP}تر|ارزون${GAP}تر|پایین${GAP}تر)${GAP}از|under|below|less than|cheaper than|up to|at most|within|max(?:imum)?|en fazla|en çok)${GAP}${FILLER}`, 'iu');
const LOWER_BEFORE_RE = new RegExp(`${START}(?:بالای|حداقل|(?:بیشتر|بیش|بالاتر|بالا${GAP}تر|گران${GAP}تر|گرون${GAP}تر)${GAP}از|over|above|more than|at least|starting (?:at|from)|min(?:imum)?|en az)${GAP}${FILLER}`, 'iu');
const UPPER_AFTER_RE = new RegExp(`^['’]?(?:y?[ea]${END}|d[ae]n${END})?${GAP}(?:به${GAP}پایین|or less|or under|alt[ıi]|kadar|daha (?:az|ucuz)|ucuz)`, 'iu');
const LOWER_AFTER_RE = new RegExp(`^['’]?(?:d[ae]n${END})?${GAP}(?:به${GAP}بالا|or more|and (?:up|above|over)|üzeri|üst[üu]|(?:daha )?(?:fazla|pahalı))`, 'iu');
/** The words that open a range: «بین ۵ تا ۱۰ میلیون», "from 500 to 1000 dollars". */
const RANGE_OPEN_RE = new RegExp(`${START}(?:از|بین|between|from)${GAP}${FILLER}`, 'iu');
const RANGE_JOIN_RE = new RegExp(`^${GAP}(?:تا|الی|و|and|to|ile|-|–)${GAP}[$€₺]?${GAP}$`, 'iu');
/** …and the word that closes one: «500 ile 1000 TL arası». */
const RANGE_CLOSE_RE = new RegExp(`^${GAP}(?:aras[ıi]|aralığı)`, 'iu');
/** "max" and "min" name products too («iPhone 15 Pro Max»): with them the number has to say it is money. */
const NAME_CUE_RE = new RegExp(`${START}(?:max|min)${GAP}${FILLER}`, 'iu');
/** The longest limit phrase looked for on either side of a number. */
const CUE_WINDOW = 32;
const MAX_PRICE = 1e13;

interface PriceMention {
  value: number;
  /** 'IRT' | 'IRR' | 'USD' …, or '' when the shopper named no unit. */
  unit: string;
  scale: number;
  /** The number as typed, before «میلیون» or «هزار». */
  base: number;
  /** «میلیون», «هزار», "million": "4K" alone is a screen, not an amount. */
  spelled: boolean;
  digits: number;
  start: number;
  end: number;
}

function readMention(text: string, match: RegExpMatchArray): PriceMention | null {
  const raw = match[0];
  const start = match.index ?? 0;
  let end = start + raw.length;
  const grouped = raw.match(GROUPED_RE);
  let base = parseFloat(grouped ? `${grouped[1].replace(/[,٬.]/g, '')}.${grouped[2] ?? 0}` : raw.replace(',', '.'));
  if (!Number.isFinite(base)) return null;
  let rest = text.slice(end, end + CUE_WINDOW);
  let scale = 1;
  let spelled = false;
  for (const [re, factor] of MULTIPLIERS) {
    const m = rest.match(re);
    if (m) { scale = factor; spelled = !/k$/i.test(m[0]); end += m[0].length; rest = rest.slice(m[0].length); break; }
  }
  // «۱.۲۵۰ میلیون» is one and a quarter million, not 1,250 of them.
  if (scale >= 1_000_000 && /^\d{1,3}\.\d{3}$/.test(raw)) base = parseFloat(raw);
  let value = base * scale;
  if (scale >= 1_000_000) {
    const more = rest.match(HALF_RE) ?? rest.match(REST_RE);
    // Millions follow a billion only: «بین ۲۰ میلیون و ۳۰ میلیون» is two amounts.
    if (more && (!more[2] || scale > 1_000_000)) {
      if (more[1]) value += Number(more[1]) * (more[2] ? 1_000_000 : 1_000);
      else value += more[3] ? HUNDREDS[more[3]] * (scale / 1_000) : scale / 2;
      end += more[0].length;
      rest = rest.slice(more[0].length);
    }
  }
  let unit = SYMBOL_BEFORE[text.slice(0, start).trimEnd().slice(-1)] ?? '';
  for (const [re, code] of unit ? [] : UNITS) {
    const m = rest.match(re);
    if (m) { unit = code; end += m[0].length; rest = rest.slice(m[0].length); break; }
  }
  if (!unit) {
    if (OTHER_UNIT_RE.test(rest)) return null;
    // «1000XM5»: part of a longer code, not an amount.
    if (scale === 1 && /^[A-Za-z]/.test(rest)) return null;
  }
  return { value, base, unit, scale, spelled, digits: String(Math.trunc(base)).length, start, end };
}

/** Enough on its own to be an amount: a stated unit, a multiplier, or a long number. */
function looksLikeAmount(m: PriceMention): boolean {
  if (m.scale > 1) return true;
  if (m.unit && m.unit !== 'IRT' && m.unit !== 'IRR') return true;
  return m.digits >= 4;
}

export interface PriceLimits {
  minPrice?: Money;
  maxPrice?: Money;
}

/**
 * A Persian keyboard's other separators as the ones read here, each in its
 * place: «۱،۵۰۰،۰۰۰» and «۱/۵۰۰/۰۰۰» are groups, «۲/۵ میلیون» is two and a half.
 */
function plainSeparators(text: string): string {
  if (!/[\u0600-\u06FF]/.test(text)) return text;
  return text
    .replace(/(?<=\d)،(?=\d{3}(?!\d))/g, ',')
    .replace(/(?<![\d/.,])\d{1,3}(?:\/\d{3})+(?![\d/])/g, (m) => m.replace(/\//g, ','))
    .replace(/(?<![\d/.,])(\d{1,3})\/(\d{1,2})(?=[\s\u200c]*(?:میلیارد|میلیون|ملیون|هزار))/g, '$1.$2');
}

/** The price range in a (digit-normalized) question; empty when it states none. */
export function extractPriceLimits(question: string): PriceLimits {
  const text = plainSeparators(question);
  const mentions = [...text.matchAll(NUMBER_RE)].slice(0, 12)
    .map((m) => readMention(text, m))
    .filter((m): m is PriceMention => !!m && m.value > 0 && m.value <= MAX_PRICE);
  const money = (m: PriceMention, round: (n: number) => number): Money => ({ amountMinor: String(round(m.value)), currency: m.unit });

  for (let i = 0; i + 1 < mentions.length; i += 1) {
    const [low, high] = [mentions[i], mentions[i + 1]];
    if (!RANGE_JOIN_RE.test(text.slice(low.end, high.start)) || !looksLikeAmount(high)) continue;
    const marked = RANGE_OPEN_RE.test(text.slice(Math.max(0, low.start - CUE_WINDOW), low.start))
      || RANGE_CLOSE_RE.test(text.slice(high.end, high.end + CUE_WINDOW))
      // "$50-$100": two amounts of money side by side need no such word.
      || (low.unit !== '' && looksLikeAmount(low));
    if (!marked) continue;
    // «بین ۵ تا ۱۰ میلیون تومان»: the first number is in the second one's unit.
    if (low.scale === 1 && low.base < high.base) { low.value *= high.scale; low.scale = high.scale; }
    if (!low.unit) low.unit = high.unit;
    if (low.value <= high.value) return { minPrice: money(low, Math.floor), maxPrice: money(high, Math.ceil) };
  }

  const limits: PriceLimits = {};
  let bare: PriceMention | null = null;
  for (const m of mentions) {
    if (!looksLikeAmount(m)) continue;
    const before = text.slice(Math.max(0, m.start - CUE_WINDOW), m.start);
    const after = text.slice(m.end, m.end + CUE_WINDOW);
    if (!m.unit && !m.spelled && NAME_CUE_RE.test(before)) continue;
    if (LOWER_BEFORE_RE.test(before) || LOWER_AFTER_RE.test(after)) limits.minPrice ??= money(m, Math.floor);
    else if (UPPER_BEFORE_RE.test(before) || UPPER_AFTER_RE.test(after)) limits.maxPrice ??= money(m, Math.ceil);
    else if (m.unit || m.spelled) bare ??= m;
  }
  // «یه گوشی ۲۰ میلیونی میخوام»: a budget with no direction is what they can spend.
  if (bare && !limits.minPrice && !limits.maxPrice) limits.maxPrice = money(bare, Math.ceil);
  return limits;
}

/** How many Rials one unit of an Iranian store currency is. */
const RIALS_PER_UNIT: Record<string, number> = {
  IRR: 1, RLS: 1, RIAL: 1, IRT: 10, TMN: 10, TOM: 10, TOMAN: 10, IRHR: 1_000, IRHT: 10_000,
};

/**
 * The shopper's limits as amounts of the store's own currency, which is what
 * its prices are compared in. Toman and Rial convert into each other; a
 * Persian amount with no unit is Toman, the way prices are said, unless the
 * store sells in another currency. A limit in a currency that says nothing
 * about the store's prices is left out, and so is every limit while the
 * store's currency is not known: no filter is better than one ten times off. The store's own amounts are never
 * converted, here or anywhere.
 */
export function priceLimitsForStore(filters: { text?: string; minPrice?: Money; maxPrice?: Money }, storeCurrency: string | null | undefined): PriceLimits {
  const store = String(storeCurrency ?? '').trim().toUpperCase();
  const persian = /[\u0600-\u06FF]/.test(filters.text ?? '');
  const fit = (limit: Money | undefined, round: (n: number) => number): Money | undefined => {
    if (!limit || !store) return undefined;
    const said = limit.currency || (persian && RIALS_PER_UNIT[store] ? 'IRT' : store);
    if (said === store) return { amountMinor: limit.amountMinor, currency: store };
    const from = RIALS_PER_UNIT[said];
    const to = RIALS_PER_UNIT[store];
    if (from && to) return { amountMinor: String(round((Number(limit.amountMinor) * from) / to)), currency: store };
    return undefined;
  };
  const minPrice = fit(filters.minPrice, Math.floor);
  const maxPrice = fit(filters.maxPrice, Math.ceil);
  return { ...(minPrice ? { minPrice } : {}), ...(maxPrice ? { maxPrice } : {}) };
}

function extractAttributes(text: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const sizeMatch = text.match(SIZE_RE);
  if (sizeMatch) attrs.size = sizeMatch[1] || sizeMatch[2];
  // A phone writes a message's first letter as a capital («White sneakers»);
  // anywhere else a capital is as often a name (James Brown, Black Friday).
  const plain = text.charAt(0).toLowerCase() + text.slice(1);
  for (const [term, canonical] of Object.entries(COLOR_MAP)) {
    if (/^[a-z]+$/.test(term) ? new RegExp(`\\b${term}\\b`).test(plain) : text.includes(term)) {
      attrs.color = canonical;
      break;
    }
  }
  return attrs;
}

export function detectCommerceIntent(question: string): CommerceIntent {
  const text = (question || '').trim();
  if (!text) return { kind: 'none' };
  // Matching reads the digit-normalized copy; `text` stays verbatim for
  // anything handed downstream as a search query.
  const scan = normalizeDigits(text);

  const orderNumberMatch = scan.match(ORDER_NUMBER_RE) ?? scan.match(ORDER_NUMBER_BEFORE_RE);
  if (orderNumberMatch) return { kind: 'order_lookup', orderNumber: orderNumberMatch[1] };
  if (RETURN_STATUS_KEYWORDS.test(scan)) return { kind: 'order_returns' };
  if (ORDER_KEYWORDS.test(scan) || LAST_ORDER_RE.test(scan)) return { kind: 'order_status' };

  if (STORE_INFO_KEYWORDS.test(scan)) return { kind: 'store_info' };

  if (REVIEW_KEYWORDS.test(scan)) return { kind: 'product_reviews', text };
  if (CATEGORY_KEYWORDS.test(scan)) return { kind: 'list_categories' };
  if (BROWSE_KEYWORDS.test(scan)) return { kind: 'browse_products' };

  const attrs = extractAttributes(scan);
  const hasAvailabilityWord = AVAILABILITY_KEYWORDS.test(scan);
  const limits = extractPriceLimits(scan);
  const hasPriceLimit = !!(limits.minPrice || limits.maxPrice);

  if (hasAvailabilityWord && (Object.keys(attrs).length > 0 || hasPriceLimit || PRODUCT_INTENT_KEYWORDS.test(scan))) {
    // "این کفش سایز ۴۳ مشکی موجوده؟" — attribute-qualified availability
    // question. Resolved as a search (to find the matching variant) whose
    // top candidate then gets a live availability revalidation — see
    // commerce-tools/runner.ts.
    //
    // A price limit counts as qualification too: "گوشی زیر ۳۰ میلیون
    // دارید؟" is a search with a budget, and routing it to the single-product
    // availability path would silently discard the budget the shopper just
    // stated.
    return { kind: 'search_products', filters: { text, attributes: attrs, ...limits, limit: 3 } };
  }
  if (hasAvailabilityWord) return { kind: 'get_availability', text };

  const asksForProduct = PRODUCT_INTENT_KEYWORDS.test(scan) || (PRICE_QUESTION.test(scan) && !NOT_A_PRODUCT.test(scan));
  if ((asksForProduct && namesSomething(text)) || Object.keys(attrs).length > 0 || hasPriceLimit) {
    return {
      kind: 'search_products',
      filters: {
        text,
        attributes: Object.keys(attrs).length ? attrs : undefined,
        ...limits,
        limit: 5,
      },
    };
  }

  return { kind: 'none' };
}

// ── The product of the page (docs/visitor-widget/P4.md §6.3) ──────────

const POINTED = "(?:این|همین|this|bu)";
const PRODUCT_NOUN = '(?:محصول|کالا|مدل|یکی|جنس|product|item|one|model|ürün\\p{L}*)';
const POINTS_AT_PRODUCT_RE = new RegExp(`${START}${POINTED}${GAP}${PRODUCT_NOUN}${END}`, 'iu');
const POINTS_RE = new RegExp(`${START}(?:این|اینو|اینا|همین|this|it|bu|bunun|bunu|buna|bunda)${END}`, 'iu');

/** Asks what one product costs, whether there is any of it, or which kinds there are, named or not. */
export function asksOfOneProduct(question: string): boolean {
  const scan = normalizeDigits(question || '');
  return !NOT_A_PRODUCT.test(scan) && (PRICE_QUESTION.test(scan) || AVAILABILITY_KEYWORDS.test(scan) || OPTION_RE.test(scan) || PRODUCT_INTENT_KEYWORDS.test(scan));
}

/** «این محصول», "is this in stock in red?", «bunun fiyatı ne kadar?»: one product pointed at, not the shop or the page. */
export function namesOneByPointing(question: string): boolean {
  const scan = normalizeDigits(question || '');
  return POINTS_AT_PRODUCT_RE.test(scan) || (POINTS_RE.test(scan) && asksOfOneProduct(scan));
}

// ── Follow-up references (direct connectors) ──────────────────────────
//
// «دومی رنگ مشکی داره؟», "the second one", «ikincisi» — a question about a
// result the assistant listed earlier in THIS conversation. Resolved against
// the ids kept in conversation metadata (never against text the model wrote),
// and every order id is re-checked for ownership by the store.

const ORDINALS: Array<[RegExp, number]> = [
  // JavaScript's /i does not fold the Turkish dotted capital «İ», so it is listed.
  [/(?:^|\s)(?:اولی|اولین|اوّلی|first(?: one)?|1st|[iİ]lki|birinci(?:si)?)(?:\s|$|[؟?.,!])/i, 1],
  [/(?:^|\s)(?:دومی|دومین|second(?: one)?|2nd|[iİ]kinci(?:si)?)(?:\s|$|[؟?.,!])/i, 2],
  [/(?:^|\s)(?:سومی|سومین|third(?: one)?|3rd|üçüncü(?:sü)?)(?:\s|$|[؟?.,!])/i, 3],
  [/(?:^|\s)(?:چهارمی|چهارمین|fourth(?: one)?|4th|dördüncü(?:sü)?)(?:\s|$|[؟?.,!])/i, 4],
  [/(?:^|\s)(?:پنجمی|پنجمین|fifth(?: one)?|5th|beşinci(?:si)?)(?:\s|$|[؟?.,!])/i, 5],
];
const LAST_RE = /(?:^|\s)(?:آخری|last one|the last|sonuncu(?:su)?)(?:\s|$|[؟?.,!])/i;
const MORE_RE = /بیشتر نشون|موارد بیشتر|بقیه(?:ش|ـش)?|بعدی(?:ها)?|ادامه(?:‌|\s)?(?:بده|لیست)|صفحه بعد|show more|more results|next page|any more|daha fazla|devamı|sonraki sayfa/i;
const LAST_ORDER_RE = /(?:سفارش|خرید)\s*(?:آخر|آخری|قبلی)|آخرین\s*(?:سفارش|خرید)|last order|latest order|most recent order|son sipariş/i;
const TRACKING_RE = /رهگیری|مرسوله|ارسال\s*(?:شد|شده|میشه|می‌شه)|کی\s*(?:می‌رسه|میرسه|میاد)|پست|پیک|تحویل|tracking|shipped|shipping|delivery|deliver|kargo|takip|teslim/i;
const FRESHNESS_RE = /الان|همین\s*الان|هنوز|فعلا|فعلاً|currently|right now|still|at the moment|şu an|hala|hâlâ/i;
const OPTION_RE = /رنگ|سایز|اندازه|مدل|گزینه|ویژگی|مشخصات|color|colour|size|option|variant|spec|renk|beden|boyut|özellik/i;

export interface FollowUp {
  /** 1-based position in the last listed results, or 'last'. */
  ordinal: number | 'last' | null;
  more: boolean;
  lastOrder: boolean;
  wantsTracking: boolean;
  wantsFresh: boolean;
  aboutOptions: boolean;
}

export function detectFollowUp(question: string): FollowUp {
  const text = normalizeDigits((question || '').trim());
  let ordinal: FollowUp['ordinal'] = null;
  for (const [re, n] of ORDINALS) if (re.test(` ${text} `)) { ordinal = n; break; }
  if (ordinal === null && LAST_RE.test(` ${text} `) && !LAST_ORDER_RE.test(text)) ordinal = 'last';
  return {
    ordinal,
    more: MORE_RE.test(text),
    lastOrder: LAST_ORDER_RE.test(text),
    wantsTracking: TRACKING_RE.test(text),
    wantsFresh: FRESHNESS_RE.test(text),
    aboutOptions: OPTION_RE.test(text),
  };
}
