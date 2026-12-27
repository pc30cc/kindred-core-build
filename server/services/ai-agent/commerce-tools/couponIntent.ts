/**
 * Coupons in an AI turn (docs/visitor-widget/P4.md §6.2): whether a visitor
 * asks for a discount, in any visitor language, and whether an answer names a
 * code. Word lists, never a model: what is offered is a row the workspace
 * wrote, and no code is ever part of what the model reads or may write.
 */

/** What the lists read: one spelling of a letter, digits as ASCII, no joiner. */
function fold(text: string): string {
  return text.normalize('NFKC')
    .replace(/İ/g, 'I').replace(/[يى]/g, 'ی').replace(/ك/g, 'ک')
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ');
}

const START = '(?<![\\p{L}\\p{M}\\p{N}])';
const END = '(?![\\p{L}\\p{M}\\p{N}])';
/** Any of these, each from the start of a word; an ending of its own is written with it. */
const words = (...list: string[]) => new RegExp(`${START}(?:${list.join('|')})`, 'iu');

/** Something that carries a code or is one: a coupon, a voucher, a promo code. */
const COUPON = words(
  'coupons?', 'vouchers?', '(?:promo(?:tion(?:al)?)?|discount|offer|gift)[\\s-]*codes?', // en
  'کوپن', 'کد\\s*(?:تخفیف|هدیه)', 'بن\\s*تخفیف', 'ووچر', // fa
  'kupon', '(?:indirim|promosyon|kampanya|hediye)\\s*(?:kodu|çeki)', // tr, also id and pl
  'کوبون', 'قسیمة', 'قسائم', '(?:کود|رمز)\\s*(?:ال)?(?:خصم|تخفیض|ترویجی)', 'الکوبون', // ar
  'gutschein', '(?:rabatt|aktions|promo)[\\s-]*codes?', // de
  'codes?\\s*(?:promo|de\\s*r[ée]duction|r[ée]duc|avantage)', 'bons?\\s*de\\s*r[ée]duction', // fr
  'cup[óo]n', 'c[óo]digos?\\s*(?:promocional|de\\s*(?:descuento|promoci[óo]n))', 'vale\\s*de\\s*descuento', // es
  'buon[oi]\\s*sconto', 'codic[ei]\\s*(?:sconto|promo)', // it
  'cupo[mn]', 'c[óo]digos?\\s*(?:promocional|de\\s*desconto)', // pt
  'kortings?(?:code|bon)', 'waardebon', 'actiecode', 'coupon', // nl
  'промо\\s*-?\\s*код', 'купон', 'ваучер', 'код\\p{L}*\\s*(?:на\\s*)?(?:скидк|знижк)', // ru, uk
  'kod\\p{L}*\\s*(?:rabatow|promocyj|zniżkow)', 'bon\\s*(?:rabatow|zniżkow)', // pl
  'कूपन', '(?:प्रोमो|डिस्काउंट|छूट|वाउचर)\\s*कोड', 'वाउचर', // hi
  'קופון', 'שובר', 'קוד\\s*(?:הנחה|קופון|הטבה)', // he
  'kode\\s*(?:promo|diskon|voucher|kupon)', // id
  '(?:ڈسکاؤنٹ|پرومو|رعایتی)\\s*کوڈ', 'واؤچر', // ur
);
const COUPON_UNSPACED = /优惠[码券]|折扣[码券]|促销[码券]|代金券|兑换码|クーポン|割引(?:コード|券)|プロモ(?:ーション)?コード|쿠폰|할인\s*(?:코드|권)|프로모(?:션)?\s*코드/u;
/** A present somebody buys, not an offer of the shop. */
const GIFT = words('gift\\s*(?:cards?|vouchers?|coupons?)', 'geschenk\\s*-?\\s*gutschein', 'cadeau\\s*bon', 'کارت\\s*هدیه');

