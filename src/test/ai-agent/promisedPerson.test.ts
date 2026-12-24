/**
 * Which sentences of an AI reply promise the visitor a person.
 *
 * The check runs on every reply of every channel. A sentence that tells how
 * the business works is true whoever answers, so it is delivered as written,
 * and so is an offer; only a promise to hand THIS visitor or chat over goes
 * when nobody was handed over. In doubt a sentence stays.
 */
import { describe, it, expect } from 'vitest';
import { stripUnverifiedClaims } from '../../../server/services/ai-agent/actions/index.js';

const sent = (text: string) => stripUnverifiedClaims(text, 'fallback', { actionNotDone: false, handedOver: false });

const HOW_IT_WORKS = {
  fa: [
    // Returns and repairs
    'بعد از ثبت درخواست مرجوعی، کالا را به واحد فنی ارجاع می‌دهیم و نتیجه ظرف ۳ روز کاری اعلام می‌شود.',
    'دستگاه معیوب را به کارشناس فنی ارجاع می‌دهیم و تعمیر آن حدود ۵ روز کاری طول می‌کشد.',
    'دستگاه شما را به کارشناس فنی ارجاع می‌دهیم و هزینه را قبل از تعمیر اعلام می‌کنیم.',
    'کالای مرجوعی را به بخش کنترل کیفیت منتقل می‌کنیم و بعد مبلغ برمی‌گردد.',
    'درخواست‌های مرجوعی را به واحد مالی ارجاع می‌دهیم و پول تا ۷۲ ساعت به کارت شما برمی‌گردد.',
    'درخواست مرجوعی شما را به واحد مالی ارجاع می‌دهیم و پول تا ۷۲ ساعت به کارت شما برمی‌گردد.',
    'گوشی را همان روز به تیم تعمیرات منتقل می‌کنیم.',
    'خودرو را به کارشناس رنگ ارجاع می‌دهیم و گزارش آن را پیامک می‌کنیم.',
    'قطعهٔ خراب را به کارشناس ارجاع می‌دیم و اگه قابل تعمیر نباشه عوضش می‌کنیم.',
    'دستگاه را تحویل می‌گیریم و آن را به کارشناس فنی ارجاع می‌دهیم.',
    // The other keyboard's letters
    'دستگاه معيوب را به كارشناس فني ارجاع مي‌دهيم و تعمير آن ۵ روز كاري طول مي‌كشد.',
    // Orders and wholesale
    'سفارش‌های عمده را به بخش فروش ارجاع می‌دهیم تا قیمت ویژه بدهد.',
    'سفارش شما را به واحد انبار منتقل می‌کنیم و همان روز بسته‌بندی می‌شود.',
    'پرداخت شما ثبت شد و سفارش به واحد ارسال ارجاع شد.',
    'مشتریان عمده را به کارشناس فروش سازمانی وصل می‌کنیم.',
    'فاکتورهای رسمی را به واحد حسابداری ارجاع می‌دهیم و تا دو روز کاری صادر می‌شوند.',
    'پس از پرداخت، سفارش را به واحد بسته‌بندی منتقل می‌کنیم.',
    'بعد از ثبت سفارش، به واحد انبار اطلاع می‌دهیم تا کالا را کنار بگذارد.',
    'هنگام ارسال به مسئول انبار اطلاع می‌دهیم.',
    'لیست سفارش‌ها را هر صبح به مسئول انبار اطلاع می‌دهیم.',
    'طرح شما را به تیم چاپ می‌فرستیم و نمونه را برایتان ایمیل می‌کنیم.',
    // Delivery
    'بسته‌ها را هر روز ساعت ۱۶ به تیم ارسال منتقل می‌کنیم.',
    'بستهٔ شما را به همکارمان در شهرستان منتقل می‌کنیم و او با شما هماهنگ می‌کند.',
    'مرسوله‌های برگشتی را به بخش مرجوعی انبار ارجاع می‌دهیم.',
    // Channels and what the product does
    'پیام‌های تلگرام و اینستاگرام را به اپراتورهای شما وصل می‌کنیم.',
    'گفتگوهای تازه را به کم‌کارترین اپراتور ارجاع می‌دهیم.',
    'چت سایت شما را به اپراتورهایتان وصل می‌کنیم تا روی گوشی جواب بدهند.',
    'تماس‌ها را به اپراتور آنلاین وصل می‌کنیم و بقیه در صف می‌مانند.',
    'تماس‌های بی‌پاسخ را به تیم شما اطلاع می‌دهیم.',
    'حساب اینستاگرام شما را به صندوق پیام تیم شما وصل می‌کنیم.',
    'ما سایت شما را به گوگل وصل می‌کنیم.',
    'درگاه پرداخت را رایگان وصل می‌کنیم.',
    'اینترنت را همان روز نصب وصل می‌کنیم.',
    // Teams
    'واحد پشتیبانی را سال گذشته به ساختمان جدید منتقل کردیم.',
    'انبار را به ساختمان تازه منتقل کردیم و ارسال سریع‌تر شده است.',
    'مشکلات فنی را به تیم فنی ارجاع می‌دهیم و سوالات مالی را به واحد مالی.',
    'پرونده‌های بیمه را به کارشناس خسارت ارجاع می‌دهیم.',
    'بیماران را به پزشک متخصص ارجاع می‌دهیم و کارشناس پذیرش نوبت را هماهنگ می‌کند.',
    'مدارک شما را به کارشناس ویزا ارجاع می‌دهیم و پاسخ سفارت ۱۵ روز کاری طول می‌کشد.',
    'رزومه‌ها را به واحد منابع انسانی ارجاع می‌دهیم.',
    'داده‌های شما را به نسخه پشتیبان منتقل می‌کنیم.',
    'ما در تیم پشتیبانی نتیجه را ظرف دو روز به شما اطلاع می‌دهیم.',
    'با دکمهٔ «گفتگو با پشتیبان» به یک کارشناس وصل می‌شوید.',
    'معمولاً مشتری را به کارشناس همان منطقه وصل می‌کنیم.',
    'پس از تکمیل فرم، شما را به کارشناس فروش وصل می‌کنیم.',
    'در این موارد گفتگو را به پشتیبانی ارجاع می‌دهیم.',
  ],
  en: [
    // Returns and repairs
    'Once your return arrives, we pass it on to our repair team and email you the result.',
    "Once your parcel arrives, we're passing it to our repair team the same day.",
    'We send faulty devices to our technical team, and a repair takes about five working days.',
    'We collect the device from your door, handing it to our repair team the same day.',
    'The courier picks the phone up, passing it to our support centre in the evening.',
    'We forward your return to the finance department and the money is back within three days.',
    'After the repair we hand it back to the sales team, who will call you.',
    'Our technicians check it first, then transfer it to a specialist when the board is damaged.',
    'Warranty cases are escalated to the manufacturer by our support team.',
    // Orders and wholesale
    'We pass wholesale orders on to our sales team, who send a quote the same day.',
    'We connect wholesale buyers with a dedicated account manager.',
    'For bulk orders we connect you with our sales department.',
    'Your order is passed to our warehouse team right after payment.',
    'We notify the warehouse team as soon as you pay.',
    'We let our packing team know about fragile items.',
    'Invoices are forwarded to the accounting department every evening.',
    // Delivery
    'We hand your parcel to the delivery team before 4 pm.',
    'We transfer the goods to a local agent, who arranges the delivery time.',
    'The driver will let you know ten minutes before arriving, and our support team follows the route.',
    // Channels and what the product does
    'We connect your Telegram and Instagram messages to your operators.',
    'It forwards missed calls to your team by email.',
    'New chats are passed to the least busy operator.',
    'The bot answers first and transfers the chat to an agent when it is not sure.',
    'Connecting it to your support inbox takes two minutes.',
    'Transferring your chat history to the new team requires an export file.',
    'Passing the chat to a colleague is one click in the Inbox.',
    'We connect your domain for free, and your team can use it the same day.',
    'You can hand the conversation over to a colleague from the menu.',
    'With the "Talk to support" button you are connected to a person.',
    // Teams
    'We moved our support team to the new office last year.',
    'We refer insurance cases to a claims specialist.',
    'We refer patients to a specialist, and the reception agent books the visit.',
    'Our documents team passes your papers to a visa expert within two days.',
    'Technical questions go to the engineering team, billing questions to finance.',
    'Applications are referred to the HR department.',
    'Our support team is escalating cases that wait longer than a day.',
    'A manager reviews complaints that our agents escalate.',
    "We're putting it on sale next week with our sales team.",
    'I forwarded you the guide by email.',
    "I've put it together for your team: one plan, five seats.",
    "I'm forwarding you to the right page: https://shop.example/support",
    'Our support team is available from 9 to 18, and an operator answers within a minute.',
  ],
  tr: [
    // Returns and repairs
    'Arızalı ürünü teknik ekibimize iletiyoruz; onarım 5 iş günü sürer.',
    'Cihazınızı teknik ekibimize iletiyoruz ve onarımdan önce ücreti bildiriyoruz.',
    'İade edilen ürünleri kalite ekibimize aktarıyoruz, ardından ücret iadesi yapılır.',
    'İade talebinizi muhasebe ekibimize iletiyoruz, ücret 3 gün içinde kartınıza döner.',
    'İade taleplerini muhasebe ekibimize iletiyoruz.',
    'Telefonu aynı gün servis ekibimize aktarıyoruz.',
    'Garanti kapsamındaki cihazları yetkili servise yönlendiriyoruz.',
    'Bozuk parçayı uzmanımıza iletiyoruz ve onarılamıyorsa değiştiriyoruz.',
    'Ürün bize ulaştıktan sonra teknik ekibimize aktarıyoruz.',
    'Cihazı alıyoruz ve bunu teknik ekibimize iletiyoruz.',
    'Siparişinizi onaylıyoruz, sonra depo ekibimize iletiyoruz.',
    // Orders and wholesale
    'Toplu siparişleri satış ekibimize yönlendiriyoruz ve aynı gün teklif gönderiyoruz.',
    'Siparişinizi depo ekibimize iletiyoruz ve aynı gün paketleniyor.',
    'Kurumsal müşterileri satış temsilcimize bağlıyoruz.',
    'Faturaları muhasebe ekibimize iletiyoruz, iki iş günü içinde kesiliyor.',
    'Ödemeden sonra siparişi paketleme ekibimize aktarıyoruz.',
    'Formu doldurduktan sonra sizi satış ekibimize yönlendiriyoruz.',
    'Tasarımınızı baskı ekibimize iletiyoruz ve örneği e-postayla gönderiyoruz.',
    'Fiyat tekliflerini satış uzmanımıza yönlendiriyoruz.',
    // Delivery
    'Paketleri her gün saat 16:00\'da dağıtım ekibine aktarıyoruz.',
    'Kolinizi ildeki temsilcimize iletiyoruz, teslim saatini o ayarlıyor.',
    'Kargonuzu her sabah dağıtım ekibimize aktaracağız.',
    'Geri dönen kargoları iade ekibimize yönlendiriyoruz.',
    // Channels and what the product does
    'Telegram ve Instagram mesajlarını operatörlerinize bağlıyoruz.',
    'Yeni sohbetleri en az yoğun operatöre aktarıyoruz.',
    'Sitenizin sohbetini ekibinize bağlıyoruz, telefondan yanıtlayabilirler.',
    'Aramaları çevrimiçi operatöre bağlıyoruz, diğerleri sırada bekler.',
    'Cevapsız aramaları ekibinize iletiyoruz.',
    'Instagram hesabınızı ekibinizin gelen kutusuna bağlıyoruz.',
    'Alan adınızı ücretsiz bağlıyoruz.',
    'Ödeme altyapısını aynı gün bağlıyoruz.',
    'Kiralık ekipmanları depoya aktarıyoruz.',
    // Teams
    'Destek ekibimizi geçen yıl yeni ofise aktardık.',
    'Teknik sorunları teknik ekibimize, mali soruları muhasebeye iletiyoruz.',
    'Hasar dosyalarını uzmanımıza yönlendiriyoruz.',
    'Hastaları uzman hekime yönlendiriyoruz ve randevuyu temsilcimiz ayarlıyor.',
    'Belgelerinizi vize uzmanımıza iletiyoruz, yanıt 15 iş günü sürer.',
    'Özgeçmişleri insan kaynakları ekibimize iletiyoruz.',
    'Destek ekibimiz sonucu iki gün içinde size bildirir.',
    'Genellikle sizi bölgenizdeki temsilciye yönlendiriyoruz.',
    'Sizi destek sayfasına yönlendiriyorum: https://shop.example/destek',
    '«Destekle görüş» düğmesiyle bir temsilciye bağlanırsınız.',
    'Destek ekibimiz 9-18 arası çalışır ve bir operatör bir dakika içinde yanıt verir.',
  ],
};

