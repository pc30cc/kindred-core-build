/**
 * What the AI says without a model: the greeting, the hand-over, the texts
 * for what it cannot do. English, Persian and Turkish are written here, once
 * (moved from the pickers, unchanged); every other visitor language is the
 * `ai` section of its pack (shared/visitorPacks/<file>.json), held to these
 * keys by scripts/build/widgetLocales.mjs. The server alone reads them
 * (server/services/ai-agent/fixedLines.ts): no widget file carries one.
 *
 * None of them says how soon the team answers, or that something was done
 * which only the server's own step would do (guard:
 * src/test/widget/noUnmeasuredPromise.test.ts).
 *
 * Pure, without imports. The table is a plain literal: a build script reads it.
 */
export type AiFixedLineLocale = 'en' | 'fa' | 'tr';

export type AiFixedLineKey =
  /** The first words of a conversation nobody greeted. */
  | 'greeting'
  /** The same, for an automation without a text of its own. */
  | 'triggerGreeting'
  /** The greeting an owner wrote none for; {name} is the assistant's own. */
  | 'introNamed'
  /** The same for an assistant without a name. */
  | 'introUnnamed'
  /** The visitor asked for a person: they are being connected. */
  | 'handoff'
  /** No sure answer: they are being connected. */
  | 'handoffForAnswer'
  /** The AI may answer no more here (credit, limits, no model). */
  | 'handoffLimit'
  /** They asked for a person, nobody is online and contact details can be left. */
  | 'offlineContact'
  /** The same where no contact details are asked for. */
  | 'offlineNoContact'
  /** One try before the hand-over (handoff_policy assist_first). No transfer has happened. */
  | 'assistFirst'
  /** Nothing among the sources answers it for certain, and nobody is being connected (P2E.md §6.3). */
  | 'noConfirmed'
  | 'pricing'
  | 'offTopic'
  | 'pageNotIndexed'
  | 'pageNoUrl'
  | 'actionNotDone';

