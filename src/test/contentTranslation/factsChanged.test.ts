// @vitest-environment node
/**
 * A published translation whose original changed since (docs/visitor-widget/
 * P2D.md §5.1): in other words only, visitors go on reading it, in whatever
 * shape the two languages write a number; with another number, price, date,
 * link or code in it they get the original, whatever kind of text it is, and
 * the editor says so.
 */
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { CONTENT_KINDS, contentFallsBackWhenOutdated } from '../../../shared/contentTranslation';
import { textView } from '../../../server/services/contentTranslation/edit';
import { factsChanged } from '../../../server/services/contentTranslation/facts';
import { contentKind } from '../../../server/services/contentTranslation/registry';
import { contentTextsOf } from '../../../server/services/contentTranslation/resolve';
import type { ContentRow } from '../../../server/services/contentTranslation/store';

const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
/** The original as it is now, the translation of an older one, its language. */
type Pair = [original: string, translation: string, language: string];

const SAME: Pair[] = [
  ['Delivery takes 2 to 3 business days and costs $4.90.', 'Die Lieferung dauert 2–3 Werktage und kostet 4,90 $.', 'de'],
  ['Our Team plan costs €1,299.90 a year, or €49.90 a month; 15% off for schools.', 'Der Team-Tarif kostet 1.299,90 € im Jahr oder 49,90 € im Monat, 15 % Rabatt für Schulen.', 'de'],
  ['هزینهٔ ارسال ۱۲۰٬۰۰۰ تومان است و ۲ تا ۳ روز طول می‌کشد.', 'Shipping costs 120,000 Toman and takes 2–3 days.', 'en'],
  ['هزینهٔ ارسال ۱۲۰ هزار تومان است.', 'Kargo ücreti 120.000 tümen.', 'tr'],
  ['پلن سالانه ۲ میلیون تومان است.', 'Der Jahrestarif kostet 2 Millionen Toman.', 'de'],
  ['پلن سالانه ۲ میلیون تومان است.', '年額プランは200万トマンです。', 'ja'],
  ['We are open Monday to Friday, 9 am to 6 pm.', 'Wir sind Montag bis Freitag von 9:00 bis 18:00 Uhr da.', 'de'],
  ['We are open Monday to Friday, 9 am to 6 pm.', 'ما از دوشنبه تا جمعه، ۹ تا ۱۸ پاسخ می‌دهیم.', 'fa'],
  ['We are open Monday to Friday, 9 am to 6 pm.', 'Мы работаем с понедельника по пятницу с 9:00 до 18:00.', 'ru'],
  ['We are open Tuesday to Thursday, 9:30–17:00.', 'سه‌شنبه تا پنج‌شنبه از ساعت ۹:۳۰ تا ۱۷ باز هستیم.', 'fa'],
  ['Our sales team, 9:00 to 17:00', 'Satış ekibimiz, 09.00-17.00', 'tr'],
  ['We answer on weekdays from 9 to 5.', '平日9時から17時まで対応しています。', 'ja'],
  ['Open 9:30 to 18:00', '9時30分から18時まで', 'ja'],
  ['Open 9:30 to 18:00', '营业时间：9点半至18点', 'zh-Hans'],
  ['Open 9:30 to 18:00', '9시 30분부터 18시까지', 'ko'],
  ['Order before 2 pm and it leaves the same day.', '14時までのご注文は当日発送', 'ja'],
  ['Delivery within 2 hours', '2時間以内に配達', 'ja'],
  ['3 items or more', '3点以上', 'ja'],
  ['Return it within 14 days.', 'Sie können es innerhalb von vierzehn Tagen zurückgeben.', 'de'],
  ['Return it within fourteen days.', 'Sie können es innerhalb von 14 Tagen zurückgeben.', 'de'],
  ['Return it within two weeks.', 'Geri iade süresi iki hafta.', 'tr'],
  ['The sale ends on December 25, 2026.', 'Der Ausverkauf endet am 25. Dezember 2026.', 'de'],
  ['The sale ends on 12/25/2026.', 'Der Ausverkauf endet am 25.12.2026.', 'de'],
  ['The sale ends on December 25, 2026.', 'セールは2026年12月25日に終了します。', 'ja'],
  ['The sale ends on December 25.', 'حراج تا ۲۵ دسامبر ادامه دارد.', 'fa'],
  ['The sale ends on December 25.', '세일은 12월 25일에 끝납니다.', 'ko'],
  ['The sale runs until March 2026.', 'セールは2026年3月までです。', 'ja'],
  ['The sale runs until March 2026.', 'Распродажа до марта 2026 года.', 'ru'],
  ['Use the code SUMMER25 at checkout.', 'Gib an der Kasse den Code SUMMER25 ein.', 'de'],
  ['Use the code WELCOME at checkout.', 'با کد WELCOME خرید کنید.', 'fa'],
  // One page in two languages is one link.
  ['See https://shop.example/en/pricing or write to help@shop.example.', 'Siehe https://shop.example/de/pricing oder schreiben Sie an help@shop.example.', 'de'],
  ['See https://shop.example/pricing.', 'https://shop.example/pricing を見てください', 'ja'],
  ['Call +49 30 1234567.', 'Rufen Sie 030 1234567 an.', 'de'],
  ['Every plan has 5 GB of storage and 3 users.', 'Chaque offre comprend 5 Go de stockage et trois utilisateurs.', 'fr'],
  ['Three sizes: S, M and L.', 'Drei Größen: S, M und L.', 'de'],
  ['Support is available 24/7.', 'Support rund um die Uhr, 24/7.', 'de'],
  ['Hello! How can we help you today?', 'Hallo! Wie können wir heute helfen?', 'de'],
  // "Once" and "sei" are numbers in other languages.
  ['Once you order, we ship it. You may cancel at any time.', 'Sobald Sie bestellen, versenden wir es. Sei es heute oder morgen.', 'de'],
  ['Download manual-v2.pdf and open /etc/nginx/nginx.conf.', 'manual-v2.pdf را دانلود و /etc/nginx/nginx.conf را باز کنید.', 'fa'],
  ['Free delivery on orders over $50.', 'Kostenlose Lieferung ab 50 Dollar.', 'de'],
  ['Free delivery on orders over $50.', 'التوصيل مجاني للطلبات فوق ٥٠ دولار.', 'ar'],
  ['Free delivery on orders over $50.', '50달러 이상 주문 시 무료 배송', 'ko'],
  ['Free delivery on orders over $50.', '50ドル以上のご注文で送料無料', 'ja'],
  ['Free delivery on orders over $50.', 'משלוח חינם בהזמנות מעל 50 דולר.', 'he'],
  ['Free delivery on orders over $50.', '$50 से ज़्यादा के ऑर्डर पर मुफ़्त डिलीवरी', 'hi'],
  ['Write us in Telegram: @shop_help', 'Напишите нам в Telegram: @shop_help', 'ru'],
  ['1 month free, then $9 a month.', 'Einen Monat gratis, danach 9 $ im Monat.', 'de'],
  ['Our WordPress plugin works with PHP 8.1.', 'افزونهٔ وردپرس ما با PHP 8.1 کار می‌کند.', 'fa'],
  ['تخفیف ۲۰٪ برای دانشجوها', 'Öğrencilere %20 indirim', 'tr'],
  ['تخفیف ۲۰ درصدی برای دانشجوها', '学生は20%オフ', 'ja'],
  ['سؤالی دارید؟ همین‌جا بپرسید.', 'Questions? Ask right here.', 'en'],
  ['3万円以上で送料無料', 'Free shipping over 30,000 yen', 'en'],
  ['Version 3D and B2B', 'نسخهٔ سه‌بعدی و B2B', 'fa'],
  // A short code beside the word for one; what kind of code it is, and a word said loud, are none.
  ['Use code SAVE when you check out', 'Mit dem Code SAVE an der Kasse', 'de'],
  ['Use code SALE when you check out', 'Kasada SALE kodunu kullanın', 'tr'],
  ['با کد تخفیف SAVE خرید کنید', 'ご購入時にSAVEコードをご利用ください', 'ja'],
  ['Enter your ZIP code or the QR code.', 'Geben Sie Ihre Postleitzahl oder den QR-Code ein.', 'de'],
  ['FREE delivery with the code SAVE', 'GRATIS Lieferung mit dem Code SAVE', 'de'],
  // In one sentence another language has its own order; a line or a sentence more, and places are not compared.
  ['15% off when you buy 3 items.', 'Beim Kauf von 3 Artikeln 15 % Rabatt.', 'de'],
  ['Basic: 10 €\nPro: 20 €', 'Pro kostet 20 €, Basic 10 €.', 'de'],
  ['Returns: 14 days. Exchanges: 30 days. Repairs: 14 days.', 'Rückgabe: 14 Tage. Umtausch: 30 Tage. Reparatur: 14 Tage.', 'de'],
  ['Open until 18 December. Delivery takes 3 days.', 'Geöffnet bis 18. Dezember. Die Lieferung dauert 3 Tage.', 'de'],
];