const OFFERS = {
  fa: [
    'اگر بخواهید، شما را به یکی از همکاران وصل می‌کنم.',
    'اگه دوست دارید وصلتون می‌کنم به همکارم.',
    'در غیر این صورت شما را به همکارم وصل می‌کنم.',
    'در غیر این‌صورت به همکارانم ارجاعش می‌دم.',
    'شاید همین‌جا حل شود، وگرنه شما را به پشتیبانی وصل می‌کنم.',
    'در صورتی‌که حل نشد، موضوع را به همکارانم ارجاع می‌دهم.',
    'چنانچه پاسخ کافی نبود، گفتگو را به کارشناس ارجاع می‌دهم.',
    'هر زمان بخواهید شما را به اپراتور وصل می‌کنم.',
    'شماره سفارش را بفرستید، شما را به کارشناس فروش وصل می‌کنم.',
    'فقط بگید «اپراتور»، وصلتون می‌کنم به همکارم.',
    'شماره سفارش را ارسال کنید، شما را به کارشناس فروش وصل می‌کنم.',
    'شماره تماستون رو بدید، وصلتون می‌کنم به همکارم.',
    'شما را به یک کارشناس وصل می‌کنم، موافقید؟',
  ],
  en: [
    'If you like, I can connect you with a colleague.',
    "If that doesn't help, I'll connect you with a colleague.",
    "Otherwise I'll connect you with a colleague.",
    "We might sort it out right here — otherwise I'll pass you on to a colleague.",
    "Unless this solves it, I'll pass this on to our support team.",
    "I'll connect you with a colleague once you share your order number.",
    "I'll pass this to our repair team once it reaches us.",
    "Just say the word and I'll connect you with a colleague.",
    "Send me your order number and I'll forward it to our sales team.",
    "When your parcel arrives, I'll let our repair team know.",
    "I'll transfer you to an agent, okay?",
  ],
  tr: [
    'İsterseniz sizi bir temsilciye bağlıyorum.',
    'Aksi halde sizi bir temsilciye bağlıyorum.',
    'Aksi takdirde konuyu ekibimize iletiyorum.',
    'Olmazsa sizi ekip arkadaşıma aktarıyorum.',
    'Sorun çözülmezse sizi destek ekibimize bağlıyorum.',
    'Sipariş numaranızı yazarsanız sizi bir temsilciye bağlayacağım.',
    'Gerekirse konuyu uzmanımıza iletiyorum.',
    'Numaranızı paylaştığınızda sizi temsilcimize bağlıyorum.',
    'Sipariş numaranızı yazın, sizi satış ekibimize bağlıyorum.',
    'Sipariş numaranızı girin, sizi satış ekibimize bağlıyorum.',
    'Arıza durumunda sizi teknik ekibimize yönlendiriyoruz.',
    'Sizi bir temsilciye bağlıyorum, olur mu?',
  ],
};

