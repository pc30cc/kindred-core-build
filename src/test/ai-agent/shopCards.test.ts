/**
 * What an AI answer gives the widget to draw, judged from the text alone
 * (docs/visitor-widget/P4.md §6): which products it names, who asks for a
 * discount in every visitor language, and what reads as a code.
 */
import { describe, expect, it } from 'vitest';
import { asksForDiscount, inventsACode, namesACode } from '../../../server/services/ai-agent/commerce-tools/couponIntent.js';
import { asksOfPageProduct, cardsInText, onlyPageProduct } from '../../../server/services/ai-agent/commerce-tools/shopCards.js';
import { VISITOR_LANGUAGE_IDS } from '../../../shared/visitorLanguages.js';

const ids = (text: string, products: Array<{ id: string; name: string; url?: string | null }>) => cardsInText(text, products).map((p) => p.id);

describe('the products an answer names', () => {
  const nova = { id: '1', name: 'Nova', url: 'https://shop.example/product/nova/' };
  const nova12 = { id: '2', name: 'Nova 12', url: 'https://shop.example/product/nova-12/' };
  const bag = { id: '3', name: 'پاوربانک ۲۰۰۰۰ میلی‌آمپر', url: 'https://shop.example/product/%d9%be%d8%a7%d9%88%d8%b1/' };

  it('are in the order of the text, never the catalog’s', () => {
    expect(ids('We have the Nova 12 and, cheaper, the Nova.', [nova, nova12, bag])).toEqual(['2', '1']);
  });
  it('a name inside a longer product name is the longer one’s', () => {
    expect(ids('The Nova 12 is in stock.', [nova, nova12])).toEqual(['2']);
  });
  it('only a whole name counts, whatever its case and digits', () => {
    expect(ids('Supernova and Novas are others.', [nova])).toEqual([]);
    expect(ids('the NOVA 12!', [nova12])).toEqual(['2']);
    expect(ids('«پاوربانک 20000 میلی آمپر» موجود است', [bag])).toEqual(['3']);
  });
  it('a link names its product, escaped or not; the words of a link name none', () => {
    expect(ids('Here: https://shop.example/product/پاور/.', [nova, bag])).toEqual(['3']);
    expect(ids('Here: https://shop.example/nova', [nova])).toEqual([]);
    expect(ids('First https://shop.example/product/nova-12 then Nova', [nova, nova12])).toEqual(['2', '1']);
  });
  it('a product the answer leaves out has no card', () => {
    expect(ids('I am not sure which one you mean.', [nova, nova12, bag])).toEqual([]);
  });
  it('at most five, and two products of one name are both named', () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ id: String(i + 1), name: `Item ${'abcdefgh'[i]}` }));
    expect(ids(many.map((p) => p.name).join(', '), many)).toHaveLength(5);
    expect(ids('The Nova', [nova, { ...nova, id: '9' }])).toEqual(['1', '9']);
  });
  it('a name between Chinese or Japanese letters is found', () => {
    expect(ids('我们有Nova 12现货', [nova12])).toEqual(['2']);
  });
});

/** «Do you have a discount code?» and «is there any discount?» in every language a visitor may write in. */
const ASKS: Record<string, [string, string]> = {
  en: ['Do you have a discount code?', 'Any discounts?'], fa: ['کد تخفیف دارید؟', 'تخفیف هم می‌دین؟'], tr: ['İndirim kodu var mı?', 'İndirim yapıyor musunuz?'],
  ar: ['هل لديكم كود خصم؟', 'هل يوجد تخفيض؟'], de: ['Haben Sie einen Gutscheincode?', 'Gibt es Rabatt?'], fr: ['Avez-vous un code promo ?', 'Y a-t-il une réduction ?'],
  es: ['¿Tienen un cupón?', '¿Hay algún descuento?'], it: ['Avete un codice sconto?', 'Fate sconti?'], 'pt-BR': ['Vocês têm cupom?', 'Tem algum desconto?'],
  nl: ['Hebben jullie een kortingscode?', 'Geven jullie korting?'], ru: ['Есть промокод?', 'Есть скидка?'], uk: ['Маєте промокод?', 'Чи є знижка?'],
  pl: ['Czy macie kod rabatowy?', 'Czy jest jakaś zniżka?'], hi: ['क्या कोई कूपन है?', 'क्या कोई छूट है?'], 'zh-Hans': ['有优惠码吗？', '有折扣吗？'],
  ja: ['クーポンはありますか？', '割引はありますか？'], ko: ['쿠폰 있나요?', '할인 되나요?'], he: ['יש קוד קופון?', 'יש הנחה?'],
  id: ['Ada kode promo?', 'Ada diskon?'], ur: ['کیا کوئی کوپن ہے؟', 'کیا کوئی ڈسکاؤنٹ ہے؟'],
};

