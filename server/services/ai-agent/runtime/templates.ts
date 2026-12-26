/**
 * AI Agent — C2 localized templates for runtime actions.
 * Languages: fa, tr, en (fallback en). None of them says how soon the team
 * answers (guard: src/test/widget/noUnmeasuredPromise.test.ts).
 */
export type TemplateKey =
  | 'greeting'
  | 'handoff'
  | 'no_answer_handoff'
  | 'pricing_safe_guidance'
  | 'trigger_fallback'
  | 'off_topic_decline';

const T: Record<TemplateKey, Record<string, string>> = {
  greeting: {
    fa: 'سلام! چطور می‌توانم کمکتان کنم؟',
    tr: 'Merhaba! Size nasıl yardımcı olabilirim?',
    en: 'Hi! How can I help?',
  },
  handoff: {
    fa: 'باشه — شما را به یک کارشناس انسانی وصل می‌کنم.',
    tr: 'Tamam — sizi bir temsilciye bağlıyorum.',
    en: "Sure — I'll connect you with a human agent.",
  },
  no_answer_handoff: {
    fa: 'برای پاسخ دقیق‌تر، شما را به یک کارشناس وصل می‌کنم.',
    tr: 'Daha doğru bir yanıt için sizi bir temsilciye bağlıyorum.',
    en: "Let me connect you with a teammate for a more accurate answer.",
  },
  pricing_safe_guidance: {
    fa: 'برای اطلاع از قیمت‌ها لطفاً به صفحه قیمت‌گذاری مراجعه کنید یا با کارشناس ما در تماس باشید.',
    tr: 'Fiyatlar için lütfen fiyatlandırma sayfamıza bakın veya bir temsilciyle iletişime geçin.',
    en: 'For pricing details please check our pricing page or talk to a teammate.',
  },
  trigger_fallback: {
    fa: 'سلام، چطور می‌توانم کمک کنم؟',
    tr: 'Merhaba, nasıl yardımcı olabilirim?',
    en: 'Hi — how can I help?',
  },
  off_topic_decline: {
    fa: 'این موضوع خارج از حوزه‌ایه که می‌تونم دربارش کمک کنم. من فقط برای پاسخ به سوالات مرتبط با محصولات و خدمات این کسب‌وکار اینجام — اگه سوالی در همین زمینه دارید خوشحال می‌شم کمک کنم.',
    tr: 'Bu konu yardımcı olabileceğim alanın dışında. Yalnızca bu işletmenin ürün ve hizmetleriyle ilgili sorularınıza yardımcı olabilirim — bu konuda bir sorunuz varsa memnuniyetle yardımcı olurum.',
    en: "That's outside what I can help with here. I'm only able to help with questions about this business's products and services — happy to help if you have one of those.",
  },
};

export function pickTemplate(key: TemplateKey, locale: string | undefined): string {
  const l = (locale || 'en').toLowerCase();
  const map = T[key];
  if (l.startsWith('fa')) return map.fa;
  if (l.startsWith('tr')) return map.tr;
  return map.en;
}

/**
 * Handoff acknowledgement — the "connecting you to a human now" message.
 * Prefers the workspace owner's own per-locale text (AI Agent settings,
 * mirrors intro_message_localized) and only falls back to the built-in
 * template when nothing has been configured for this locale. Never another
 * language's text (the owner's English for a Persian visitor): the
 * built-in line is in theirs. Only a language the built-in lines lack
 * takes the owner's English first.
 */
export function pickHandoffAckMessage(
  settings: { handoff_message_localized?: Record<string, string> | null } | null | undefined,
  locale: string | undefined,
): string {
  const own = settings?.handoff_message_localized || {};
  const l = (locale || 'en').toLowerCase();
  const base = l.split('-')[0];
  const candidates = base === 'fa' || base === 'tr' || base === 'en' ? [l, base] : [l, base, 'en'];
  for (const c of candidates) {
    const configured = own[c];
    if (typeof configured === 'string' && configured.trim()) return configured.trim();
  }
  return pickTemplate('handoff', locale);
}

