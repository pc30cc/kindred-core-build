/**
 * The platform's own words of a guided flow (docs/visitor-widget/P3B.md §6).
 * The server sends them with /config (`flows.words`) in the language the
 * widget speaks, and only where a flow is live, so no widget file carries one.
 *
 * English, Persian and Turkish are written here; every other visitor language
 * is the `flow` section of its pack (shared/visitorPacks/<file>.json), held to
 * these keys by scripts/build/widgetLocales.mjs.
 *
 * `human` is also what the visitor's message says when they pressed it with
 * nothing else picked, so it is in the visitor's voice. Pure, without imports.
 * The table is a plain literal: a build script reads it.
 */
export type FlowWordLocale = 'en' | 'fa' | 'tr';

export type FlowWordKey =
  | 'region' | 'back' | 'restart' | 'human' | 'more' | 'next' | 'previous' | 'card' | 'chosen' | 'sent' | 'handed' | 'failed' | 'moved' | 'gone' | 'write' | 'summary';

export const FLOW_WORDS: Readonly<Record<FlowWordLocale, Readonly<Record<FlowWordKey, string>>>> = {
  en: {
    region: 'Guided steps',
    back: 'Back',
    restart: 'Start again',
    human: 'Talk to a person',
    more: 'Show all ({n})',
    next: 'Next card',
    previous: 'Previous card',
    card: 'Card {n} of {total}',
    chosen: 'You chose: {choice}',
    sent: 'Your answers were sent.',
    handed: 'Your choices were passed on to our team.',
    failed: 'That did not work. Please try again.',
    moved: 'You had already moved on. This is the current step.',
    gone: 'These steps are no longer available. You can write your message below.',
    write: 'You can also write your message at any time.',
    summary: 'Chosen in the guided steps',
  },
  fa: {
    region: 'مرحله‌های راهنما',
    back: 'بازگشت',
    restart: 'شروع دوباره',
    human: 'گفتگو با پشتیبان',
    more: 'نمایش همه ({n})',
    next: 'کارت بعدی',
    previous: 'کارت قبلی',
    card: 'کارت {n} از {total}',
    chosen: 'انتخاب شما: {choice}',
    sent: 'پاسخ‌های شما ارسال شد.',
    handed: 'انتخاب‌های شما به تیم ما رسید.',
    failed: 'انجام نشد. لطفاً دوباره امتحان کنید.',
    moved: 'از این مرحله گذشته بودید. مرحله‌ی فعلی همین است.',
    gone: 'این مرحله‌ها دیگر در دسترس نیست. می‌توانید پیام خود را همین پایین بنویسید.',
    write: 'هر وقت خواستید می‌توانید پیام خود را هم بنویسید.',
    summary: 'انتخاب‌ها در مرحله‌های راهنما',
  },
  tr: {
    region: 'Yönlendirmeli adımlar',
    back: 'Geri',
    restart: 'Baştan başla',
    human: 'Bir temsilciyle görüş',
    more: 'Tümünü göster ({n})',
    next: 'Sonraki kart',
    previous: 'Önceki kart',
    card: 'Kart {n} / {total}',
    chosen: 'Seçiminiz: {choice}',
    sent: 'Yanıtlarınız gönderildi.',
    handed: 'Seçimleriniz ekibimize iletildi.',
    failed: 'Olmadı. Lütfen tekrar deneyin.',
    moved: 'Bu adımı zaten geçmiştiniz. Şu anki adım budur.',
    gone: 'Bu adımlar artık kullanılamıyor. Mesajınızı aşağıya yazabilirsiniz.',
    write: 'Dilediğiniz zaman mesajınızı da yazabilirsiniz.',
    summary: 'Yönlendirmeli adımlarda seçilenler',
  },
};
