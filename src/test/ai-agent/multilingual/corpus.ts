/**
 * One shop's knowledge in three languages and three questions about it in all
 * twenty visitor languages (docs/visitor-widget/P2E.md §14).
 *
 * The articles are long and the answer stands near the end, so a cut at the
 * beginning would lose it. Nothing here says which article answers by a word:
 * the vectors of the test world are by subject (`similarity`), close together
 * as those of a question in another language are. What a model says to a
 * question (`understood`) is written by hand as one would say it, with other
 * words than the articles' where there are some: it shows that the plumbing
 * finds the article with such words, not how well a real model does.
 */
import type { KnowledgeArticle } from './turnWorld';

type Ruled = 'en' | 'fa' | 'tr';

/** Six paragraphs about nothing anybody asks, before the answer. */
const PADDING: Record<Ruled, string[]> = {
  en: [
    'Northwind started as a small lamp workshop and still makes every shade by hand in the same building near the river.',
    'Our team looks after each piece from the first drawing to the final polish, and we keep the drawings for later repairs.',
    'Customers often send us photographs of their living rooms, and the best ones hang on the wall behind the counter.',
    'The colours follow the seasons: warm tones in autumn, pale ones in spring, and a few that stay all year round.',
    'We choose oak and beech from managed forests nearby and dry the boards slowly so that they do not bend.',
    'Every catalogue is printed on recycled paper, and the older editions can be read at the workshop on any quiet afternoon.',
  ],
  fa: [
    'نورث‌ویند از یک کارگاه کوچک چراغ‌سازی شروع شد و هنوز هر آباژور را در همان ساختمان کنار رودخانه با دست می‌سازد.',
    'همکاران ما هر قطعه را از طرح نخست تا صیقل پایانی همراهی می‌کنند و طرح‌ها را برای تعمیرهای بعدی نگه می‌دارند.',
    'مشتریان گاهی عکس اتاق نشیمن خود را می‌فرستند و بهترین عکس‌ها روی دیوار پشت پیشخوان نصب می‌شود.',
    'رنگ‌ها با فصل‌ها عوض می‌شوند: رنگ‌های گرم در پاییز، رنگ‌های روشن در بهار و چند رنگ که همیشه می‌مانند.',
    'چوب بلوط و راش را از جنگل‌های نزدیک انتخاب می‌کنیم و تخته‌ها را آرام خشک می‌کنیم تا خم نشوند.',
    'هر کاتالوگ روی کاغذ بازیافتی چاپ می‌شود و نسخه‌های قدیمی را می‌توان در کارگاه ورق زد.',
  ],
  tr: [
    'Northwind küçük bir lamba atölyesi olarak başladı ve her abajuru hâlâ nehir kenarındaki aynı binada elle yapıyor.',
    'Ekibimiz her parçayı ilk çizimden son cilaya kadar takip eder ve çizimleri ileride onarım için saklar.',
    'Müşterilerimiz bazen oturma odalarının fotoğraflarını yollar, en güzelleri tezgâhın arkasındaki duvarda durur.',
    'Renkler mevsimlerle değişir: sonbaharda sıcak tonlar, ilkbaharda açık tonlar ve hep kalan birkaç renk.',
    'Meşe ve kayını yakındaki ormanlardan seçer, tahtaları eğilmesin diye yavaşça kuruturuz.',
    'Her katalog geri dönüştürülmüş kâğıda basılır, eski baskılar sakin bir öğleden sonra atölyede okunabilir.',
  ],
};
/** Longer than any room a source gets (passages.ts WHOLE_PASSAGE_CHARS), then the answer. */
const long = (paragraphs: string[], answer: string) => [...Array.from({ length: 24 }, () => paragraphs).flat(), answer, paragraphs[0]].join('\n\n');
/** Two paragraphs each, so that no two articles read as copies of one another. */
const OWN: Array<[number, number]> = [[0, 1], [2, 3], [4, 5], [0, 3]];

const written: Record<Ruled, number> = { en: 0, fa: 0, tr: 0 };
const article = (id: string, locale: Ruled, title: string, answer: string): KnowledgeArticle => {
  const own = OWN[written[locale]++].map((i) => PADDING[locale][i]);
  return { id, slug: id, locale, title, content: long(own, answer), similarity: 0.33 };
};