/** Money off, said without a code. */
const DISCOUNT = words(
  'discounts?', 'money off', 'تخفیف', 'indirim', '(?:ال)?خصم', '(?:ال)?تخفیض', 'rabatt', 'remises?(?!\\s+(?:en|du|des|à)' + END + ')', 'r[ée]ductions?', 'descuentos?', 'sconti?', 'sconto', 'descontos?',
  'korting', 'скидк', 'знижк', '(?<!(?:to|in|from|at|à|en|de|nach)\\s)rabat', 'zniżk', 'छूट', 'डिस्काउंट', 'הנחה', 'הנחות', 'diskon', 'رعایت\\s*(?:ہ|مل|دی|چا)', 'ڈسکاؤنٹ',
);
const DISCOUNT_UNSPACED = /优惠|折扣|打折|割引|値引|할인|促销|特价|キャンペーン|セール|特典|프로모션|세일/u;
/** Money off under another name: a promotion, a special offer, "10% off". */
const PROMOTION = words(
  'promos?' + END, 'promotions?' + END, '(?:special|any|current|good|best|other)\\s+(?:offers?|deals?)' + END, 'deals?' + END, '(?:\\d+\\s*%|percent)\\s*off' + END,
  'پیشنهاد(?:های?)?\\s*(?:ویژه|شگفت)', 'حراج', 'پروموشن', 'کمپین', 'kampanya', 'promosyon', '(?:özel|bir)\\s*(?:teklif|fırsat)', '(?:ال)?عروض', 'عرض\\s*(?:خاص|حالی)',
  'sonderangebot', 'angebote', 'rabattaktion', 'offres?\\s*(?:sp[ée]ciale|promo)', 'ofertas', 'oferta\\s*(?:especial|specjaln)', 'promoci[óo]n', 'promoç', 'promo[cç][õo]es', 'offert[ae]\\s*special', 'promozion',
  'aanbieding', 'акци[яиюй]' + END, 'акції', 'акція', 'спецпредлож', 'спецпропоз', 'promocj', 'ऑफ़र', 'ऑफर', 'מבצע', 'promosi', 'آفر',
);
/** "SPRING20 does not work, do you have another?": asked beside a code only. */
const ANOTHER = words('(?:another|other|different)\\s+(?:\\p{L}+\\s+)?codes?', 'کد\\s*(?:دیگه|دیگر|دیگه‌ای|دیگری)', '(?:başka|farklı)\\s*(?:bir\\s*)?kod');
/** What something costs, or which goods are cheaper now: the catalog answers it, not a coupon. */
const SALE_PRICE = words(
  'pric(?:e|es|ed|ing)', 'cost', 'how much', 'discounted', 'products?', 'items?',
  'قیمت', 'چند(?:ه)?' + END, 'چقدر', 'محصول', 'کالا', 'تخفیف\\s*(?:دار|خورده)', 'fiyat', 'ne kadar', 'kaç', 'indirimli', 'ürün',
  '(?:ال)?سعر', 'اسعار', 'بکم', 'المنتج', 'preis', 'kostet', 'reduziert', 'produkt', 'prix', 'co[ûu]te', 'combien', 'produits?', 'precios?', 'cu[áa]nto', 'rebajad', 'productos?',
  'prezz', 'quanto', 'scontat', 'prodott', 'preços?', 'produtos?', 'prijs', 'kost' + END, 'hoeveel', 'afgeprijsd', 'producten', 'цен', 'стоит', 'сколько', 'товар', 'ціна', 'ціни', 'коштує', 'скільки',
  'cen[aęy]', 'kosztuje', 'ile\\s*(?:kosztuj|za|jest)', 'przecenion', 'कीमत', 'दाम', 'कितन', 'उत्पाद', 'מחיר', 'כמה', 'מוצר', 'harga', 'berapa', 'produk', 'کتن',
);
const SALE_PRICE_UNSPACED = /价格|价钱|多少钱|商品|产品|価格|値段|いくら|가격|얼마|상품|제품/u;

/**
 * Whether the message asks for a discount or a code. One that only says a code
 * of its own ("SPRING20 does not work") asks about that one, which nothing here can know.
 */
export function asksForDiscount(question: string): boolean {
  const text = fold(question.slice(0, 1000));
  if (ANOTHER.test(text) && namesACode(text, '')) return true;
  if (COUPON.test(text) || COUPON_UNSPACED.test(text)) return !GIFT.test(text);
  return (DISCOUNT.test(text) || DISCOUNT_UNSPACED.test(text) || PROMOTION.test(text)) && !SALE_PRICE.test(text) && !SALE_PRICE_UNSPACED.test(text);
}