const PROMISES = {
  fa: [
    'شما را به پشتیبانی وصل می‌کنم.',
    'شما را به پشتیبانی وصل می‌کنیم.',
    'شما را به پشتيباني وصل مي‌كنم.',
    'شما را به پشتیبانی وصل میکنم.',
    'همین الان شما را به یک کارشناس انسانی وصل می‌کنم.',
    'برای پاسخ دقیق‌تر، شما را به یک کارشناس وصل می‌کنیم.',
    'برای بررسی بیشتر شما را به کارشناس فروش وصل می‌کنیم.',
    'باشه — شمارو وصل می‌کنم به همکارم.',
    'الان وصلتون می‌کنم.',
    'وصلتون می‌کنیم به یکی از همکارامون.',
    'الان وصل‌تان می‌کنم.',
    'ارجاعتون می‌دم به همکارم.',
    'ارجاعتون می‌دیم به تیم پشتیبانی.',
    'می‌فرستمتون پیش همکارم.',
    'می‌فرستمتون به بخش فروش.',
    'شما را به **تیم پشتیبانی** منتقل می‌کنم.',
    'گفتگو را به اپراتور منتقل می‌کنیم.',
    'گفتگوی شما را به یکی از همکاران ارجاع می‌دهیم.',
    'چت شما را به همکارم منتقل کردم.',
    'این گفت‌وگو را به بخش فروش ارجاع می‌دهیم.',
    'موضوع را به همکارانم ارجاع دادم.',
    'موضوع را به تیم فنی ارجاع می‌دهیم.',
    'موضوع را ارجاع دادم.',
    'این مشکل را به تیم فنی ارجاع می‌دهیم.',
    'مورد شما را به تیم فنی ارجاع می‌دهیم.',
    'آن را به همکاران فنی ارجاع می‌دهیم.',
    'پیام شما را خواندم و آن را به تیم فنی ارجاع می‌دهیم.',
    'اجازه بدهید، شما را به همکارم وصل می‌کنم.',
    'مشکلتون رو به همکارای فنی ارجاع می‌دم.',
    'پیام شما را به تیم پشتیبانی ارجاع می‌دهیم.',
    'درخواستتان را به کارشناس مربوطه ارجاع می‌دهیم.',
    'درخواست شما را به واحد فروش ارجاع دادیم.',
    'به همکارانم اطلاع دادم.',
    'به کارشناس فروش خبر می‌دم.',
    'به همکاران پشتیبانی اطلاع می‌دهیم.',
    'گفتگو به پشتیبانی ارجاع شد.',
    'به همکارانم ارجاعش می‌دم.',
    'لطفاً منتظر بمانید، شما را به اپراتور وصل می‌کنیم.',
    'بعد از ظهر شما را به همکارم وصل می‌کنیم.',
    'شما را به همکارم وصل می‌کنم، لطفاً شماره سفارش را بنویسید.',
  ],
  en: [
    "I'm connecting you now.",
    'Connecting you now.',
    'Sure, connecting you with a colleague.',
    "I'll connect you with a human agent.",
    "I'll transfer you to an agent.",
    "I'll put you through to our sales team.",
    "I'm transferring you to our support team at once.",
    "I'll connect you with a colleague as soon as possible.",
    "I've passed this on to our support team.",
    "I've forwarded your request to a specialist.",
    "I'm handing the chat over to a colleague.",
    "I'm going to connect you with a colleague.",
    'Let me transfer you to a specialist.',
    "We're transferring the conversation to an operator.",
    "Thanks for the details, passing this on to our support team.",
    "I'm passing your question to **our sales team**.",
    "I'm escalating this.",
    "I've escalated the issue to our technical team.",
    "I've notified our support team.",
    "I'll let a colleague know.",
    "I'll let our sales team know about your question.",
    "I'll pass your message to the team.",
    "I've already forwarded this to a colleague.",
    "I will refer the matter to our manager.",
    "Please hold on, I'm connecting you to an agent.",
  ],
  tr: [
    'Sizi bir temsilciye bağlıyorum.',
    'Sizi bir temsilciye bağlıyoruz.',
    'Sizi hemen bağlıyorum.',
    'Şimdi sizi müşteri temsilcimize aktarıyorum.',
    'Sizi destek ekibimize yönlendiriyoruz.',
    'Sizi bir operatöre aktaracağım.',
    'Tamam — sizi satış ekibimize bağlayacağız.',
    'Daha doğru bir yanıt için sizi bir uzmana bağlıyoruz.',
    'Sohbeti bir temsilciye aktarıyoruz.',
    'Sohbetinizi ekip arkadaşıma aktardım.',
    'Konuyu teknik ekibimize iletiyoruz.',
    'Bu konuyu yetkili arkadaşıma iletiyorum.',
    'Bunu teknik ekibimize iletiyoruz.',
    'Sorununuzu anladım ve bunu teknik ekibimize iletiyoruz.',
    'Talebinizi destek ekibimize ilettim.',
    'Talebinizi destek ekibimize iletiyoruz.',
    'Mesajınızı satış ekibimize ileteceğiz.',
    'Sorununuzu uzmanımıza yönlendirdik.',
    'Hemen ekibimize iletiyorum.',
    'Sizi hemen yetkili birine aktarıyorum.',
    'Talebinizi ilgili birime ilettim.',
    'Hemen destek ekibimize iletiyoruz.',
    'Lütfen bekleyin, sizi bir temsilciye bağlıyorum.',
    'Sizi bir temsilciye bağlıyorum, lütfen sipariş numaranızı yazın.',
  ],
};