export const ARTICLES: KnowledgeArticle[] = [
  article('en-shipping', 'en', 'Shipping and delivery times', 'We ship from Monday to Friday. Delivery to Austria takes 4 to 6 days and costs EUR 7.90; orders over EUR 80 ship free.'),
  article('en-hours', 'en', 'Showroom opening hours', 'The showroom is open Tuesday to Saturday from 10:00 to 18:00 and closed on public holidays.'),
  article('en-gift', 'en', 'Gift cards', 'A gift card is valid for three years and can be spent in several purchases.'),
  article('en-care', 'en', 'Cleaning your lamp', 'Unplug the lamp and wipe the shade with a dry cotton cloth, never with water.'),
  article('fa-refund', 'fa', 'بازگشت وجه', 'تا ۱۴ روز پس از دریافت کالا می‌توانید درخواست بازگشت وجه بدهید و مبلغ ظرف ۵ روز کاری به کارت شما برمی‌گردد.'),
  article('fa-warranty', 'fa', 'گارانتی چراغ‌ها', 'همه چراغ‌ها دو سال گارانتی دارند و تعمیر در این مدت رایگان است.'),
  article('fa-club', 'fa', 'باشگاه مشتریان', 'با هر خرید امتیاز می‌گیرید و امتیازها تا یک سال اعتبار دارند.'),
  article('fa-workshop', 'fa', 'کلاس ساخت آباژور', 'کلاس‌ها هر جمعه برگزار می‌شود و ظرفیت آن هشت نفر است.'),
  article('tr-invoice', 'tr', 'Fatura ve vergi numarası', 'Faturanızı Siparişlerim sayfasından indirebilirsiniz; şirket faturası için ödemeden önce vergi numarasını yazın.'),
  article('tr-assembly', 'tr', 'Avize montajı', 'Montaj için bir usta gönderebiliriz, randevu iki gün önceden alınır.'),
  article('tr-bulb', 'tr', 'Hangi ampul uygun', 'Masa lambaları E14, avizeler E27 ampul kullanır.'),
  article('tr-jobs', 'tr', 'Atölyemizde çalışmak', 'Açık pozisyonları her ayın başında bu sayfada duyururuz.'),
];

export interface Question {
  /** The article that answers it, and the words the visitor needs from it. */
  article: string;
  answer: string;
  /** What a model reads in it: the same whatever it is asked in. */
  understood: { english: string; search: Record<Ruled, string> };
  asked: Record<string, string>;
}