// ─── An answer that names a code ──────────────────────────────────────────

const CODE_WORD = new RegExp(`${START}(?:codes?|coupons?|vouchers?|${[
  'کد(?:ش|ی|تان|تون|های)?', 'کوپن', 'کود', '(?:ال)?رمز', '(?:ال)?کوبون', 'کوڈ', 'kod(?:u|un|unu|unuz|em|y)?', 'kupon\\p{L}*', 'kode(?:nya)?', '\\p{L}*gutschein\\p{L}*', '\\p{L}+codes?',
  'c[óo]digos?', 'codic[ei]', 'cup[óo]n(?:es)?', 'cupo[mn]s?', 'код\\p{L}{0,3}', 'промокод\\p{L}*', 'купон\\p{L}*', 'कोड', 'कूपन', 'קוד', 'הקוד', 'קופון',
].join('|')})${END}|[码券]|コード|クーポン|코드|쿠폰`, 'giu');
const TOKEN = /[\p{Script=Latin}\p{Script=Cyrillic}\p{N}]+(?:[._%+#-]+[\p{Script=Latin}\p{Script=Cyrillic}\p{N}]+)*|[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Devanagari}\p{M}]{3,}\p{N}+/gu;
/** "code: 4821", "the code is 4821", «کد شما ۴۸۲۱». */
const JOIN = /^[\s:：=«»"'“”‘’*`-]{0,4}(?:(?:is|ist|est|es|è|é|jest|это|це|شما|ما|هو)[\s:：=«»"'“”‘’*`-]{1,4})?$/iu;
const NEAR = 40;
/** Links, mail addresses and bare site names. */
const LINK = /https?:\/\/[^\s<>"'`)\]]+|[\w.+-]+@[\w.-]+|(?<![\w.])(?:[\w-]+\.)+[a-z]{2,10}(?![\w])/gu;
/** An amount with its unit: "256GB", "100TL", "USD20". ("20OFF" is a code.) */
const MEASURE = /^(?:\d[\d.,]*(?:TL|TRY|USD|EUR|GBP|USDT|IRR|IRT|RIAL|TOMAN|MB|GB|TB|MBPS|GBPS|KG|MG|ML|CM|MM|KM|HZ|KHZ|MHZ|GHZ|MAH|WH|KW|W|V|K|M|AM|PM)|(?:TL|TRY|USD|EUR|GBP|IRR|IRT)\d[\d.,]*)$/iu;
/** Written in capitals everywhere, and no code. */
const CAPITALS = new Set(['FREE', 'SALE', 'VISA', 'IBAN', 'HTTP', 'HTTPS', 'USDT', 'PAYPAL', 'MASTERCARD', 'AMEX', 'CASH', 'NOTE', 'IMPORTANT', 'ONLY', 'GMAIL', 'WHATSAPP', 'SWIFT', 'SEPA', 'KDV', 'HTML', 'WIFI', 'UPS', 'FEDEX', 'ASAP']);
/** A name in quotes straight after a word for "code", whatever its letters: use the code "welcome". */
const QUOTED = /^[\s:：=]{0,3}["'“‘«»”`*]{1,2}([^\s"'“”‘’«»`*]{3,30})["'”’»«`*]/u;
/** Where a code is used. */
const CHECKOUT = words('checkout', 'at the till', 'پرداخت', 'تسویه', 'سبد', 'ödeme', 'sepet', 'الدفع', 'kasse', 'caisse', 'paiement', 'pago', 'pagamento', 'cassa', 'afreken', 'оплат', 'kasie', 'चेकआउट', 'קופה', 'pembayaran');
const CHECKOUT_UNSPACED = /结账|付款|会計|決済|결제/u;
const PERCENT = /\d+\s*[%٪]/gu;
const all = (...lists: RegExp[]) => new RegExp(lists.map((l) => l.source).join('|'), 'giu');
const OFFERED = all(COUPON, COUPON_UNSPACED, DISCOUNT, DISCOUNT_UNSPACED, PROMOTION, PERCENT);
const TICKETS = all(COUPON, COUPON_UNSPACED);

/** `direct`: nothing but a mark, a space or an "is" stands between it and the word for "code". */
function isCodeLike(token: string, direct: boolean): boolean {
  if ([...token].filter((c) => /[\p{L}\p{N}]/u.test(c)).length < 4) return false;
  // A year, a date, an amount, "30days", "31st": a code only where the text says so itself.
  if (/^[\d._%+#-]+$/.test(token) || /^\d+\p{Ll}+$/u.test(token) || MEASURE.test(token)) return direct;
  if (/\p{N}/u.test(token)) return true;
  const letters = token.replace(/[^\p{L}]/gu, '');
  return letters === letters.toUpperCase() && letters !== letters.toLowerCase() && !CAPITALS.has(letters);
}

interface Found { from: number; to: number }
const found = (text: string, list: RegExp): Found[] => [...text.matchAll(list)].map((m) => ({ from: m.index, to: m.index + m[0].length }));
const near = (from: number, to: number, said: Found[]) => said.filter((w) => w.to <= from ? from - w.to <= NEAR : w.from >= to ? w.from - to <= NEAR : false);
const shown = (text: string) => fold(text).replace(LINK, (link) => ' '.repeat(link.length));
/** Said already: capitals alone only as they are ("SPRING" is not the "Spring sale"). */
const isGiven = (token: string, given: string, lower: string) => (/\p{N}/u.test(token) ? lower.includes(token.toLowerCase()) : given.includes(token));
const quotedAfter = (text: string, said: Found[], given: string) => said.some((w) => {
  const name = QUOTED.exec(text.slice(w.to, w.to + 40))?.[1];
  return !!name && /[\p{L}\p{N}]/u.test(name) && !given.includes(name);
});

/**
 * Whether the text holds something that reads as a code beside a word for
 * "code", and that stands nowhere in `known` (the offer's own words, the
 * catalog's answers): one nobody gave.
 */
export function namesACode(answer: string, known: string): boolean {
  const text = shown(answer);
  const said = found(text, CODE_WORD);
  if (!said.length) return false;
  const given = fold(known);
  const lower = given.toLowerCase();
  if (quotedAfter(text, [...said, ...found(text, TICKETS)], given)) return true;
  for (const match of text.matchAll(TOKEN)) {
    const [from, to] = [match.index, match.index + match[0].length];
    if (said.some((w) => w.from < to && w.to > from)) continue; // "CODE" itself.
    const beside = near(from, to, said);
    if (!beside.length) continue;
    const direct = beside.some((w) => w.to <= from && JOIN.test(text.slice(w.to, from)));
    if (isCodeLike(match[0], direct) && !isGiven(match[0], given, lower)) return true;
  }
  return false;
}

/**
 * Whether an answer of a workspace with coupons offers a code nobody gave,
 * with or without a word for "code" beside it: "use SAVE20 at checkout".
 *
 * `given`: the offer's own words and the catalog's answers, all that may stand
 * beside a word for "code" when the visitor asked for a discount (`asked`).
 * `sources`: everything the model read. In any other answer only a code beside
 * a coupon, a discount or a percentage counts: elsewhere a tracking number or a
 * model's name is not an offer.
 */
export function inventsACode(answer: string, { given, sources, asked }: { given: string; sources: string; asked: boolean }): boolean {
  if (asked && namesACode(answer, given)) return true;
  const text = shown(answer);
  const known = fold(`${given}\n${sources}`);
  const lower = known.toLowerCase();
  const offered = found(text, OFFERED);
  const used = asked ? found(text, all(CHECKOUT, CHECKOUT_UNSPACED)) : [];
  if (quotedAfter(text, found(text, TICKETS), known)) return true;
  return [...text.matchAll(TOKEN)].some((match) => {
    const [from, to] = [match.index, match.index + match[0].length];
    if (offered.some((w) => w.from <= from && w.to >= to)) return false; // "DISCOUNT" itself.
    if (!isCodeLike(match[0], false) || isGiven(match[0], known, lower)) return false;
    return (asked && /\p{N}/u.test(match[0])) || near(from, to, [...offered, ...used]).length > 0;
  });
}
