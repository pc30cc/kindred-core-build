/**
 * The language a visitor writes in, told by what they really write to a shop
 * or a support desk: words, not letters (server/services/ai-agent/language.ts,
 * shared/latinLanguage.ts), and the language the answer is in.
 */
import { describe, expect, it } from 'vitest';
import {
  decideResponseLanguage, detectInputLanguage, detectInputLanguageDetailed,
} from '../../../server/services/ai-agent/language.js';
import { detectReplyLocale } from '@/lib/inboxLanguage';

const ALLOWED = ['en', 'tr', 'fa'];
const read = (text: string) => {
  const d = detectInputLanguageDetailed(text, { allowedLocales: ALLOWED });
  return d.other ? 'other' : d.language;
};

const TR = [
  'Merhaba',
  'Siparişim nerede?',
  'Kargo kaç günde gelir?',
  "Almanya'ya gönderim yapıyor musunuz?",
  'Bir temsilciyle görüşmek istiyorum',
  'Ürünü iade edebilir miyim?',
  'Fiyatı ne kadar?',
  'Teşekkür ederim',
  'Bu çantanın siyah rengi stokta var mı acaba?',
  'Kredi kartıyla ödeme yapabilir miyim?',
  'Üye olmadan alışveriş yapabilir miyim?',
  'İyi günler, siparişimi iptal etmek istiyorum.',
  'Hesabıma giriş yapamıyorum, şifremi unuttum',
  'siparisim nerede',
  'SIPARISIM NEREDE KALDI',
  'merhaba kargo ne zaman gelir',
  'bu urun var mi',
  'nasil iade yapabilirim',
  'fiyat ne kadar',
  'odeme yapamiyorum',
  'kac gunde gelir',
  'tesekkurler iyi gunler',
  'selam bir sey sorabilir miyim',
  'kargom hala gelmedi',
  'temsilciye baglanmak istiyorum',
  'hangi bedenler var',
  'kapida odeme var mi',
  'iPhone 15 Pro stokta var mı',
  'iphone 15 pro stokta var mi',
  'Online ödeme güvenli mi?',
  'Refund alabilir miyim?',
  'evet',
  'tamam',
  'Çok pahalı',
  'Mağazanız nerede?',
  'Hello, siparişim nerede?',
  'Ne kadar sürer?',
  'İndirim kodu çalışmıyor',
  'adresimi degistirmek istiyorum',
  'beden tablosu nerede',
  'kac tl',
  'ürün geldi ama bozuk',
  'SİPARİŞ NEREDE',
  'canli destek',
  'el cantasi bos mu',
  'telefon numaraniz',
  'anladim',
];

const EN = [
  'Where is my order?',
  'Do you ship to Germany?',
  'Is it available in blue?',
  'I want a refund',
  'thanks a lot',
  'How much is it?',
  'hello',
  'Can I pay by card?',
  'My name is Ayşe Yılmaz, where is my package?',
  "I'd like to talk to a human",
  'cancel my subscription',
  "it doesn't work",
  'no one answered me yesterday',
  'What are your opening hours?',
  'the discount code is broken',
  'Is the Kadıköy store open today?',
  'My order #1234 has not arrived',
  'Do you have this in size M?',
  'how do I reset my password',
  'please help',
  'can i change my address',
  'Thanks Ayşe',
  'Is my kargo late?',
  'Is it in stock?',
  "Don't you ship on Sundays?",
  'which size should I get',
  'too expensive',
];

