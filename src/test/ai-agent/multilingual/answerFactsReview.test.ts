// @vitest-environment node
/**
 * The fact check against near misses: a changed digit, a shortened link, a
 * count passed off as a price; and against correct answers in the languages
 * the assistant writes, which must reach the visitor as they are.
 */
import { describe, expect, it } from 'vitest';
import { checkAnswerFacts } from '../../../../shared/answerFacts';

const missing = (source: string, answer: string, language?: string, question = '') =>
  checkAnswerFacts(answer, { sources: [source], question, language }).missing.map((f) => f.text);

describe('a changed fact is caught', () => {
  it.each<[string, string, string, string]>([
    ['a longer coupon shortened', 'Use coupon SAVE15 at checkout.', 'Nutzen Sie den Gutschein SAVE1.', 'SAVE1'],
    ['another coupon', 'Use coupon SAVE15 at checkout.', 'Nutzen Sie den Gutschein SAVE10.', 'SAVE10'],
    ['an order id shortened', 'Order #10482 was shipped.', 'Ihre Bestellung #1048 ist unterwegs.', '#1048'],
    ['a link shortened', 'Plans: https://northwind.example/pro-2026/plans', 'Mehr: https://northwind.example/pro', 'https://northwind.example/pro'],
    ['another host', 'Shop: https://shop.de.example.com/x', 'Shop: https://shop.de/', 'https://shop.de/'],
    ['http for https', 'See https://shop.example/pay', 'Siehe http://shop.example/pay', 'http://shop.example/pay'],
    ['the path in other letters', 'See https://shop.example/r/AbC', 'Siehe https://shop.example/r/abc', 'https://shop.example/r/abc'],
    ['a domain nobody named', 'See https://shop.example/pay', 'Besuchen Sie shop-support.com für Hilfe.', 'shop-support.com'],
    ['an address shortened', 'Mail info@shop.example.com', 'Schreiben Sie an info@shop.example', 'info@shop.example'],
    ['the end of a bank account', 'IBAN DE89 3704 0044 0532 0130 00', 'IBAN: DE89 3704 0044 0532 0130 01', 'DE89 3704 0044 0532 0130 01'],
    ['an order number', 'Order 10482 was shipped.', 'Ihre Bestellung 10428 ist unterwegs.', '10428'],
    ['an order number of five digits', 'Your order number is 48213.', 'Ihre Bestellnummer ist 48231.', '48231'],
    ['a tracking number', 'Tracking 7788990021', 'Sendungsnummer 7788990012', '7788990012'],
    ['a short invoice number', 'Invoice 482 is paid.', 'Rechnung 428 ist bezahlt.', '428'],
    ['a phone number of another country', 'Call +49 30 1234567', 'Rufen Sie +43 30 1234567 an.', '+43 30 1234567'],
    ['kroner', 'It costs 499 kr.', 'Es kostet 599 kr im Jahr.', '599 kr'],
    ['a size', 'The plan has 50 GB of storage.', 'Der Tarif hat 500 GB Speicher.', '500 GB'],
    ['a size, though the number stands elsewhere', '50 GB of storage for 500 users.', 'Der Tarif hat 500 GB Speicher.', '500 GB'],
    ['a date', 'Delivery on 25.12.2026.', 'Lieferung am 15.12.2026.', '15.12.2026'],
    ['a date without its year', 'Delivery on 25.12.2026.', 'Lieferung am 28. Dezember.', '28. Dezember'],
    ['a date put together from two', 'From 3 May 2026 until 9 June 2026.', 'Bis 3. Juni 2026.', '3. Juni 2026'],
    ['a closing time', 'Open 9:00 to 17:00.', 'Geöffnet von 9:00 bis 18:00.', '18:00'],
    ['a closing time in words', 'Open 9 am to 6 pm.', 'Geöffnet bis 22:00 Uhr.', '22:00 Uhr'],
    ['the user count as a price', 'Pro costs €49 per month for 20 users.', 'Pro kostet 20 € im Monat.', '20 €'],
    ['the support hours as a price', 'Pro costs €49 per month. Support is there 24/7.', 'Pro kostet 24 € im Monat.', '24 €'],
    ['a price "worked out" from the days of delivery', 'The set costs €100. Delivery takes 2 days.', 'Das Set kostet 50 €. Die Lieferung dauert 2 Tage.', '50 €'],
    ['the same in one sentence', 'The set costs €100. Delivery takes 2 days.', 'Das Set (100 €) kostet jetzt 50 € und ist in 2 Tagen da.', '50 €'],
  ])('%s', (_name, source, answer, wrong) => {
    expect(missing(source, answer, 'de')).toEqual([wrong]);
  });

  it('a wrong price in the languages with their own signs', () => {
    expect(missing('Pro costs €49 for 20 users.', 'Тариф Pro стоит 20 €.', 'ru')).toHaveLength(1);
    expect(missing('Price: 490,000 Toman for 20 users.', 'قیمت ۲۰ هزار تومان است.', 'fa')).toHaveLength(1);
    expect(missing('Pro costs $49 for 20 users.', 'Pro 版每月 20 美元。', 'zh-Hans')).toHaveLength(1);
  });
});

