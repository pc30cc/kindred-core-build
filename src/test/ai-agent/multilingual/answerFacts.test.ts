// @vitest-environment node
/** Facts of an answer against its sources (docs/visitor-widget/P2E.md §6). */
import { describe, expect, it } from 'vitest';
import { checkAnswerFacts, withoutFacts } from '../../../../shared/answerFacts';

const EN = `Our Team plan costs €1,299.90 per year (or €49.90 a month), 15% off for schools. Delivery takes 2-3 business days and costs 4.90 EUR.
Returns within 30 days. Order at https://shop.example/pricing?plan=team or write to help@shop.example, phone +49 30 1234567. Coupon code: SPRING-25. Model X200 weighs 1.5 kg. Founded in 2014.`;
const FA = 'هزینهٔ پلن حرفه‌ای ۲ میلیون و ارسال ۱۲۰٬۰۰۰ تومان است. پلن ماهانه ۲٬۰۰۰٬۰۰۰ تومان. مهلت مرجوعی ۷ روز است.';
const missing = (answer: string, sources: string[] = [EN], question = '') => checkAnswerFacts(answer, { sources, question }).missing.map((f) => `${f.kind}:${f.text}`);

/** The same facts in the languages' own shapes; the price is always there, most say the 30 days too. */
const SAME: ReadonlyArray<readonly [string, string]> = [
  ['de', 'Der Team-Tarif kostet 1.299,90 € pro Jahr oder 49,90 € im Monat, für Schulen 15 % weniger. Die Lieferung dauert 2–3 Werktage und kostet 4,90 €.'],
  ['fr', 'L’offre Team coûte 1 299,90 € par an. La livraison prend de 2 à 3 jours ouvrés. Retours sous 30 jours.'],
  ['es', 'El plan cuesta 1.299,90 euros al año; el envío tarda 2 o 3 días hábiles.'],
  ['ru', 'Тариф стоит 1 299,90 евро в год, скидка для школ 15 процентов, доставка 2–3 рабочих дня, возврат в течение 30 дней.'],
  ['uk', 'Тариф коштує 1 299,90 євро на рік, повернення протягом 30 днів.'],
  ['pl', 'Plan kosztuje 1299,90 euro rocznie, zwrot w ciągu 30 dni.'],
  ['ar', 'تكلف الخطة ١٬٢٩٩٫٩٠ يورو سنويًا والتوصيل خلال ٢ إلى ٣ أيام والإرجاع خلال ٣٠ يومًا.'],
  ['fa', 'پلن تیم سالانه ۱٬۲۹۹٫۹۰ یورو و ارسال ۲ تا ۳ روز است.'],
  ['tr', 'Plan yıllık 1.299,90 avro, okullara %15 indirim, iade süresi 30 gün.'],
  ['hi', 'यह प्लान सालाना 1,299.90 यूरो का है और वापसी 30 दिन के अंदर हो सकती है।'],
  ['zh-Hans', '该套餐每年1,299.90欧元，退货期限为30天，配送需要2至3天。'],
  ['ja', 'プランは年額1,299.90ユーロで、返品は30日以内です。'],
  ['ko', '요금은 연 1,299.90유로이며 30일 이내에 반품할 수 있습니다.'],
  ['he', 'התוכנית עולה 1,299.90 אירו לשנה, החזרה בתוך 30 ימים.'],
  ['id', 'Paketnya seharga €1.299,90 per tahun, pengembalian dalam 30 hari.'],
  ['ur', 'پلان کی قیمت 1,299.90 یورو سالانہ ہے اور واپسی 30 دن میں ہو سکتی ہے۔'],
];