const CHANGED: Pair[] = [
  ['Delivery takes 4 to 5 business days and costs $4.90.', 'Die Lieferung dauert 2–3 Werktage und kostet 4,90 $.', 'de'],
  ['Delivery costs $5.90.', 'Die Lieferung kostet 4,90 $.', 'de'],
  ['Delivery costs €4.90.', 'Die Lieferung kostet 4,90 $.', 'de'],
  ['هزینهٔ ارسال ۱۵۰٬۰۰۰ تومان است.', 'Shipping costs 120,000 Toman.', 'en'],
  ['هزینهٔ ارسال ۱۲۰٬۰۰۰ ریال است.', 'Shipping costs 120,000 Toman.', 'en'],
  ['پلن سالانه ۳ میلیون تومان است.', 'Der Jahrestarif kostet 2 Millionen Toman.', 'de'],
  ['We are open 9 am to 5 pm.', 'Wir sind von 9:00 bis 18:00 Uhr da.', 'de'],
  ['We are open 9 am to 9 pm.', 'Wir sind von 9:00 bis 18:00 Uhr da.', 'de'],
  ['Closed on Fridays.', 'Sonntags geschlossen.', 'de'],
  ['Return it within 14 weeks.', 'Rückgabe innerhalb von 14 Tagen.', 'de'],
  ['Return it within 30 days.', 'Sie können es innerhalb von vierzehn Tagen zurückgeben.', 'de'],
  ['Return it within three days.', 'Rückgabe innerhalb von zwei Tagen.', 'de'],
  ['Up to five users.', 'Bis zu drei Nutzer.', 'de'],
  ['The sale ends on December 31, 2026.', 'Der Ausverkauf endet am 25. Dezember 2026.', 'de'],
  ['The sale ends on December 25, 2027.', 'セールは2026年12月25日に終了します。', 'ja'],
  ['The sale runs until April 2026.', 'セールは2026年3月までです。', 'ja'],
  ['We are closed in July.', 'Im August geschlossen.', 'de'],
  ['Use the code WINTER25 at checkout.', 'Gib an der Kasse den Code SUMMER25 ein.', 'de'],
  ['Use the code SPRING at checkout.', 'با کد WELCOME خرید کنید.', 'fa'],
  ['Use the code VIP at checkout.', 'Gib den Code WIN ein.', 'de'],
  ['See https://shop.example/en/plans.', 'Siehe https://shop.example/de/pricing.', 'de'],
  ['Write to sales@shop.example.', 'Schreiben Sie an help@shop.example.', 'de'],
  ['Call +49 30 7654321.', 'Rufen Sie 030 1234567 an.', 'de'],
  ['Every plan has 10 GB of storage.', 'Chaque offre comprend 5 Go de stockage.', 'fr'],
  ['Every plan has 5 TB of storage.', 'Chaque offre comprend 5 Go de stockage.', 'fr'],
  ['Shipping is free.', 'Der Versand kostet 4,90 €.', 'de'],
  ['Shipping costs €4.90.', 'Der Versand ist kostenlos.', 'de'],
  ['Download manual-v3.pdf.', 'manual-v2.pdf را دانلود کنید.', 'fa'],
  ['Open /etc/apache2/apache2.conf.', '/etc/nginx/nginx.conf را باز کنید.', 'fa'],
  ['Write us in Telegram: @shop_team', 'Напишите нам в Telegram: @shop_help', 'ru'],
  ['تخفیف ۲۵٪ برای دانشجوها', 'Öğrencilere %20 indirim', 'tr'],
  ['5万円以上で送料無料', 'Free shipping over 30,000 yen', 'en'],
  ['25% off for schools', 'Schulen zahlen 25 € weniger', 'de'],
  // Short codes, also those that are a word every reader passes over.
  ['Use code SALE at checkout', 'Mit dem Code SAVE an der Kasse', 'de'],
  ['Use code NEW at checkout', 'Mit dem Code VIP an der Kasse', 'de'],
  ['Use code NEW at checkout', 'Kasada SALE kodunu kullanın', 'tr'],
  ['با کد SALE خرید کنید', 'ご購入時にNEWコードをご利用ください', 'ja'],
  ['Your discount is already in the price', 'Mit dem Code SAVE an der Kasse', 'de'],
  // The same numbers, each where the other one was.
  ['Basic: 20 €\nPro: 10 €', 'Basic: 10 €\nPro: 20 €', 'de'],
  ['Returns: 30 days. Exchanges: 14 days.', 'Rückgabe: 14 Tage. Umtausch: 30 Tage.', 'de'],
  ['مرجوعی: ۳۰ روز. تعویض: ۱۴ روز.', 'Returns: 14 days. Exchanges: 30 days.', 'en'],
];