/**
 * Handoff acknowledgement when the human team is offline. Never promises a
 * callback/follow-up contact the workspace has no way to make — the copy
 * only says "we'll reach out" when the workspace actually collects email
 * or phone in pre-chat; otherwise it points the visitor back to this chat.
 */
const HANDOFF_OFFLINE_WITH_CONTACT: Record<string, string> = {
  fa: 'در حال حاضر همکاران ما آنلاین نیستند. لطفاً پیام و اطلاعات تماس خود را بگذارید تا با شما در ارتباط باشیم.',
  tr: 'Şu anda ekibimiz çevrimdışı. Lütfen mesajınızı ve iletişim bilgilerinizi bırakın; sizinle iletişime geçeceğiz.',
  en: "Our team isn't online right now. Please leave your message and contact details and we'll get back to you.",
};
const HANDOFF_OFFLINE_NO_CONTACT: Record<string, string> = {
  fa: 'در حال حاضر همکاران ما آنلاین نیستند. پیام شما ثبت می‌شود و می‌توانید پاسخ را در همین گفتگو دریافت کنید.',
  tr: 'Şu anda ekibimiz çevrimdışı. Mesajınız kaydedilecek ve yanıtı bu sohbetten alabilirsiniz.',
  en: "Our team isn't online right now. Your message will be saved and you can get the reply right here in this chat.",
};

export function pickHandoffOfflineMessage(
  locale: string | undefined,
  hasContactCapability: boolean,
): string {
  const l = (locale || 'en').toLowerCase();
  const map = hasContactCapability ? HANDOFF_OFFLINE_WITH_CONTACT : HANDOFF_OFFLINE_NO_CONTACT;
  if (l.startsWith('fa')) return map.fa;
  if (l.startsWith('tr')) return map.tr;
  return map.en;
}

const HANDOFF_OFFLINE_TEXTS: ReadonlySet<string> = new Set(
  [HANDOFF_OFFLINE_WITH_CONTACT, HANDOFF_OFFLINE_NO_CONTACT].flatMap((texts) => Object.values(texts)),
);

/** Whether a message is one of those: it tells the visitor that nobody of the team is online. */
export function isHandoffOfflineMessage(body: string): boolean {
  return HANDOFF_OFFLINE_TEXTS.has(body.trim());
}

/**
 * Never promise a callback the workspace has no way to make (spec: don't
 * say "we'll call you" if pre-chat collects no email/phone). Contact
 * capability exists only when the workspace's pre-chat policy actually
 * asks for email, or requires phone. `ask_email` defaults to true when
 * unset (matches getPrechatSettings' own default in widgetIdentity.ts),
 * so `null`/`undefined` reads as "still asking".
 */
export function hasOfflineContactCapability(
  prechat: { ask_email?: boolean | null; ask_phone?: boolean | null } | null | undefined,
): boolean {
  if (!prechat) return true;
  return prechat.ask_email !== false || prechat.ask_phone === true;
}

/**
 * Pick a localized message from a translations map, with visitor language
 * preference and fallback to en, then any first available value.
 */
export function pickLocalizedMessage(
  source: { message?: string; template?: string; translations?: Record<string, string> } | null | undefined,
  locale: string | undefined,
): string | null {
  if (!source) return null;
  const t = source.translations || {};
  const l = (locale || 'en').toLowerCase();
  const candidates = [l, l.split('-')[0], 'en'];
  for (const c of candidates) {
    if (t[c]) return t[c];
  }
  if (typeof source.message === 'string' && source.message.trim()) return source.message;
  if (typeof source.template === 'string' && source.template.trim()) return source.template;
  const first = Object.values(t).find((v) => typeof v === 'string' && v.trim());
  return first || null;
}