describe('a fact written another way is the same fact', () => {
  it.each(SAME)('%s', (_, answer) => { expect(missing(answer)).toEqual([]); });
  it.each(SAME)('%s: and with another price or period it is not', (_, answer) => {
    const price = answer.replace(/299/, '399').replace(/۲۹۹/, '۳۹۹').replace(/٢٩٩/, '٣٩٩');
    expect(price).not.toBe(answer);
    expect(missing(price)).toEqual([expect.stringMatching(/^money:/)]);
    const period = answer.replace(/30/, '40').replace(/٣٠/, '٤٠');
    if (period !== answer) expect(missing(period)).toEqual([expect.stringMatching(/^duration:/)]);
  });

  it('Toman and Rial are one currency, and millions are written out or not', () => {
    expect(missing('Die Lieferung kostet 120.000 Toman, der Tarif 2 Millionen Toman (20.000.000 Rial).', [FA])).toEqual([]);
    expect(missing('Shipping is 1,200,000 Rial and the plan 2,000,000 Toman; returns within one week or 7 days.', [FA])).toEqual([]);
    expect(missing('Die Lieferung kostet 120.000 Rial.', [FA])).toEqual(['money:120.000 Rial']);
  });

  it('«۲/۵ میلیون» is two and a half, and a weekday no length of time', () => {
    expect(missing('Der Tarif kostet 2,5 Millionen Toman.', ['قیمت پلن ۲/۵ میلیون تومان است.'])).toEqual([]);
    expect(missing('ساعت ۱۰ روز شنبه باز هستیم.', ['Open on Saturday at 10:00.'])).toEqual([]);
  });

  it('links, addresses, phones, codes and ids', () => {
    expect(missing('Bestellen Sie hier: [Preise](https://shop.example/pricing?plan=team). E-Mail: help@shop.example, Telefon 030 1234567, Code SPRING-25, Modell X200.')).toEqual([]);
    expect(missing('Bestellung #A-1024 ist unterwegs.', [EN], 'Wo ist meine Bestellung A-1024?')).toEqual([]);
  });

  it('a total the answer works out in front of the reader', () => {
    expect(missing('2 × 49,90 € = 99,80 €, mit Versand (4,90 €) sind es 54,80 € für einen Monat.')).toEqual([]);
    expect(missing('Der Monat kostet 49,90 €, mit 15 % Rabatt 42,42 €.')).toEqual([]);
  });

  it('sources in words, and one currency named for a whole table', () => {
    expect(missing('Die Rückgabe ist 14 Tage lang möglich.', ['You can return it within fourteen days.'])).toEqual([]);
    expect(missing('Größe M kostet 20 €.', ['All prices in Euro. M: 20, L: 25'])).toEqual([]);
  });
});

describe('a fact the sources do not have', () => {
  it.each([
    ['Der Tarif kostet 1.399,90 € pro Jahr.', ['money:1.399,90 €']],
    ['Der Tarif kostet 49,90 $ im Monat.', ['money:49,90 $']],
    ['Der Jahrespreis ist 99,80 €.', ['money:99,80 €']],
    ['Schulen bekommen 20 % Rabatt.', ['percent:20']],
    ['Die Lieferung dauert 5 Tage.', ['duration:5 Tage']],
    ['Доставка займёт 24 часа.', ['duration:24 часа']],
    ['Siehe https://shop.example/preise und https://evil.example/pricing.', ['link:https://shop.example/preise', 'link:https://evil.example/pricing']],
    ['Schreiben Sie an hilfe@shop.example.', ['email:hilfe@shop.example']],
    ['Rufen Sie +49 30 7654321 an.', ['phone:+49 30 7654321']],
    ['Nutzen Sie den Code SPRING-52.', ['code:SPRING-52']],
    ['Das Modell X300 passt.', ['code:X300']],
  ])('%s', (answer, expected) => { expect(missing(answer)).toEqual(expected); });

  it('a small count or a year is noted, a number of thousands refused; list numbers are neither', () => {
    const check = checkAnswerFacts('1. Seit 2011 am Markt.\n2. Über 5000 Kunden.\nEs gibt 3 Tarife.', { sources: [EN], question: '' });
    expect(check.missing.map((f) => f.text)).toEqual(['5000']);
    expect(check.unsure.map((f) => f.text)).toEqual(['2011']);
  });
  it('an answer without facts has nothing to check', () => {
    expect(checkAnswerFacts('Gern, wobei kann ich helfen?', { sources: [], question: '' })).toEqual({ checked: 0, missing: [], unsure: [] });
  });
});

describe('the answer without them', () => {
  it('loses the sentence and nothing else', () => {
    const answer = 'Wir liefern nach Wien. Das kostet 9,90 €. Bestellen können Sie auf unserer Website.\n\n- Versand: 4,90 €\n- Express: 19,90 €';
    const { missing: wrong } = checkAnswerFacts(answer, { sources: [EN], question: '' });
    expect(wrong.map((f) => f.text)).toEqual(['9,90 €', '19,90 €']);
    expect(withoutFacts(answer, wrong, 'de')).toBe('Wir liefern nach Wien. Bestellen können Sie auf unserer Website.\n\n- Versand: 4,90 €');
  });
  it('is no answer when little is left', () => {
    for (const [answer, language] of [['Das kostet 9,90 €.', 'de'], ['Hier: Das kostet 9,90 €.', 'de'], ['费用是9.90欧元。', 'zh-Hans']] as const) {
      expect(withoutFacts(answer, checkAnswerFacts(answer, { sources: [EN], question: '' }).missing, language)).toBeNull();
    }
  });
});