describe('a visitor who asks for a discount', () => {
  it('is recognised in each of the visitor languages', () => {
    expect(Object.keys(ASKS).sort()).toEqual([...VISITOR_LANGUAGE_IDS].sort());
    const missed = Object.entries(ASKS).flatMap(([id, texts]) => texts.filter((t) => !asksForDiscount(t)).map((t) => `${id}: ${t}`));
    expect(missed).toEqual([]);
  });
  it.each([
    'can I get 10% off?', 'any promo?', 'Any promotions today?', 'Do you have any deals or offers?', 'SPRING20 does not work, do you have another code?',
    'پیشنهاد ویژه دارید؟', 'حراج دارید؟', 'kampanya var mı?', 'هل توجد عروض؟', 'Gibt es Sonderangebote?', '¿Tienen ofertas?', 'Есть акции?', '有促销吗？', 'セールはありますか？',
  ])('is one who writes %s', (text) => {
    expect(asksForDiscount(text)).toBe(true);
  });
  it.each([
    'Do you offer delivery?', 'My tracking code AB12345 does not work', 'I got a new code by SMS', 'Hello', 'Where is my order?', 'How much is the discounted red shoe?', 'What is the price after the discount?', 'Which products are on discount?',
    'قیمت این کفش با تخفیف چنده؟', 'محصولات تخفیف‌دار رو نشون بده', 'لطفا نکات ایمنی را رعایت کنید', 'indirimli ayakkabı var mı', 'Do you ship to Rabat?',
    'Can I buy a gift card?', 'My code SPRING20 does not work', 'کد SPRING20 کار نمی‌کند', 'What is your postal code?', '商品打折吗？',
  ])('is not one who writes %s', (text) => {
    expect(asksForDiscount(text)).toBe(false);
  });
});

describe('a code in an answer', () => {
  it.each([
    'Use the code WELCOME10 at checkout.', 'Your code: save10', 'کد تخفیف: NOROOZ1405', 'کد شما ۱۲۳۴۵', 'Kodunuz BAHAR', 'SPRING is the coupon you can use', 'Промокод СКИДКА20',
    '优惠码SAVE10', 'code « Bienvenue2026 »', 'The code is 4821', 'El código es VERANO-25', 'कूपन कोड: DIWALI50',
  ])('is seen: %s', (text) => {
    expect(namesACode(text, '')).toBe(true);
  });
  it.each([
    'The code is in the card below, valid until 2026-12-31.', 'There is no code right now.', 'کد در کارت زیر است و تا ۱۴۰۵/۱۰/۳۰ اعتبار دارد.', 'You get 20% off; the code is below.',
    'We have the WH1000XM5 in stock.', 'The code is in the card. It takes 30days.', '优惠码在下面的卡片里，2026年12月31日前有效', 'Kod aşağıdaki kartta.',
    'The code is below: https://shop.example/product/nova12',
  ])('is not one: %s', (text) => {
    expect(namesACode(text, '')).toBe(false);
  });
  it('what the offer or the catalog says itself is not one', () => {
    expect(namesACode('The code works for the PS5 PRO1 bundle.', '')).toBe(true);
    expect(namesACode('The code works for the PS5 PRO1 bundle.', 'Terms: only the PS5 pro1 bundle')).toBe(false);
  });
});

describe('an answer of a workspace with coupons', () => {
  const invents = (text: string, asked: boolean, sources = '') => inventsACode(text, { given: 'Autumn sale: 10% off the red shoes', sources, asked });
  it.each([
    'Use SAVE20 at checkout.', 'Enter SPRING at checkout to get 10% off.', 'Use the code "welcome" at checkout', 'Enter WELCOME10 at checkout.', 'Use promo SAVE20 now',
    'بله، از SAVE20 استفاده کنید.', 'کد «بهار» را وارد کنید', 'Ödeme sırasında INDIRIM15 yazın.', 'Try 20OFF now', '结账时输入SAVE20',
  ])('to a visitor who asked, never offers a code of its own: %s', (text) => {
    expect(invents(text, true)).toBe(true);
  });
  it.each([
    'Get 10% off with SAVE20.', 'There is a discount: enter SPRING.', 'کوپن SAVE20 برای شماست', 'İndirim için INDIRIM15 yazın.', 'Your coupon "welcome" is ready',
  ])('nor to one who asked something else: %s', (text) => {
    expect(invents(text, false)).toBe(true);
  });
  it.each([
    'The code is in the card below. You get 10% off.', 'There is no discount right now. Is there anything else?', 'You can pay by VISA or IBAN at checkout.', 'It has 256GB and costs 100TL.',
    'Write to sales24@shop.example or see shop24.example.', 'کد «بهاره تا آخر هفته» در کارت زیر است.', 'The Autumn sale code is below. FREE shipping too.',
  ])('and what is no code stays: %s', (text) => {
    expect(invents(text, true)).toBe(false);
  });
  it('a number of another kind is no offer, and what the workspace’s own texts say is not invented', () => {
    expect(invents('Your tracking code is AB12345.', false)).toBe(false);
    expect(invents('The WH1000XM5 has no discount.', true, 'Products: WH1000XM5')).toBe(false);
    expect(invents('Get 10% off with NEWS10.', false, 'Subscribers get 10% off with NEWS10')).toBe(false);
    // A word of the offer in capitals is not the offer’s word.
    expect(invents('Use AUTUMN at checkout.', true)).toBe(true);
  });
});

describe('a question about the page’s product', () => {
  it.each(['How much is it?', 'Is this in stock?', 'این چنده؟', 'این محصول رنگ مشکی هم داره؟', 'Bu ne kadar?', 'Tell me about this product', 'Is it available in red?'])('%s', (text) => {
    expect(asksOfPageProduct(text, false)).toBe(true);
  });
  it.each(['Hello', 'thanks', 'Where is my order?', 'the second one', 'show more', 'How much is shipping?', 'Do you have the Nova 12?', 'What do you sell?', 'What is this website?'])('is not: %s', (text) => {
    expect(asksOfPageProduct(text, false)).toBe(false);
  });
  it('what points at the page is; the search is skipped only when nothing else is named', () => {
    expect(asksOfPageProduct('Explain this page', true)).toBe(true);
    expect(onlyPageProduct('How much is it?')).toBe(true);
    expect(onlyPageProduct('Is this in stock?')).toBe(true);
    expect(onlyPageProduct('Is this shoe in stock in red?')).toBe(false);
  });
});
