/**
 * The platform's own words of a visitor's tickets
 * (docs/visitor-widget/P5.md §6). The server sends them with /config
 * (`tickets.words`) in the language the widget speaks, and only where tickets
 * are on, so no widget file carries them.
 *
 * English, Persian and Turkish are written here; every other visitor language
 * is the `ticket` section of its pack (shared/visitorPacks/<file>.json), held
 * to these keys by scripts/build/widgetLocales.mjs. No sentence promises when
 * an answer comes, or that one comes by e-mail.
 *
 * Pure, without imports. The table is a plain literal: a build script reads it.
 */
export type TicketWordLocale = 'en' | 'fa' | 'tr';

export type TicketWordKey =
  | 'create' | 'mine' | 'subject' | 'department' | 'description' | 'name' | 'email' | 'phone' | 'attachment' | 'send' | 'done' | 'reference' | 'view'
  | 'back' | 'empty' | 'stateTeam' | 'stateYou' | 'stateResolved' | 'stateClosed' | 'resolvedHint' | 'closedHint' | 'followUp' | 'followOf'
  | 'unread' | 'busy' | 'hidden' | 'message' | 'failed' | 'loadFailed' | 'retry' | 'wait' | 'gone' | 'session';

export const TICKET_WORDS: Readonly<Record<TicketWordLocale, Readonly<Record<TicketWordKey, string>>>> = {
  en: {
    create: 'Create a ticket',
    mine: 'My tickets',
    subject: 'Subject',
    department: 'Department',
    description: 'Description',
    name: 'Name',
    email: 'Email',
    phone: 'Phone',
    attachment: 'File',
    send: 'Send ticket',
    done: 'Your ticket was received. The team replies here.',
    reference: 'Reference: {ref}',
    view: 'Open the ticket',
    back: 'Back',
    empty: 'You have no tickets yet.',
    stateTeam: 'Waiting for the team',
    stateYou: 'Waiting for your reply',
    stateResolved: 'Resolved',
    stateClosed: 'Closed',
    resolvedHint: 'If it is not solved yet, write here and the ticket opens again.',
    closedHint: 'This ticket is closed.',
    followUp: 'Open a follow-up ticket',
    followOf: 'Follow-up of {ref}',
    unread: 'New replies: {n}',
    busy: 'You have a ticket that is not closed yet. Please write there.',
    hidden: 'No tickets can be opened at the moment.',
    message: 'Leave a message instead',
    failed: 'The ticket was not sent. What you wrote is still here; please try again.',
    loadFailed: 'This could not be loaded.',
    retry: 'Try again',
    wait: 'Too many attempts. Please wait a minute and try again.',
    gone: 'Tickets are no longer available here. You can write in the chat.',
    session: 'Your session has ended. Please reload the page and try again.',
  },
  fa: {
    create: 'ثبت تیکت',
    mine: 'تیکت‌های من',
    subject: 'موضوع',
    department: 'دپارتمان',
    description: 'توضیحات',
    name: 'نام',
    email: 'ایمیل',
    phone: 'تلفن',
    attachment: 'فایل',
    send: 'ارسال تیکت',
    done: 'تیکت شما ثبت شد. پاسخ تیم همین‌جا می‌آید.',
    reference: 'کد پیگیری: {ref}',
    view: 'دیدن تیکت',
    back: 'بازگشت',
    empty: 'هنوز تیکتی ندارید.',
    stateTeam: 'در انتظار پاسخ تیم',
    stateYou: 'در انتظار پاسخ شما',
    stateResolved: 'حل‌شده',
    stateClosed: 'بسته‌شده',
    resolvedHint: 'اگر مشکل هنوز حل نشده، همین‌جا بنویسید تا تیکت دوباره باز شود.',
    closedHint: 'این تیکت بسته شده است.',
    followUp: 'ثبت تیکت پیگیری',
    followOf: 'در ادامه‌ی {ref}',
    unread: 'پاسخ جدید: {n}',
    busy: 'یک تیکت باز دارید. لطفاً همان‌جا بنویسید.',
    hidden: 'در حال حاضر نمی‌توان تیکت ثبت کرد.',
    message: 'به‌جای آن پیام بگذارید',
    failed: 'تیکت ارسال نشد. نوشته‌ی شما همین‌جاست؛ لطفاً دوباره تلاش کنید.',
    loadFailed: 'بارگیری نشد.',
    retry: 'تلاش دوباره',
    wait: 'تعداد تلاش‌ها زیاد بود. لطفاً یک دقیقه صبر کنید و دوباره تلاش کنید.',
    gone: 'ثبت تیکت دیگر اینجا فعال نیست. می‌توانید در گفتگو بنویسید.',
    session: 'نشست شما تمام شده است. لطفاً صفحه را دوباره باز کنید و از نو تلاش کنید.',
  },
  tr: {
    create: 'Talep oluştur',
    mine: 'Taleplerim',
    subject: 'Konu',
    department: 'Departman',
    description: 'Açıklama',
    name: 'Ad',
    email: 'E-posta',
    phone: 'Telefon',
    attachment: 'Dosya',
    send: 'Talebi gönder',
    done: 'Talebiniz alındı. Ekip buradan yanıt verir.',
    reference: 'Takip kodu: {ref}',
    view: 'Talebi aç',
    back: 'Geri',
    empty: 'Henüz talebiniz yok.',
    stateTeam: 'Ekibin yanıtı bekleniyor',
    stateYou: 'Yanıtınız bekleniyor',
    stateResolved: 'Çözüldü',
    stateClosed: 'Kapandı',
    resolvedHint: 'Sorun çözülmediyse buraya yazın; talep yeniden açılır.',
    closedHint: 'Bu talep kapandı.',
    followUp: 'Devam talebi oluştur',
    followOf: '{ref} talebinin devamı',
    unread: 'Yeni yanıt: {n}',
    busy: 'Kapanmamış bir talebiniz var. Lütfen oraya yazın.',
    hidden: 'Şu anda talep oluşturulamıyor.',
    message: 'Bunun yerine mesaj bırakın',
    failed: 'Talep gönderilemedi. Yazdıklarınız duruyor; lütfen tekrar deneyin.',
    loadFailed: 'Yüklenemedi.',
    retry: 'Tekrar dene',
    wait: 'Çok fazla deneme yapıldı. Lütfen bir dakika bekleyip tekrar deneyin.',
    gone: 'Talepler artık burada kullanılamıyor. Sohbete yazabilirsiniz.',
    session: 'Oturumunuz sona erdi. Lütfen sayfayı yenileyip tekrar deneyin.',
  },
};