const OTHER = [
  'Wo ist meine Bestellung?',
  'Können Sie nach Österreich liefern?',
  'Ich möchte mein Geld zurück',
  'Haben Sie das auch in Größe 42?',
  'Wie lange dauert der Versand?',
  'Guten Tag, ich brauche Hilfe',
  'Was kostet die Lieferung nach München?',
  'Vielen Dank für Ihre Hilfe',
  'Où est ma commande ?',
  'Bonjour, je voudrais être remboursé',
  'Combien coûte la livraison ?',
  'Avez-vous ce modèle en noir ?',
  'Ça va, merci beaucoup',
  'Quand vais-je recevoir mon colis ?',
  'Je veux parler à une personne',
  '¿Dónde está mi pedido?',
  '¿Cuánto cuesta el envío?',
  'Hola, quiero devolver un producto',
  'Gracias por la ayuda',
  'Necesito hablar con una persona, por favor',
  '¿Tienen pingüinos de peluche?',
  'Onde está a minha encomenda?',
  'Não recebi o meu pedido',
  'Haben Sie Größe L auf Lager?',
  'Süße Tasche, wo kann ich sie kaufen?',
  "Je n'ai pas reçu ma commande",
  'Quiero cambiar la dirección de envío',
  '¿Hacen envíos a España?',
  'Wo bleibt mein Paket?',
];

const UNKNOWN = [
  'ok',
  'OK',
  '12345',
  'SP-1234',
  '#A-99812',
  'https://shop.example.com/siparis/12',
  'www.example.com/order/where-is-my',
  'mail@merhaba.com',
  'iPhone 15 Pro',
  'Nike Air Max 270',
  'La Mer',
  'El Paso',
  'Los Angeles',
  'Paket?',
  'Müller',
  '👍',
  'John Smith',
  'Friedrichstraße 12, 10117 Berlin',
  'müsli',
  'Zoë',
  'thx',
];

const FA = [
  'سلام',
  'سلام خوب هستم؟',
  'قرار بود زود برسد',
  'ارسال به شیراز',
  'رنگ آبی موجود است؟',
  'سلام، سفارش من کجاست؟',
  'سلام iPhone 15 Pro Max 256GB دارید؟',
  'محصول The North Face موجود است',
  'ممنون',
  'قیمت این محصول چنده؟',
  'سفارش من ارسال شده',
  'چه زمانی ارسال می‌شود',
  'الان سفارش دادم',
  'البته',
  'لطفا راهنمایی کنید',
  'می خوام با پشتیبان حرف بزنم',
  'خوبه',
  'بله',
  'نه ممنون',
  'رنگ دیگر دارد؟',
  'موجود شد خبر بدهید',
  'سلام و خسته نباشید',
];

const AR = [
  'مرحبا',
  'أين طلبي؟',
  'كم السعر؟',
  'ما هو السعر',
  'السلام عليكم',
  'هل المنتج متوفر؟',
  'أريد استرجاع المبلغ',
  'متى يصل الطلب',
  'شكرا',
  'هل عندكم توصيل',
  'كيف أدفع',
  'الدفع عند الاستلام',
  'اريد التحدث مع موظف',
  'لماذا تأخر الطلب',
  'نعم',
  'هذا هو السعر',
];

describe('what the visitor writes', () => {
  it.each(TR)('Turkish: %s', (text) => {
    expect(read(text)).toBe('tr');
    expect(detectInputLanguage(text, { allowedLocales: ALLOWED })).toBe('tr');
    expect(detectReplyLocale(text)).toBe('tr');
  });
  it.each(EN)('English: %s', (text) => {
    expect(read(text)).toBe('en');
    expect(detectInputLanguage(text, { allowedLocales: ALLOWED })).toBe('en');
    expect(detectReplyLocale(text)).toBe('en');
  });
  it.each(OTHER)('German: %s', (text) => {
    expect(read(text)).toBe('other');
  });
  it.each(UNKNOWN)('no language: %s', (text) => {
    expect(read(text)).toBe('unknown');
    expect(detectInputLanguage(text, { allowedLocales: ALLOWED })).toBe('unknown');
  });
  it.each(FA)('Persian: %s', (text) => {
    expect(read(text)).toBe('fa');
    expect(detectInputLanguage(text, { allowedLocales: ALLOWED })).toBe('fa');
    expect(detectReplyLocale(text)).toBe('fa');
  });
  it.each(AR)('Arabic: %s', (text) => {
    expect(read(text)).toBe('ar');
    expect(detectInputLanguage(text, { allowedLocales: ALLOWED })).toBe('ar');
  });

  it('nothing written is no language', () => {
    expect(read('')).toBe('unknown');
    expect(read('   ')).toBe('unknown');
  });
});