export const AI_FIXED_LINES: Readonly<Record<AiFixedLineLocale, Readonly<Record<AiFixedLineKey, string>>>> = {
  en: {
    greeting: 'Hi! How can I help?',
    triggerGreeting: 'Hi — how can I help?',
    introNamed: "Hi! I'm {name}, an AI assistant. I can answer questions from our help center. If I'm not sure about something, I'll connect you with a human agent.",
    introUnnamed: "Hi! I'm an AI assistant. I can answer questions from our help center. If I'm not sure about something, I'll connect you with a human agent.",
    handoff: "Sure — I'll connect you with a human agent.",
    handoffForAnswer: 'Let me connect you with a teammate for a more accurate answer.',
    handoffLimit: "I'll connect you with a human agent so our team can help you further.",
    offlineContact: "Our team isn't online right now. Please leave your message and contact details and we'll get back to you.",
    offlineNoContact: "Our team isn't online right now. Your message will be saved and you can get the reply right here in this chat.",
    assistFirst: "Of course. If you tell me what it's about, we might sort it out faster right here — otherwise I'll pass you on to a colleague.",
    noConfirmed: "I couldn't find a confirmed answer to this. If you'd like, ask to talk to a person and a teammate will help.",
    pricing: 'For pricing details please check our pricing page or talk to a teammate.',
    offTopic: "That's outside what I can help with here. I'm only able to help with questions about this business's products and services — happy to help if you have one of those.",
    pageNotIndexed: "I can't read this page yet, so I can't tell you about it. If you'd like, ask to talk to a person and a teammate will help.",
    pageNoUrl: 'I do not have the URL of the page you are on. Please share the page link or open the widget on that page.',
    actionNotDone: "I can't do that myself. If you'd like, ask to talk to a person and a teammate will help.",
  },
  fa: {
    greeting: 'سلام! چطور می‌توانم کمکتان کنم؟',
    triggerGreeting: 'سلام، چطور می‌توانم کمک کنم؟',
    introNamed: 'سلام! من {name} هستم، یک دستیار هوشمند. می‌توانم به سوالات شما با کمک پایگاه دانش پاسخ بدهم. اگر مطمئن نباشم، شما را به یک کارشناس انسانی وصل می‌کنم.',
    introUnnamed: 'سلام! من یک دستیار هوش مصنوعی هستم. می‌توانم به سوالات شما با کمک پایگاه دانش پاسخ بدهم. اگر مطمئن نباشم، شما را به یک کارشناس انسانی وصل می‌کنم.',
    handoff: 'باشه — شما را به یک کارشناس انسانی وصل می‌کنم.',
    handoffForAnswer: 'برای پاسخ دقیق‌تر، شما را به یک کارشناس وصل می‌کنم.',
    handoffLimit: 'برای ادامه، شما را به تیم پشتیبانی وصل می‌کنم.',
    offlineContact: 'در حال حاضر همکاران ما آنلاین نیستند. لطفاً پیام و اطلاعات تماس خود را بگذارید تا با شما در ارتباط باشیم.',
    offlineNoContact: 'در حال حاضر همکاران ما آنلاین نیستند. پیام شما ثبت می‌شود و می‌توانید پاسخ را در همین گفتگو دریافت کنید.',
    assistFirst: 'حتماً. اگر بگید موضوع دقیقاً چیه، شاید همین‌جا سریع‌تر حلش کنیم؛ در غیر این‌صورت به همکارانم ارجاعش می‌دم.',
    noConfirmed: 'پاسخ مطمئنی برای این سوال پیدا نکردم. اگر بخواهید، بنویسید که با یکی از همکاران صحبت کنید تا کمکتان کند.',
    pricing: 'برای اطلاع از قیمت‌ها لطفاً به صفحه قیمت‌گذاری مراجعه کنید یا با کارشناس ما در تماس باشید.',
    offTopic: 'این موضوع خارج از حوزه‌ایه که می‌تونم دربارش کمک کنم. من فقط برای پاسخ به سوالات مرتبط با محصولات و خدمات این کسب‌وکار اینجام — اگه سوالی در همین زمینه دارید خوشحال می‌شم کمک کنم.',
    pageNotIndexed: 'هنوز نمی‌توانم محتوای این صفحه را بخوانم، برای همین درباره‌اش چیزی نمی‌توانم بگویم. اگر بخواهید، بنویسید که با یکی از همکاران صحبت کنید تا کمکتان کند.',
    pageNoUrl: 'من به آدرس صفحه فعلی دسترسی ندارم. لطفاً لینک صفحه را بفرستید یا ویجت را روی همان صفحه باز کنید.',
    actionNotDone: 'این کار را خودم نمی‌توانم انجام بدهم. اگر بخواهید، بنویسید که با یکی از همکاران صحبت کنید تا کمکتان کند.',
  },
  tr: {
    greeting: 'Merhaba! Size nasıl yardımcı olabilirim?',
    triggerGreeting: 'Merhaba, nasıl yardımcı olabilirim?',
    introNamed: 'Merhaba! Ben {name}, bir yapay zeka asistanıyım. Yardım merkezimizden sorularınızı yanıtlayabilirim. Emin olmadığım konularda sizi bir temsilciye bağlarım.',
    introUnnamed: 'Merhaba! Ben bir yapay zekâ asistanıyım. Yardım merkezimizden sorularınızı yanıtlayabilirim. Emin olmadığım konularda sizi bir temsilciye bağlarım.',
    handoff: 'Tamam — sizi bir temsilciye bağlıyorum.',
    handoffForAnswer: 'Daha doğru bir yanıt için sizi bir temsilciye bağlıyorum.',
    handoffLimit: 'Devam edebilmemiz için sizi ekibimizden bir temsilciye aktarıyorum.',
    offlineContact: 'Şu anda ekibimiz çevrimdışı. Lütfen mesajınızı ve iletişim bilgilerinizi bırakın; sizinle iletişime geçeceğiz.',
    offlineNoContact: 'Şu anda ekibimiz çevrimdışı. Mesajınız kaydedilecek ve yanıtı bu sohbetten alabilirsiniz.',
    assistFirst: 'Tabii. Konuyu kısaca yazarsanız belki burada daha hızlı çözebiliriz; olmazsa ekip arkadaşlarıma aktarırım.',
    noConfirmed: 'Bu soru için kesin bir yanıt bulamadım. İsterseniz bir temsilciyle görüşmek istediğinizi yazın, ekibimizden biri yardımcı olsun.',
    pricing: 'Fiyatlar için lütfen fiyatlandırma sayfamıza bakın veya bir temsilciyle iletişime geçin.',
    offTopic: 'Bu konu yardımcı olabileceğim alanın dışında. Yalnızca bu işletmenin ürün ve hizmetleriyle ilgili sorularınıza yardımcı olabilirim — bu konuda bir sorunuz varsa memnuniyetle yardımcı olurum.',
    pageNotIndexed: 'Bu sayfayı henüz okuyamıyorum, bu yüzden hakkında bilgi veremiyorum. İsterseniz bir temsilciyle görüşmek istediğinizi yazın, ekibimizden biri yardımcı olsun.',
    pageNoUrl: 'Mevcut sayfanın adresine erişimim yok. Lütfen sayfanın bağlantısını gönderin veya widget\u2019ı o sayfada açın.',
    actionNotDone: 'Bunu kendim yapamıyorum. İsterseniz bir temsilciyle görüşmek istediğinizi yazın, ekibimizden biri yardımcı olsun.',
  },
};
