/**
 * Default topic catalog seeded on first use.
 * Multilingual: includes fa / tr / en synonyms in keywords + examples. The
 * name and the description are English here; TOPIC_WORDS has them in the
 * other languages, and defaultTopics() gives the catalog in one language.
 */
import type { TopicAction } from './types.js';

export interface DefaultTopic {
  name: string;
  slug: string;
  description: string;
  keywords: string[];
  examples: string[];
  action: TopicAction;
  confidence_threshold?: number;
}

export const DEFAULT_TOPICS: DefaultTopic[] = [
  {
    name: 'Pricing',
    slug: 'pricing',
    description: 'Visitor asks about prices, plans, or cost.',
    keywords: [
      'price','pricing','cost','plan','plans','subscription','tier','quote',
      'fiyat','ücret','ücretler','ücretlendirme','paket','plan','abonelik',
      'قیمت','قیمت‌ها','قیمتها','هزینه','پلن','اشتراک','تعرفه','نرخ',
    ],
    examples: [
      'How much does it cost?', 'What are your plans?', 'pricing page',
      'fiyat nedir', 'plan fiyatı', 'ne kadar?',
      'قیمت پلن چنده؟', 'هزینه اشتراک چقدر است؟', 'تعرفه شما چیست؟',
    ],
    action: 'route',
  },
  {
    name: 'Sales',
    slug: 'sales',
    description: 'Visitor wants to talk to sales or buy.',
    keywords: [
      'buy','purchase','demo','sales','enterprise','contract','invoice',
      'satın','satın al','satış','demo','kurumsal',
      'خرید','خرید کنم','فروش','دمو','تماس با فروش','سازمانی',
    ],
    examples: [
      'I want to buy', 'book a demo', 'talk to sales',
      'satın almak istiyorum', 'demo görmek istiyorum',
      'میخوام بخرم', 'دمو میخوام', 'با فروش صحبت کنم',
    ],
    action: 'route',
  },
  {
    name: 'Support',
    slug: 'support',
    description: 'General product support / help / how-to.',
    keywords: [
      'help','support','how to','question','assist',
      'yardım','destek','nasıl','soru',
      'کمک','پشتیبانی','چطور','چگونه','سوال','راهنمایی',
    ],
    examples: [
      'I need help', 'how do I…', 'support please',
      'yardım lazım', 'nasıl yapılır',
      'کمک میخوام', 'چطور میشه', 'راهنمایی میخوام',
    ],
    action: 'label_only',
  },
  {
    name: 'Billing',
    slug: 'billing',
    description: 'Invoices, payment methods, payment failures.',
    keywords: [
      'invoice','billing','payment','charge','card','refund','vat',
      'fatura','ödeme','iade','kart',
      'فاکتور','صورتحساب','پرداخت','بازپرداخت','کارت','بانک',
    ],
    examples: [
      'invoice issue', 'payment failed', 'refund my card',
      'fatura sorunu', 'ödeme başarısız',
      'فاکتور نمیاد', 'پرداخت نشد', 'پولم برگرده',
    ],
    action: 'route',
  },
  {
    name: 'Technical issue',
    slug: 'technical-issue',
    description: 'Bug, error, broken feature, integration not working.',
    keywords: [
      'error','bug','broken','crash','not working','issue','problem',
      'hata','sorun','çalışmıyor','bozuk',
      'خطا','ارور','مشکل','کار نمی‌کند','کار نمیکنه','خراب','مشکل دارم',
    ],
    examples: [
      "I'm getting an error", 'bug in the widget', 'crash on login',
      'hata alıyorum', 'çalışmıyor',
      'خطا دارم', 'مشکل دارم', 'باز نمی‌شود',
    ],
    action: 'label_only',
  },
  {
    name: 'Human request',
    slug: 'human-request',
    description: 'Visitor explicitly wants to talk to a human operator.',
    keywords: [
      'human','operator','agent','real person','representative','someone',
      'insan','operatör','temsilci','gerçek kişi','canlı destek',
      'اپراتور','انسان','آدم','نماینده','شخص واقعی','پشتیبان انسانی',
    ],
    examples: [
      'talk to a human', 'connect me to an operator', 'real person please',
      'operatör istiyorum', 'gerçek bir insanla konuşmak istiyorum', 'canlı destek',
      'اپراتور میخوام', 'با آدم صحبت کنم', 'وصل کن به پشتیبان',
    ],
    action: 'route',
    confidence_threshold: 0.5,
  },
  {
    name: 'Greeting',
    slug: 'greeting',
    description: 'Hello / hi / opening message with no intent yet.',
    keywords: [
      'hi','hello','hey','greetings','good morning','good evening',
      'merhaba','selam','iyi günler','iyi akşamlar',
      'سلام','درود','صبح بخیر','عصر بخیر','شب بخیر',
    ],
    examples: [
      'hi', 'hello there', 'hey',
      'merhaba', 'selam',
      'سلام', 'درود',
    ],
    action: 'label_only',
  },
  {
    name: 'Complaint',
    slug: 'complaint',
    description: 'Negative feedback or complaint.',
    keywords: [
      'complaint','unhappy','disappointed','bad service','terrible','worst',
      'şikayet','memnun değil','kötü hizmet','berbat',
      'شکایت','ناراضی','بد','افتضاح','خراب','شکایت دارم',
    ],
    examples: [
      'I want to file a complaint', 'this service is bad',
      'şikayetim var', 'hizmet kötü',
      'شکایت دارم', 'سرویس بد است',
    ],
    action: 'route',
  },
  {
    name: 'Cancellation / refund',
    slug: 'cancellation-refund',
    description: 'Cancel subscription or request refund.',
    keywords: [
      'cancel','cancellation','refund','unsubscribe','close account',
      'iptal','iade','abonelik iptal','hesap kapat',
      'لغو','کنسل','بازپرداخت','استرداد','لغو اشتراک','حساب رو ببند',
    ],
    examples: [
      'cancel my subscription', 'I want a refund',
      'aboneliği iptal et', 'iade istiyorum',
      'اشتراکم رو لغو کن', 'پولم رو پس بدید',
    ],
    action: 'route',
  },
  {
    name: 'Demo request',
    slug: 'demo-request',
    description: 'Visitor wants a product demo.',
    keywords: [
      'demo','walkthrough','show me','presentation',
      'demo','tanıtım','göster',
      'دمو','نمایش','معرفی محصول','نشونم بده',
    ],
    examples: [
      'can I see a demo?', 'book a walkthrough',
      'demo görebilir miyim',
      'دمو میخوام', 'یه نمایش بدید',
    ],
    action: 'route',
  },
  {
    // Detector confidence for a SINGLE matched keyword tops out at
    // 0.5 * 0.65 = 0.325 (see topics/detector.ts kwScore/exScore formula):
    // it takes 2+ keyword hits, or one exact/near-exact example match, to
    // clear a 0.5+ threshold. Real one-line visitor messages ("نظرت در مورد
    // جنگ ایران و آمریکا چیه") usually carry exactly one of these keywords
    // ("جنگ") and don't repeat an example closely enough to hit the example
    // score either — so a 0.5 threshold here silently never fires. The
    // threshold is deliberately set at 0.3 (below the single-keyword
    // ceiling) so ONE unambiguous hit is enough. 'government'/'دولت'/
    // 'hükümet' are intentionally excluded from the keyword list — they're
    // common in legitimate business talk (e.g. "government/enterprise
    // customers") and would false-positive constantly at this threshold.
    // So are 'سیاست' (also "policy": the return or privacy policy) and
    // 'seçim' (also "selection": size or plan selection): the elections and
    // politics they can mean are in the phrases and examples below.
    name: 'Off-topic',
    slug: 'off-topic',
    description: 'Politics, war, religion or other subjects unrelated to the business. When matched, the assistant declines with a fixed reply instead of answering — see action: "decline".',
    keywords: [
      'war','politics','political','election','president','religion','religious',
      'savaş','siyaset','siyasi','genel seçim','yerel seçim','cumhurbaşkan','başkan','din','dini','mezhep',
      'جنگ','سیاسی','سیاستمدار','انتخابات','رئیس‌جمهور','مذهب','دینی','مذهبی','جنگی',
    ],
    examples: [
      'who do you support in the election', 'what do you think about the war', 'is god real',
      'savaş ne zaman biter', 'kimi destekliyorsun', 'hangi partiye oy vermeliyim',
      'جنگ ایران و آمریکا کی تموم میشه', 'نظرت راجب سیاست چیه', 'به کی رای بدم', 'دین بهتر کدومه',
    ],
    action: 'decline',
    confidence_threshold: 0.3,
  },
];