describe('the language of the answer', () => {
  const answer = (visitorText: string, over: Partial<Parameters<typeof decideResponseLanguage>[0]> = {}) =>
    decideResponseLanguage({ visitorText, widgetLocale: 'en', workspaceLocale: 'en', allowedLocales: ALLOWED, ...over }).responseLanguage;

  it('a Turkish visitor of an English workspace is answered in Turkish, an English one of a Turkish shop in English', () => {
    for (const text of TR) expect(answer(text), text).toBe('tr');
    for (const text of EN) expect(answer(text, { widgetLocale: 'tr', workspaceLocale: 'tr', shownLocale: 'tr' }), text).toBe('en');
    for (const text of FA) expect(answer(text, { shownLocale: 'en' }), text).toBe('fa');
  });

  it('a German, French or Spanish visitor is answered in English, also on a Turkish or Persian widget', () => {
    for (const text of OTHER) {
      expect(answer(text, { widgetLocale: 'tr', workspaceLocale: 'tr', shownLocale: 'tr' }), text).toBe('en');
      expect(answer(text, { widgetLocale: 'fa', workspaceLocale: 'fa', shownLocale: 'fa' }), text).toBe('en');
    }
  });

  it('a text that says nothing: what the widget shows, then its setting, then the workspace, then English', () => {
    for (const text of UNKNOWN) {
      expect(answer(text, { shownLocale: 'tr' }), text).toBe('tr');
      expect(answer(text, { widgetLocale: 'fa' }), text).toBe('fa');
      expect(answer(text, { widgetLocale: 'auto', workspaceLocale: 'tr' }), text).toBe('tr');
      expect(answer(text, { widgetLocale: null, workspaceLocale: null }), text).toBe('en');
    }
  });

  it('a shown language that is not offered, or is no language, is not followed', () => {
    expect(answer('ok', { shownLocale: 'de', widgetLocale: 'tr' })).toBe('tr');
    expect(answer('ok', { shownLocale: '../../x', widgetLocale: 'tr' })).toBe('tr');
    expect(answer('ok', { shownLocale: 'tr-TR' })).toBe('tr');
  });

  it('on a Persian-only platform every answer is Persian', () => {
    for (const text of [...TR, ...EN, ...OTHER, ...UNKNOWN, ...AR, ...FA]) {
      expect(answer(text, { allowedLocales: ['fa'], shownLocale: 'fa' }), text).toBe('fa');
    }
  });

  it('Arabic keeps being Arabic where it is offered, and is never taken for Persian', () => {
    for (const text of AR) {
      expect(answer(text, { allowedLocales: ['en', 'fa', 'ar'] }), text).toBe('ar');
      expect(answer(text, { shownLocale: 'tr' }), text).toBe('tr');
    }
    // A greeting both languages write stays as it was where both are offered.
    expect(answer('سلام', { allowedLocales: ['en', 'fa', 'ar'] })).toBe('ar');
  });
});

describe('a very long text without a space', () => {
  // Read again from each of its letters it would take many seconds, and the
  // server answers nobody meanwhile.
  it.each(['я', 'ي', '中', 'a-', 'a.', 'a@', "n't", '\u200c'])('of "%s" is read in one pass', (unit) => {
    const text = unit.repeat(60_000).slice(0, 60_000);
    const started = performance.now();
    read(text);
    expect(performance.now() - started).toBeLessThan(3_000);
  });

  it('links and addresses still say nothing about the language around them', () => {
    expect(read('https://example.com/where-is-my-order')).toBe('unknown');
    expect(read('someone@where-is-my-order.example')).toBe('unknown');
    expect(read('siparişim my-shop.com')).toBe('tr');
    expect(read('siparişmy-shop.com')).toBe('tr');
    expect(read("I'm (you're) can't")).toBe('en');
  });
});