export const QUESTIONS: Record<string, Question> = {
  shipping: {
    article: 'en-shipping', answer: '4 to 6 days and costs EUR 7.90',
    understood: {
      english: 'How long does shipping to Austria take?',
      search: { en: 'shipping time delivery Austria days', fa: 'زمان ارسال به اتریش', tr: 'Avusturya kargo teslimat süresi' },
    },
    asked: {
      en: 'How long does shipping to Austria take?',
      fa: 'ارسال به اتریش چند روز طول می‌کشد؟',
      tr: 'Avusturya’ya kargo kaç günde gelir?',
      ar: 'كم يومًا يستغرق الشحن إلى النمسا؟',
      de: 'Wie lange dauert der Versand nach Österreich?',
      fr: 'Combien de temps prend la livraison en Autriche ?',
      es: '¿Cuánto tarda el envío a Austria?',
      it: 'Quanto tempo richiede la spedizione in Austria?',
      'pt-BR': 'Quanto tempo demora o envio para a Áustria?',
      nl: 'Hoe lang duurt de verzending naar Oostenrijk?',
      ru: 'Сколько дней занимает доставка в Австрию?',
      uk: 'Скільки днів триває доставка до Австрії?',
      pl: 'Ile trwa wysyłka do Austrii?',
      hi: 'ऑस्ट्रिया तक डिलीवरी में कितने दिन लगते हैं?',
      'zh-Hans': '寄到奥地利需要几天？',
      ja: 'オーストリアへの配送は何日かかりますか？',
      ko: '오스트리아까지 배송은 며칠 걸리나요?',
      he: 'כמה ימים לוקח המשלוח לאוסטריה?',
      id: 'Berapa lama pengiriman ke Austria?',
      ur: 'آسٹریا تک ڈیلیوری میں کتنے دن لگتے ہیں؟',
    },
  },
  refund: {
    article: 'fa-refund', answer: 'تا ۱۴ روز پس از دریافت کالا',
    understood: {
      english: 'How many days do I have to ask for my money back?',
      search: { en: 'refund period money back days', fa: 'مهلت درخواست بازگشت وجه', tr: 'para iadesi süresi kaç gün' },
    },
    asked: {
      en: 'How many days do I have to ask for my money back?',
      fa: 'چند روز برای درخواست بازگشت وجه وقت دارم؟',
      tr: 'Para iadesi istemek için kaç günüm var?',
      ar: 'كم يومًا لدي لطلب استرداد أموالي؟',
      de: 'Wie viele Tage habe ich, um mein Geld zurückzufordern?',
      fr: 'Combien de jours ai-je pour demander un remboursement ?',
      es: '¿Cuántos días tengo para pedir el reembolso?',
      it: 'Quanti giorni ho per chiedere il rimborso?',
      'pt-BR': 'Quantos dias eu tenho para pedir o reembolso?',
      nl: 'Hoeveel dagen heb ik om mijn geld terug te vragen?',
      ru: 'Сколько дней у меня есть, чтобы вернуть деньги?',
      uk: 'Скільки днів у мене є, щоб повернути гроші?',
      pl: 'Ile mam dni na zwrot pieniędzy?',
      hi: 'पैसे वापस माँगने के लिए मेरे पास कितने दिन हैं?',
      'zh-Hans': '我有多少天可以申请退款？',
      ja: '返金を申し込めるのは何日以内ですか？',
      ko: '환불은 며칠 안에 신청해야 하나요?',
      he: 'כמה ימים יש לי לבקש החזר כספי?',
      id: 'Berapa hari saya punya waktu untuk meminta pengembalian uang?',
      ur: 'رقم کی واپسی مانگنے کے لیے میرے پاس کتنے دن ہیں؟',
    },
  },
  invoice: {
    article: 'tr-invoice', answer: 'ödemeden önce vergi numarasını yazın',
    understood: {
      english: 'How do I get an invoice with my company tax number?',
      search: { en: 'company invoice tax number', fa: 'فاکتور با شماره مالیاتی شرکت', tr: 'şirket faturası vergi numarası' },
    },
    asked: {
      en: 'How do I get an invoice with my company tax number?',
      fa: 'چطور فاکتور با شماره مالیاتی شرکتم بگیرم؟',
      tr: 'Şirketimin vergi numarasıyla nasıl fatura alırım?',
      ar: 'كيف أحصل على فاتورة بالرقم الضريبي لشركتي؟',
      de: 'Wie bekomme ich eine Rechnung mit der Steuernummer meiner Firma?',
      fr: 'Comment obtenir une facture avec le numéro de TVA de mon entreprise ?',
      es: '¿Cómo consigo una factura con el NIF de mi empresa?',
      it: 'Come ottengo una fattura con la partita IVA della mia azienda?',
      'pt-BR': 'Como consigo uma nota fiscal com o CNPJ da minha empresa?',
      nl: 'Hoe krijg ik een factuur met het btw-nummer van mijn bedrijf?',
      ru: 'Как получить счёт с налоговым номером моей компании?',
      uk: 'Як отримати рахунок із податковим номером моєї компанії?',
      pl: 'Jak dostać fakturę z numerem NIP mojej firmy?',
      hi: 'मुझे अपनी कंपनी के टैक्स नंबर वाला बिल कैसे मिलेगा?',
      'zh-Hans': '怎么开带公司税号的发票？',
      ja: '会社の税番号が入った請求書はどうすればもらえますか？',
      ko: '회사 사업자 번호가 들어간 계산서는 어떻게 받나요?',
      he: 'איך אני מקבל חשבונית עם מספר העוסק של החברה שלי?',
      id: 'Bagaimana cara mendapatkan faktur dengan nomor pajak perusahaan saya?',
      ur: 'اپنی کمپنی کے ٹیکس نمبر والا انوائس کیسے ملے گا؟',
    },
  },
};

/** The articles as the vectors see them for one question: its own `near`, the rest at 0.33. */
export function articlesFor(question: Question, near: number): KnowledgeArticle[] {
  return ARTICLES.map((a) => (a.id === question.article ? { ...a, similarity: near } : a));
}

/** What a model answers when it is asked to read this question. */
export function readingOf(question: Question, language: string | null): string {
  return JSON.stringify({ language, ...question.understood });
}