describe('an original that changed', () => {
  it('in other words only: the translation still says what it says', () => {
    for (const [original, translation, language] of SAME) expect(factsChanged(original, translation, language), `${original} | ${translation}`).toBe(false);
  });

  it('in a number, price, date, time, link, address or code: it does not', () => {
    for (const [original, translation, language] of CHANGED) expect(factsChanged(original, translation, language), `${original} | ${translation}`).toBe(true);
  });

  it('an article: the pages it links to and its code count as well, its layout and the places on the page itself do not', () => {
    const page = (path: string, code: string, days: number) =>
      `<h2 id="back">Returns</h2><p>Within ${days} days. <a href="https://shop.example/en/${path}" target="_blank">The form</a>, <a href="#back">up</a></p><pre><code>${code}</code></pre>`;
    const german = '<h2>Rückgabe</h2><p>Innerhalb von 14 Tagen.</p><p><a href="https://shop.example/de/returns">Das Formular</a> <a href="#rueckgabe">nach oben</a></p><pre><code>npm run return</code></pre>';
    const changed = (html: string) => factsChanged(html, german, 'de', { html: true });
    expect(changed(page('returns', 'npm run return', 14))).toBe(false);
    expect(changed(page('exchange', 'npm run return', 14))).toBe(true);
    expect(changed(page('returns', 'npm run exchange', 14))).toBe(true);
    expect(changed(page('returns', 'npm run return', 30))).toBe(true);
  });

  it('an article: two prices that changed places in a list or a table, and its text as visitors get it', () => {
    const table = (basic: number, pro: number) => `<table><tbody><tr><td>Basic</td><td>${basic} €</td></tr><tr><td>Pro</td><td>${pro} €</td></tr></tbody></table>`;
    expect(factsChanged(table(20, 10), table(10, 20), 'de', { html: true })).toBe(true);
    expect(factsChanged(`${table(10, 20)} `, table(10, 20), 'de', { html: true })).toBe(false);
    // What the page leaves out is not read: a style, a comment, an attribute written another way.
    const raw = `<style>p { margin: 12px }</style><!-- 7 --><p>Within 14 days: <a class="x9" href='https://shop.example/returns'>form</a></p>`;
    expect(factsChanged(raw, '<p>Innerhalb von 14 Tagen: <a href="https://shop.example/returns">Formular</a></p>', 'de', { html: true })).toBe(false);
  });

  // Each of these took seconds to minutes in the process that answers every visitor.
  it.each([
    ['tags that never end', '<'.repeat(190_000)],
    ['links that never end', '<a '.repeat(63_000)],
    ['a link that ends in brackets', `<p><a href="https://shop.example/${')'.repeat(190_000)}">x</a></p>`],
    ['a link of slashes', `<p><a href="https://shop.example/${'/'.repeat(190_000)}x">x</a></p>`],
    ['brackets after links', `https://shop.example/${')'.repeat(1_900)} `.repeat(100)],
    ['the longest article there can be', '<'.repeat(500_000)],
  ])('a page of %s is read at once', (_, page) => {
    const start = performance.now();
    expect(factsChanged(page, '<p>Hallo, 14 Tage</p>', 'de', { html: true })).toBe(true);
    expect(performance.now() - start).toBeLessThan(3_000);
  });

  it('a text too long to compare while somebody waits counts as changed', () => {
    const words = '<p>We send the parcel to you.</p>'.repeat(6_500);
    expect(factsChanged(words, '<p>Wir senden Ihnen das Paket.</p>', 'de', { html: true })).toBe(true);
  });

  it('a long article takes no longer than a page may, and one that is a table of numbers is not read to its end', () => {
    const step = (i: number) => `<p>Pay €${i}.90 before 12/2${i % 9}/2026, open <a href="https://shop.example/en/p/${i}">page ${i}</a> and wait ${i % 30 + 2} days.</p>`;
    const schritt = (i: number) => `<p>Zahlen Sie ${i},90 € vor dem 2${i % 9}.12.2026, öffnen Sie <a href="https://shop.example/de/p/${i}">Seite ${i}</a> und warten Sie ${i % 30 + 2} Tage.</p>`;
    const steps = (one: (i: number) => string) => Array.from({ length: 700 }, (_, i) => one(i + 1)).join('');
    const start = performance.now();
    expect(factsChanged(steps(step), steps(schritt), 'de', { html: true })).toBe(false);
    expect(factsChanged(steps(step).replace('€7.90', '€8.90'), steps(schritt), 'de', { html: true })).toBe(true);
    const numbers = '12 '.repeat(160_000);
    expect(factsChanged(numbers, `${numbers}13`, 'de')).toBe(true);
    expect(performance.now() - start).toBeLessThan(8_000);
  });
});

