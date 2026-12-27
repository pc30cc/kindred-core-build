/**
 * The platform's own words of the calls offered inside the chat, and of a
 * screen shown in a call, in both widgets (docs/visitor-widget/P7.md §8). The
 * server sends them: to the chat with /config (`calls.words`), to the call
 * widget with a call's share (`SHARE_WORD_KEYS` alone), and only where one of
 * them is on, so no widget file carries them.
 *
 * English, Persian and Turkish are written here; every other visitor language
 * is the `callx` section of its pack (shared/visitorPacks/<file>.json), held
 * to these keys by scripts/build/widgetLocales.mjs.
 *
 * The last four are named as the reason the server gives
 * (shared/callScreenShare.ts SCREEN_SHARE_BLOCKS); one without words of its
 * own is `failed`. Pure, without imports. The table is a plain literal: a
 * build script reads it.
 */
export type CallWordLocale = 'en' | 'fa' | 'tr';

export type CallWordKey =
  | 'region' | 'voice' | 'video' | 'callback' | 'resume' | 'away' | 'missed' | 'oneCall'
  | 'share' | 'stop' | 'warn' | 'live' | 'viewing' | 'asked' | 'decline' | 'starting' | 'notStarted' | 'ended' | 'interrupted' | 'failed' | 'full' | 'preview'
  | 'call_recording' | 'screen_share_busy' | 'nobody_there' | 'viewer_cannot_show';

/** What a shown screen needs: all the call widget is sent. */
export const SHARE_WORD_KEYS = [
  'share', 'stop', 'warn', 'live', 'viewing', 'asked', 'decline', 'starting', 'notStarted', 'ended', 'interrupted', 'failed', 'full', 'preview',
  'call_recording', 'screen_share_busy', 'nobody_there', 'viewer_cannot_show',
] as const satisfies readonly CallWordKey[];
export type ShareWordKey = (typeof SHARE_WORD_KEYS)[number];

export const CALL_WORDS: Readonly<Record<CallWordLocale, Readonly<Record<CallWordKey, string>>>> = {
  en: {
    region: 'Calls',
    voice: 'Voice call',
    video: 'Video call',
    callback: 'Request a callback',
    resume: 'Back to the call',
    away: 'Nobody can take a call right now.',
    missed: 'Your call was not answered.',
    oneCall: 'You are already in a call. Please end it first.',
    share: 'Share my screen',
    stop: 'Stop sharing',
    warn: 'Everyone in the call sees what you choose, including its notifications.',
    live: 'You are sharing your screen',
    viewing: 'The operator’s screen',
    asked: 'The operator would like to see your screen.',
    decline: 'Not now',
    starting: 'Starting…',
    notStarted: 'Your screen was not shared.',
    ended: 'Screen sharing has ended.',
    interrupted: 'Screen sharing was interrupted. You can start it again.',
    failed: 'Your screen could not be shared. Please try again.',
    full: 'Full screen',
    preview: 'What you are showing',
    call_recording: 'This call is recorded, so a screen cannot be shared.',
    screen_share_busy: 'The other side is sharing a screen right now.',
    nobody_there: 'You can share your screen once someone has joined.',
    viewer_cannot_show: 'The app on the other side cannot show a shared screen.',
  },
  fa: {
    region: 'تماس',
    voice: 'تماس صوتی',
    video: 'تماس تصویری',
    callback: 'درخواست تماس',
    resume: 'بازگشت به تماس',
    away: 'الان کسی برای پاسخ به تماس آماده نیست.',
    missed: 'به تماس شما پاسخ داده نشد.',
    oneCall: 'شما در یک تماس هستید. لطفاً اول آن را پایان دهید.',
    share: 'اشتراک‌گذاری صفحه',
    stop: 'توقف اشتراک‌گذاری',
    warn: 'هر چه انتخاب کنید، همراه با اعلان‌هایش، برای همه افراد تماس دیده می‌شود.',
    live: 'صفحه شما در حال اشتراک‌گذاری است',
    viewing: 'صفحه اپراتور',
    asked: 'اپراتور می‌خواهد صفحه شما را ببیند.',
    decline: 'الان نه',
    starting: 'در حال شروع…',
    notStarted: 'صفحه شما به اشتراک گذاشته نشد.',
    ended: 'اشتراک‌گذاری صفحه تمام شد.',
    interrupted: 'اشتراک‌گذاری صفحه قطع شد. می‌توانید دوباره شروعش کنید.',
    failed: 'اشتراک‌گذاری صفحه انجام نشد. لطفاً دوباره امتحان کنید.',
    full: 'تمام‌صفحه',
    preview: 'آنچه نشان می‌دهید',
    call_recording: 'این تماس ضبط می‌شود، برای همین نمی‌توان صفحه را به اشتراک گذاشت.',
    screen_share_busy: 'الان طرف مقابل صفحه‌اش را به اشتراک گذاشته است.',
    nobody_there: 'وقتی کسی به تماس بپیوندد، می‌توانید صفحه‌تان را به اشتراک بگذارید.',
    viewer_cannot_show: 'برنامه طرف مقابل نمی‌تواند صفحه شما را نشان دهد.',
  },
  tr: {
    region: 'Aramalar',
    voice: 'Sesli arama',
    video: 'Görüntülü arama',
    callback: 'Geri arama iste',
    resume: 'Aramaya dön',
    away: 'Şu anda aramayı yanıtlayabilecek kimse yok.',
    missed: 'Aramanız yanıtlanmadı.',
    oneCall: 'Zaten bir aramadasınız. Lütfen önce onu bitirin.',
    share: 'Ekranımı paylaş',
    stop: 'Paylaşımı durdur',
    warn: 'Seçtiğiniz her şeyi, bildirimleri dahil, aramadaki herkes görür.',
    live: 'Ekranınızı paylaşıyorsunuz',
    viewing: 'Operatörün ekranı',
    asked: 'Operatör ekranınızı görmek istiyor.',
    decline: 'Şimdi değil',
    starting: 'Başlatılıyor…',
    notStarted: 'Ekranınız paylaşılmadı.',
    ended: 'Ekran paylaşımı sona erdi.',
    interrupted: 'Ekran paylaşımı kesildi. Yeniden başlatabilirsiniz.',
    failed: 'Ekranınız paylaşılamadı. Lütfen tekrar deneyin.',
    full: 'Tam ekran',
    preview: 'Gösterdiğiniz içerik',
    call_recording: 'Bu arama kaydediliyor, bu yüzden ekran paylaşılamaz.',
    screen_share_busy: 'Şu anda karşı taraf ekranını paylaşıyor.',
    nobody_there: 'Biri aramaya katılınca ekranınızı paylaşabilirsiniz.',
    viewer_cannot_show: 'Karşı tarafın uygulaması paylaşılan ekranı gösteremiyor.',
  },
};