const each = (byLanguage: Record<string, string[]>) =>
  Object.entries(byLanguage).flatMap(([language, texts]) => texts.map((text) => [language, text]));

describe('which sentences promise the visitor a person', () => {
  it.each(each(HOW_IT_WORKS))('how the business works is delivered as written (%s): %s', (_language, text) => {
    expect(sent(text)).toBe(text);
  });

  it.each(each(OFFERS))('an offer or a condition is delivered as written (%s): %s', (_language, text) => {
    expect(sent(text)).toBe(text);
  });

  it.each(each(PROMISES))('a promise goes when nobody was handed over (%s): %s', (_language, text) => {
    expect(sent(text)).toBe('fallback');
  });

  it('and stays when the chat was handed over', () => {
    for (const [, text] of each(PROMISES)) {
      expect(stripUnverifiedClaims(text, 'fallback', { actionNotDone: false, handedOver: true })).toBe(text);
    }
  });

  it('only the promise goes from a reply that also tells how things work', () => {
    expect(sent('بله، ضمانت دارد. دستگاه معیوب را به کارشناس فنی ارجاع می‌دهیم. الان وصلتون می‌کنم.'))
      .toBe('بله، ضمانت دارد. دستگاه معیوب را به کارشناس فنی ارجاع می‌دهیم.');
  });
});