describe('a correct answer passes', () => {
  it.each<[string, string, string, string]>([
    ['de', 'an is no year', 'The plan allows 25 files and 3 photos. Founded 1880.', 'Hängen Sie bis zu 25 Dateien an. Fügen Sie 3 Fotos an. Wir fingen 1880 an.'],
    ['it', 'ora is also now', 'The plan has 5 users.', 'Il piano ha 5 utenti ora.'],
    ['it', 'un\'ora', 'It takes 1 hour.', 'Ci vuole 1 ora.'],
    ['fr', 'un an', 'The warranty is 1 year, 3 years for Pro.', 'La garantie est de 1 an, 3 ans pour Pro.'],
    ['de', 'numbers in words', 'The warranty is twelve months. Return within sixty days, ninety for Pro.', 'Die Garantie beträgt 12 Monate. Rückgabe in 60 Tagen.'],
    ['de', 'eighteen', 'The warranty is eighteen months.', 'Die Garantie beträgt 18 Monate.'],
    ['de', 'Persian eighteen', 'گارانتی هجده ماه است.', 'Die Garantie beträgt 18 Monate.'],
    ['de', 'forty-five', 'Refunds take forty-five days.', 'Erstattungen dauern 45 Tage.'],
    ['fr', 'soixante-douze', 'Livraison en soixante-douze heures.', 'Livraison en 72 heures.'],
    ['en', 'vierundzwanzig', 'Lieferung in vierundzwanzig Stunden.', 'Delivery takes 24 hours.'],
    ['de', 'round the clock', 'Support is available 24/7.', 'Der Support ist rund um die Uhr erreichbar: 24 Stunden, 7 Tage.'],
    ['de', 'opening hours', 'Open Monday to Friday, 9 am to 5:30 pm.', 'Geöffnet Montag bis Freitag von 9 bis 17:30 Uhr.'],
    ['fr', 'opening hours', 'Open 9:00-18:00.', 'Ouvert de 9 h à 18 h.'],
    ['fa', 'opening hours', 'Open 9:00-18:00.', 'از ساعت ۹ تا ۱۸ باز است.'],
    ['es', 'a date', 'The sale ends on December 25, 2026.', 'La oferta termina el 25 de diciembre de 2026.'],
    ['de', 'a date the American way', 'The sale ends on 12/25/2026.', 'Der Verkauf endet am 25.12.2026.'],
    ['ru', 'a date', 'The sale ends on 2026-12-25.', 'Акция заканчивается 25 декабря 2026 года.'],
    ['ja', 'a date', 'The sale ends on December 25.', 'セールは12月25日に終了します。'],
    ['ko', 'a date', 'The sale ends on 2026-12-25.', '세일은 2026년 12월 25일에 끝납니다.'],
    ['pl', 'a date', 'The sale ends on May 3.', 'Promocja kończy się 3 maja.'],
    ['ar', 'a date', 'The sale ends on 25 December 2026.', 'ينتهي العرض في 25 ديسمبر 2026.'],
    ['de', 'a worked total', 'A license costs €49.90 per user.', 'Eine Lizenz kostet 49,90 €. Für 3 Nutzer zahlen Sie 149,70 €.'],
    ['de', 'a share', 'The team plan costs €100 for 4 users.', 'Der Tarif kostet 100 € für 4 Nutzer, also 25 € pro Nutzer.'],
    ['de', 'a year of months', 'Pro costs €10 per month.', 'Pro kostet 10 € im Monat, für 12 Monate also 120 €.'],
    ['de', 'a table in one currency', 'All prices in Euro.\nS: 10\nM: 20', 'M kostet 20 €.'],
    ['de', 'a price column', '| Plan | Price (EUR) | Users |\n| --- | --- | --- |\n| Pro | 49 | 20 |', 'Pro kostet 49 €.'],
    ['ko', 'a word on a link', 'See https://shop.example/pay', 'https://shop.example/pay에서 결제하세요.'],
    ['zh-Hans', 'a word on a link', 'See https://shop.example/pay', '请访问https://shop.example/pay。'],
    ['de', 'the site without its scheme', 'See https://www.shop.example/pay/', 'Unter shop.example/pay oder auf shop.example.'],
    ['de', 'a link in markdown', 'See https://shop.example/pay', 'Hier: [https://shop.example/pay](https://shop.example/pay).'],
    ['de', 'a phone the national way', 'Call +49 30 1234567', 'Rufen Sie 030 1234567 an.'],
    ['de', 'a code with a word on it', 'Coupon SAVE15. Model X200.', 'Mit dem SAVE15-Gutschein kaufen Sie das X200-Modell.'],
    ['de', 'an order', 'Order #10482, shipped 2026-12-20', 'Ihre Bestellung 10482 ging am 20.12.2026 raus.'],
    ['de', 'sizes', 'The plan has 50 GB, files up to 25MB.', 'Der Tarif hat 50 GB, Dateien bis 25 MB.'],
    ['ru', 'sizes', 'The plan has 50 GB.', 'В тарифе 50 ГБ.'],
    ['fr', 'sizes', 'The plan has 50 GB.', 'Le forfait offre 50 Go.'],
    ['ru', 'sums', 'It costs 1200 RUB, weight 2 kg.', 'Стоит 1 200 ₽, вес 2 кг.'],
    ['de', 'thousands', 'More than 10,000 customers.', 'Mehr als 10.000 Kunden.'],
    ['nl', 'days', 'Delivery in 3 business days.', 'Levering binnen 3 werkdagen.'],
    ['tr', 'days', 'Delivery in 3 business days.', 'Teslimat 3 iş günü sürer.'],
    ['hi', 'months', 'Warranty is 6 months.', 'वारंटी 6 महीने की है।'],
    ['he', 'days', 'Return within 14 days.', 'אפשר להחזיר תוך 14 ימים.'],
    ['id', 'days', 'Return within 14 days.', 'Pengembalian dalam 14 hari.'],
    ['uk', 'days', 'Return within 14 days.', 'Повернення протягом 14 днів.'],
    ['ur', 'days', 'Return within 14 days.', '14 دن کے اندر واپسی۔'],
    ['en', 'kronor', 'Kostar 499 kr.', 'It costs 499 SEK.'],
    ['de', 'a foreign weekday', 'Kids from 6 years.', 'Ab 6 Jahren.'],
  ])('%s: %s', (language, _name, source, answer) => {
    expect(missing(source, answer, language)).toEqual([]);
  });

  it('a length the sources give in words this file does not read is not called wrong', () => {
    const check = checkAnswerFacts('Die Garantie beträgt 18 Monate.', { sources: ['Garancija traje osamnaest months.', 'Return within 14 days.'], question: '', language: 'de' });
    expect(check.missing).toEqual([]);
    expect(check.unsure.map((f) => f.text)).toEqual(['18 Monate']);
  });
});