describe('who reads what', () => {
  const WAS = 'Free delivery from $50';
  const GERMAN = 'Kostenlose Lieferung ab 50 $';
  /** One text of each kind, and the one of the call widget no old words may stand for. */
  const every = [...CONTENT_KINDS.map(({ id }) => [id, 'text'] as const), ['call_text', 'consent_required'] as const, ['kb_article', 'content'] as const];
  const row = (kind: string, field: string) => ({ kind, item_id: 'i', field, published_text: GERMAN, published_source_hash: sha(WAS) });

  it.each(every)('%s %s: the translation, then the original once it states something else', (kind, field) => {
    const texts = contentTextsOf('de', [row(kind, field)]);
    const read = (original: string) => texts.text(kind, 'i', field, original);
    const words = 'Delivery is free from $50 on';
    const price = 'Free delivery from $75';
    expect(read(WAS)).toBe(GERMAN);
    expect(read(words)).toBe(contentFallsBackWhenOutdated(kind, field) ? words : GERMAN);
    expect(read(price)).toBe(price);
    expect(texts.find(kind, 'i', field, price)).toBeNull();
    expect([WAS, words, price].map((original) => texts.outOfDate(kind, 'i', field, original))).toEqual([false, contentFallsBackWhenOutdated(kind, field), true]);
    // Nothing there to be out of date.
    expect([texts.outOfDate(kind, 'other', field, price), texts.outOfDate(kind, 'i', field, '')]).toEqual([false, false]);
  });

  it('the editor is told the same; of an article’s text in a list, which has no words in it, nothing', () => {
    const live: ContentRow = {
      id: 'r', revision: 1, kind: 'department', item_id: 'i', field: 'name', language: 'de', draft_state: null, draft_origin: null, draft_source_hash: null,
      published_text: GERMAN, published_origin: 'manual', published_source_hash: sha(WAS), published_at: '2026-12-26T00:00:00Z',
    };
    const view = (source: string | null, kind = 'department') => textView(contentKind(kind)!, {
      itemId: 'i', field: 'name', source, ...(source === null ? { sourceHash: 'another' } : {}), max: 100, format: 'label', label: { key: 'x' },
    }, live, 'de', 'en').published;
    expect(view(WAS)).toMatchObject({ outdated: false, served: true });
    expect(view('Delivery is free from $50 on')).toMatchObject({ outdated: true, served: true });
    expect(view('Free delivery from $75')).toMatchObject({ outdated: true, served: false });
    expect(view(null)).toMatchObject({ outdated: true, served: true });
    expect(view('Delivery is free from $50 on', 'shop_coupon')).toMatchObject({ outdated: true, served: false });
  });
});