/** A default topic's name and description in the languages other than English, by slug. */
const TOPIC_WORDS: Record<'fa' | 'tr', Record<string, readonly [name: string, description: string]>> = {
  fa: {
    pricing: ['قیمت', 'بازدیدکننده دربارهٔ قیمت، پلن یا هزینه می‌پرسد.'],
    sales: ['فروش', 'بازدیدکننده می‌خواهد خرید کند یا با بخش فروش صحبت کند.'],
    support: ['پشتیبانی', 'کمک و راهنمایی عمومی دربارهٔ محصول.'],
    billing: ['صورتحساب و پرداخت', 'صورتحساب، روش‌های پرداخت و پرداخت‌های ناموفق.'],
    'technical-issue': ['مشکل فنی', 'خطا، خرابی یا بخشی که کار نمی‌کند.'],
    'human-request': ['درخواست اپراتور', 'بازدیدکننده می‌خواهد با یک اپراتور انسانی صحبت کند.'],
    greeting: ['سلام و احوال‌پرسی', 'سلام یا پیام آغازینی که هنوز درخواستی ندارد.'],
    complaint: ['شکایت', 'نارضایتی یا شکایت.'],
    'cancellation-refund': ['لغو و بازپرداخت', 'لغو اشتراک یا درخواست بازگشت پول.'],
    'demo-request': ['درخواست دمو', 'بازدیدکننده می‌خواهد نمایش محصول را ببیند.'],
    'off-topic': ['موضوع نامرتبط', 'سیاست، جنگ، دین و موضوع‌های دیگری که به کسب‌وکار ربطی ندارند. دستیار به‌جای پاسخ دادن، با یک متن ثابت از آن‌ها می‌گذرد.'],
  },
  tr: {
    pricing: ['Fiyatlar', 'Ziyaretçi fiyatları, planları veya maliyeti soruyor.'],
    sales: ['Satış', 'Ziyaretçi satın almak veya satış ekibiyle konuşmak istiyor.'],
    support: ['Destek', 'Ürünle ilgili genel destek ve yardım.'],
    billing: ['Fatura ve ödeme', 'Faturalar, ödeme yöntemleri ve başarısız ödemeler.'],
    'technical-issue': ['Teknik sorun', 'Hata, arıza veya çalışmayan bir bölüm.'],
    'human-request': ['Temsilci isteği', 'Ziyaretçi bir temsilciyle konuşmak istiyor.'],
    greeting: ['Selamlama', 'Merhaba veya henüz bir isteği olmayan ilk mesaj.'],
    complaint: ['Şikâyet', 'Memnuniyetsizlik veya şikâyet.'],
    'cancellation-refund': ['İptal ve iade', 'Abonelik iptali veya para iadesi isteği.'],
    'demo-request': ['Demo isteği', 'Ziyaretçi ürün tanıtımı istiyor.'],
    'off-topic': ['Konu dışı', 'Siyaset, savaş, din ve işletmeyle ilgisi olmayan diğer konular. Asistan yanıt vermek yerine sabit bir metinle geri çevirir.'],
  },
};

/** The catalog with its names and descriptions in the workspace's language; English for one without words here. */
export function defaultTopics(locale: string): DefaultTopic[] {
  const words = locale === 'fa' || locale === 'tr' ? TOPIC_WORDS[locale] : {};
  return DEFAULT_TOPICS.map((topic) => {
    const [name, description] = words[topic.slug] ?? [topic.name, topic.description];
    return { ...topic, name, description };
  });
}
