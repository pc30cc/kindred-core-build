/**
 * The pure part of two-way translation (docs/visitor-widget/P2B.md): what a
 * translation may not touch and how it comes back, which texts need none, the
 * languages of a conversation, and what makes two requests the same work.
 */
import { describe, expect, it } from 'vitest';
import {
  TRANSLATION_FAILURES, mayTranslateThread, translationFinalText, translationMaxTokens, translationOperationText,
  translationRunKey, translationSubject, type TranslationOperation,
} from '../../../shared/messageTranslation';
import { hasWordsToTranslate, missingParts, protectText, readableParts, restoreText, splitQuote } from '../../../shared/translationProtect';
import {
  certainLanguage, certainThroughout, decidesVisitorLanguage, languageTag, readingLanguage, sameLanguage, translationLanguage, visitorMessageLanguage,
} from '../../../shared/translationLanguage';
import { VISITOR_LANGUAGE_IDS } from '../../../shared/visitorLanguages';

describe('protected text', () => {
  const kept: Array<[string, string[]]> = [
    ['Bestellung #A-1024 vom 12.05.2026 über 1.299,00 €, siehe https://shop.example/a?x=1&y=2. Danke!',
      ['#A-1024', '12.05.2026', '1.299,00 €', 'https://shop.example/a?x=1&y=2']],
    ['Kod: YAZ25, kupon SUMMER; 249,90 TL ve $15 (USD 20)', ['YAZ25', 'SUMMER', '249,90 TL', '$15', 'USD 20']],
    ['فاکتور ۲۵۰٬۰۰۰ تومان را به info@example.test بفرستید، فایل فاکتور.pdf، ۵۰٪', ['۲۵۰٬۰۰۰', 'info@example.test', 'فاکتور.pdf', '۵۰٪']],
    ['Rufen Sie +49 30 1234567 an, e-mail und/oder iPhone15, order_id, `npm i`, {{name}} und {code}',
      ['+49 30 1234567', 'iPhone15', 'order_id', '`npm i`', '{{name}}', '{code}']],
    ['(see https://a.example/b_(c)) and shop.example.com, www.example.org/x!', ['https://a.example/b_(c)', 'shop.example.com', 'www.example.org/x']],
    ['Hallo.Bitte helfen Sie mir', []],
    ['```\nconst a = 1;\n``` geht nicht', ['```\nconst a = 1;\n```']],
    ['Your tracking number is 1Z999AA10123456784, order 7F3K9A or 7f3k9a', ['1Z999AA10123456784', '7F3K9A', '7f3k9a']],
    ['Use 25OFF or 10PERCENT, it costs 20k USD or 20k', ['25OFF', '10PERCENT', '20k USD', '20k']],
    ['Preis: 1200Euro, am 3rd, 10-DAY, 12:30Uhr', ['1200', '3', '10', '12:30']],
    ['Paket 5kg, 1,5GB und 10GB; ۲۰کیلو', ['5kg', '1,5GB', '10GB', '۲۰']],
    ['Your coupon code is SUMMER', ['SUMMER']],
    ['Use WELCOME at checkout, but do NOT share the code', ['WELCOME']],
    ['Indirim kodunuz: SONBAHAR. 10GB', ['SONBAHAR', '10GB']],
    ['SONBAHAR kodunu kullanabilirsiniz, kod 25off', ['SONBAHAR', '25off']],
    ['کد تخفیف شما SUMMER است', ['SUMMER']],
    ['Ihr Gutscheincode lautet SOMMER', ['SOMMER']],
    ['The SPRING-SALE starts NOW', ['SPRING-SALE']],
    ['PLEASE SEND THE CODE TO US', []],
    ['We do NOT have a CEO today', []],
    ['⟦1⟧ geschrieben', ['⟦', '1', '⟧']],
  ];
  it.each(kept)('%s', (source, parts) => {
    const taken = protectText(source);
    expect(taken.parts).toEqual(parts);
    expect(restoreText(taken.text, taken.parts)).toBe(source);
  });

  const code: Array<[string, string[]]> = [
    ['Open /etc/nginx/nginx.conf and wp-content/plugins/my-plugin, then .htaccess, .env.local and my.cnf.',
      ['/etc/nginx/nginx.conf', 'wp-content/plugins/my-plugin', '.htaccess', '.env.local', 'my.cnf']],
    ['Put it in C:\\xampp\\htdocs, ~/site or ../config/app.php; then style.scss, src/app/main.go, php.ini',
      ['C:\\xampp\\htdocs', '~/site', '../config/app.php', 'style.scss', 'src/app/main.go', 'php.ini']],
    ['Call getUser(), $cart->total() or items.push(). See /help/returns.', ['getUser()', '$cart->total()', 'items.push()', '/help/returns']],
    ['WordPress, WooCommerce und PayPal-Konto; mein iPhone, userName', ['WordPress', 'WooCommerce', 'PayPal', 'iPhone', 'userName']],
    ['See shop.md/pricing?x=1 and shop.example/a/b.html?x=1', ['shop.md/pricing?x=1', 'shop.example/a/b.html?x=1']],
    ['code summer25, kış25, лето25', ['summer25', 'kış25', 'лето25']],
    ['با کد تخفیف یلدا۱۴۰۴ یا «کد: summer25» بخرید', ['یلدا۱۴۰۴', 'summer25']],
    // Where words are written on to them.
    ['クーポンコードsummer10を使って、WordPressの.htaccessと請求書invoice.pdfをご覧ください', ['summer10', 'WordPress', '.htaccess', 'invoice.pdf']],
    ['詳しくはhttps://shop.example/aを見て、info@example.testへ。注文#A-1024は1,200円です', ['https://shop.example/a', 'info@example.test', '#A-1024', '1,200']],
    ['请打开wp-content/plugins/shop，运费20元。https://a.example/x。谢谢', ['wp-content/plugins/shop', '20', 'https://a.example/x']],
    ['iPhone15를 https://shop.example/a를 보세요', ['iPhone15', 'https://shop.example/a']],
    ['자세한 내용은 https://shop.example에서, 가격은 https://shop.example/a/입니다.', ['https://shop.example', 'https://shop.example/a/']],
    ['https://shop.example/aをご覧ください。https://shop.example/bで確認できます', ['https://shop.example/a', 'https://shop.example/b']],
    // Korean and Japanese in the address itself: all of it is the link.
    ['여기 https://blog.example.kr/2026년-이벤트/신청 를 보세요', ['https://blog.example.kr/2026년-이벤트/신청']],
    ['https://blog.example.kr/3월 와 https://blog.example.kr/v2업데이트 를 보세요', ['https://blog.example.kr/3월', 'https://blog.example.kr/v2업데이트']],
    ['https://ja.wikipedia.example/wiki/Cの歴史 と https://shop.example/2026年のお知らせ/A4サイズ を見て', ['https://ja.wikipedia.example/wiki/Cの歴史', 'https://shop.example/2026年のお知らせ/A4サイズ']],
    ['افزونهٔ WordPressرا با مدل۲۰۲۵ و info@example.testبفرستید', ['WordPress', '۲۰۲۵', 'info@example.test']],
  ];
  it.each(code)('code, files and names: %s', (source, parts) => {
    const taken = protectText(source);
    expect(taken.parts).toEqual(parts);
    expect(restoreText(taken.text, taken.parts)).toBe(source);
  });

  /** What people write to a shop: nothing in it but its numbers, links and addresses is kept from the model. */
  const words: Array<[string, string[]]> = [
    ['Unsere KundInnen und Mitarbeiter/innen zahlen 49 €/Monat/Nutzer inkl. MwSt.; per E-Mail/Telefon/Chat, eMail oder eCommerce', ['49 €']],
    ['Hallo.Bin ich hier richtig? Danke.Bitte melden .Danke', []],
    ['Herren/Damen/Kinder, Ja/Nein/Vielleicht, A/B-Test, km/h, z.B. Mo/Di/Mi und Kund(in)', []],
    ['Meine Bestellung sollte am 12. März zwischen 9:30 und 11 Uhr kommen, Größe 42; das KundInnenkonto geht nicht. hALLO?', ['12', '9:30', '11', '42']],
    ['سلام، سفارشم را دو روز پیش ثبت کردم و/یا هنوز نرسیده. لطفاً پیگیری کنید.', []],
    ['قیمت۲۵۰هزار تومان است؛ ساعت ۹ تا ۱۷ جواب می‌دهید؟', ['۲۵۰', '۹', '۱۷']],
    ['Siparişim gelmedi .nasıl iade ederim, 3günde gelir mi? ve/veya İstanbulKart', ['3']],
    ['注文した商品がまだ届きません。返品はどうすればいいですか？ファイルを送ります', []],
    // A month stays a word to the model: 12月 is "December".
    ['3日以内に届きます。12月25日から2026年1月3日まで休みです', ['3', '25', '2026', '3']],
    ['我三天前下的订单还没到，可以退货吗？', []],
    ['주문한 상품이 아직 안 왔어요. 총3개, 12월 25일', ['3', '25']],
  ];
  it.each(words)('no ordinary word: %s', (source, parts) => { expect(protectText(source).parts).toEqual(parts); });

  it('shows the model a name it writes around', () => {
    expect(protectText('Mein iPhone und WordPress-Plugin').text).toBe('Mein ⟦1|iPhone⟧ und ⟦2|WordPress⟧-Plugin');
  });

  it('hides links and addresses from the model, and shows it the numbers', () => {
    const { text } = protectText('Schreiben Sie an anna@example.test: 3 Stück, 19,99 €');
    expect(text).toBe('Schreiben Sie an ⟦1⟧: ⟦2|3⟧ Stück, ⟦3|19,99 €⟧');
  });

  it('puts every part back wherever the translation has it, whatever is written in the mark', () => {
    const { parts } = protectText('Bestellung #77 kostet 19,99 €');
    expect(restoreText('⟦2|19.99 EUR⟧ tutuyor: sipariş ⟦1⟧', parts)).toBe('19,99 € tutuyor: sipariş #77');
    expect(restoreText('سفارش ⟦۱⟧، ⟦ ۲ | ۱۹٫۹۹ ⟧', parts)).toBe('سفارش #77، 19,99 €');
  });

  it.each([
    ['missing', '⟦1⟧ tutar'], ['twice', '⟦1⟧ ⟦2⟧ ⟦2⟧'], ['made up', '⟦1⟧ ⟦2⟧ ⟦3⟧'], ['zero', '⟦0⟧ ⟦1⟧ ⟦2⟧'],
    ['broken', '⟦1⟧ ⟦2'], ['smuggled', '⟦1⟧ ⟦2⟧ \u00001\u0000'],
  ])('refuses a translation with a mark %s', (_, answer) => {
    expect(restoreText(answer, ['#77', '19,99 €'])).toBeNull();
  });

  it('knows when nothing is left to translate', () => {
    for (const s of ['https://a.example/x', '😀 12:30', '#77 19,99 €', '...']) expect(hasWordsToTranslate(protectText(s)), s).toBe(false);
    expect(hasWordsToTranslate(protectText('ok 12'))).toBe(true);
  });

  it('names what a correction dropped', () => {
    const source = 'Sipariş #77, 19,99 € ve 19,99 €';
    expect(missingParts(source, 'Bestellung #77: 19,99 € und 19,99 €')).toEqual([]);
    expect(missingParts(source, 'Bestellung: 19,99 €')).toEqual(['#77', '19,99 €']);
    // The same amount in other digits is not one that was dropped.
    expect(missingParts('۴۹٫۹۰ دلار یا ۳٬۵۰۰٬۰۰۰ تومان', 'It is $49.90 or 3,500,000 Toman.')).toEqual([]);
    expect(missingParts('۴۹٫۹۰ دلار', 'It is $49.80.')).toEqual(['۴۹٫۹۰']);
  });

  it('gives a reader numbers in digits they know, the same value; ids, codes and links as they were typed', () => {
    const taken = protectText('سفارش #۷۷: ۳٬۵۰۰٬۰۰۰ تومان یا ۴۹٫۹۰ دلار، ۲۰٪ تخفیف تا ۱۴۰۵/۱۰/۴، https://shop.example/کد/۱۲');
    expect(restoreText(taken.text, readableParts(taken, 'de')))
      .toBe('سفارش #۷۷: 3,500,000 تومان یا 49.90 دلار، 20% تخفیف تا 1405/10/4، https://shop.example/کد/۱۲');
    for (const own of ['fa', 'ar', 'ur']) expect(readableParts(taken, own)).toEqual(taken.parts);
    const german = protectText('19,99 € und 1.299,00 €');
    for (const target of ['fa', 'en']) expect(readableParts(german, target)).toEqual(['19,99 €', '1.299,00 €']);
  });

  it('parts a reply from the quote above it, and nothing else', () => {
    expect(splitQuote('> Anna: hi\n> there\n\nMerhaba\n> x')).toEqual({ quote: '> Anna: hi\n> there\n\n', own: 'Merhaba\n> x' });
    expect(splitQuote('> only')).toEqual({ quote: '> only', own: '' });
    for (const text of ['Merhaba', '\n a > b', '']) expect(splitQuote(text)).toEqual({ quote: '', own: text });
  });

  it('reads the longest message of any shape quickly', () => {
    const start = performance.now();
    for (const s of ['a.', '1-', 'code ', '```', '(', '⟦', '@a', 'سلام ', 'https://a.b/)', '0A', '1k', 'A-', 'AB_', 'KOD ', '1-A', '> a\n', '1 2', '9.,', 'a/', '/a', 'aA', 'a.b/', './', 'あ', '月1', 'é1', '$a', 'کد ']) {
      const long = s.repeat(Math.floor(4000 / s.length));
      const { text, parts } = protectText(long);
      expect(restoreText(text, parts)).toBe(long);
      certainLanguage(long);
    }
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});

describe('languages', () => {
  it.each([
    ['tr', 'Merhaba, siparişim ne zaman gelir acaba?'], ['en', 'Where is my order? It was sent two weeks ago.'],
    ['fa', 'سلام سفارش من کی می رسد؟ برای تهران است'], ['ar', 'مرحبا، هل وصلت الشحنة إلى المدينة؟'], ['ur', 'میرا آرڈر کب تک آئے گا، بتا دیں'],
    ['ru', 'Здравствуйте, когда привезут мой заказ, это важно?'], ['uk', 'Добрий день, коли приїде моє замовлення її'],
    ['ja', 'こんにちは、注文はいつ届きますか、教えて'], ['ko', '안녕하세요 제 주문은 언제 도착하나요'], ['he', 'שלום מתי ההזמנה שלי תגיע אליי'],
  ])('%s is proved by its own words', (id, text) => expect(certainLanguage(text)).toBe(id));

  it.each([
    'ok', 'مرسی', 'https://example.com/this-is-my-order-and-where-is-it', 'Guten Tag, wann kommt meine Bestellung?',
    'Is Kargoya verdik this siparişin and the my order you want?', 'We hebben de bestelling in het magazijn en is was me on time', 'Salam, sifarişim nə vaxt gələcək bilmək istəyirəm',
    'سلام سيپاريشيم نه زامان گله جک چوخ گئجدير', 'माझी ऑर्डर कधी येईल ते सांगा', 'Кога ще пристигне моята поръчка, моля',
    'Merhaba, siparişim ne zaman gelir? سفارش من کی می رسد؟',
  ])('never guesses: %s', (text) => expect(certainLanguage(text)).toBeNull());

  it('a text is in one language throughout only when every line is', () => {
    const line = 'Your order was sent and it is on the way to you.';
    expect(certainThroughout(`${line}\n\n12:30\n${line}`)).toBe('en');
    expect(certainThroughout(`${line}\n${line}\nKargoya verdik`)).toBeNull();
    expect(certainThroughout('12:30')).toBeNull();
  });

  it('compares languages as a reader does', () => {
    expect(sameLanguage('pt-PT', 'pt-BR')).toBe(true);
    expect(sameLanguage('en-GB', 'en')).toBe(true);
    expect(sameLanguage('sv-SE', 'sv')).toBe(true);
    expect(sameLanguage('zh-Hant', 'zh-Hans')).toBe(false);
    expect(sameLanguage('de', 'nl')).toBe(false);
    expect(sameLanguage(null, null)).toBe(false);
  });

  it('takes a model\'s tag only in a tag\'s shape', () => {
    expect(['DE', 'pt_PT', 'zh-CN', 'sv-SE', 'und', 'German', '', 7, 'de; x'].map(languageTag))
      .toEqual(['de', 'pt-BR', 'zh-Hans', 'sv-se', null, null, null, null, null]);
    expect(VISITOR_LANGUAGE_IDS.map(translationLanguage)).toEqual([...VISITOR_LANGUAGE_IDS]);
    expect(translationLanguage('sv')).toBeNull();
  });

  it('a member reads in their choice, else in their panel\'s language', () => {
    expect(readingLanguage('de', 'fa')).toEqual({ language: 'de', chosen: true });
    expect(readingLanguage(null, 'fa')).toEqual({ language: 'fa', chosen: false });
    expect(readingLanguage('xx', '??')).toEqual({ language: 'en', chosen: false });
  });

  it('a visitor is answered in the operator\'s choice, what they write, what they read', () => {
    expect(visitorMessageLanguage({ override: 'fr', detected: 'de', widget: 'en' })).toEqual({ language: 'fr', source: 'operator' });
    expect(visitorMessageLanguage({ override: null, detected: 'de-AT', widget: 'en' })).toEqual({ language: 'de', source: 'detected' });
    expect(visitorMessageLanguage({ override: null, detected: null, widget: 'en' })).toEqual({ language: 'en', source: 'widget' });
    // Swedish is not on offer: nobody is answered in the widget's English instead without being asked.
    expect(visitorMessageLanguage({ override: null, detected: 'sv', widget: 'en' })).toEqual({ language: null, source: 'none' });
    expect(visitorMessageLanguage({ override: null, detected: null, widget: null })).toEqual({ language: null, source: 'none' });
  });

  it('"ok" does not change the language a visitor is answered in', () => {
    expect(decidesVisitorLanguage('ok danke')).toBe(false);
    expect(decidesVisitorLanguage('https://example.com/aaaaaaaaaaaaaaaa')).toBe(false);
    expect(decidesVisitorLanguage('Wo ist meine Bestellung?')).toBe(true);
  });
});

describe('the operation', () => {
  const op: TranslationOperation = {
    workspaceId: 'w', conversationId: 'c', direction: 'outbound', subject: translationSubject({ authorId: 'u', draftId: 'd' }),
    revision: 'r', sourceLanguage: null, targetLanguage: 'de',
  };
  it('is another one when any part differs', () => {
    const variants: TranslationOperation[] = [
      op, { ...op, workspaceId: 'x' }, { ...op, conversationId: 'x' }, { ...op, direction: 'inbound' },
      { ...op, subject: translationSubject({ authorId: 'u2', draftId: 'd' }) }, { ...op, subject: translationSubject({ messageId: 'd' }) },
      { ...op, revision: 'x' }, { ...op, sourceLanguage: 'en' }, { ...op, targetLanguage: 'fr' },
    ];
    expect(new Set(variants.map(translationOperationText)).size).toBe(variants.length);
    expect(translationOperationText({ ...op })).toBe(translationOperationText(op));
  });

  it('has a run per try, and a token ceiling that grows with the text', () => {
    expect(translationRunKey('t', 2)).toBe('message_translation:t:2');
    expect([1, 1_000, 4_000].map(translationMaxTokens)).toEqual([600, 2_200, 7_600]);
  });

  it('sends the correction when there is one', () => {
    expect(translationFinalText({ translated_text: 'a', corrected_text: null })).toBe('a');
    expect(translationFinalText({ translated_text: 'a', corrected_text: 'b' })).toBe('b');
  });

  it('shows only with the plan, in a website conversation, to who answers in the Inbox', () => {
    const on = { planValue: true, usesInbox: true, widgetChannel: true };
    expect(mayTranslateThread(on)).toBe(true);
    for (const off of [{ planValue: 'true' }, { planValue: undefined }, { usesInbox: false }, { widgetChannel: false }]) {
      expect(mayTranslateThread({ ...on, ...off } as typeof on)).toBe(false);
    }
    expect(new Set(TRANSLATION_FAILURES).size).toBe(TRANSLATION_FAILURES.length);
  });
});
