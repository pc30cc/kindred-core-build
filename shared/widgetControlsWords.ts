/**
 * The platform's own words of the chat's menu, the separate window, "End
 * chat", the printout and the transcript mail (docs/visitor-widget/P6.md §6).
 * The server sends them with /config (`controls.words`) in the language the
 * widget speaks, and only where one of them is on, so no widget file carries
 * them. What Core already says in every language is not said twice: past
 * chats (`wyPastConversations`), the language (`langTitle`), the visitor
 * (`you`) and the AI (`wyAiAssistant`).
 *
 * English, Persian and Turkish are written here; every other visitor language
 * is the `controls` section of its pack (shared/visitorPacks/<file>.json),
 * held to these keys by scripts/build/widgetLocales.mjs.
 *
 * `pdf` says what really happens: the browser's own print window opens, and
 * whether a file comes of it is the visitor's choice there. Pure, without
 * imports. The table is a plain literal: a build script reads it.
 */
export type ControlWordLocale = 'en' | 'fa' | 'tr';

export type ControlWordKey =
  | 'more' | 'sound' | 'newReplies'
  | 'window' | 'windowGo' | 'windowBusy' | 'windowHolds' | 'windowBlocked' | 'windowFailed' | 'windowTitle' | 'windowStale'
  | 'pdf' | 'pdfWait' | 'pdfFailed'
  | 'docTitle' | 'docTeam' | 'docStarted' | 'docEnded' | 'docPrinted' | 'docOlder' | 'docFile'
  | 'transcript' | 'transcriptAsk' | 'transcriptSend' | 'transcriptSent' | 'transcriptFailed' | 'transcriptChanged'
  | 'end' | 'endTitle' | 'endText' | 'endUnsent' | 'endStay' | 'endSending' | 'endBusy' | 'endFailed' | 'endCall' | 'endDone'
  | 'callElsewhere' | 'scaleItem' | 'cancel';

export const CONTROL_WORDS: Readonly<Record<ControlWordLocale, Readonly<Record<ControlWordKey, string>>>> = {
  en: {
    more: 'More options',
    sound: 'Notification sounds',
    newReplies: 'New replies: {n}',
    window: 'Open in a separate window',
    windowGo: 'Go to the chat window',
    windowBusy: 'Not during a call, a recording or an upload.',
    windowHolds: 'First send or remove the file, voice message or quote.',
    windowBlocked: 'Your browser blocked the window. The chat stays open here.',
    windowFailed: 'The window did not open properly. The chat stays open here.',
    windowTitle: 'Chat with {name}',
    windowStale: 'This window has lost its connection to the site. Please open the chat again on the site.',
    pdf: 'Print or save as PDF',
    pdfWait: 'Preparing your chat for printing…',
    pdfFailed: 'Your chat could not be prepared for printing. Please try again.',
    docTitle: 'Your chat with {name}',
    docTeam: 'Support team',
    docStarted: 'Started: {date}',
    docEnded: 'Ended: {date}',
    docPrinted: 'Printed: {date}',
    docOlder: 'This chat is longer. Only the newest messages are printed here: {n}.',
    docFile: 'Attached file: {name}',
    transcript: 'Email me the transcript',
    transcriptAsk: 'Send the transcript to {email}?',
    transcriptSend: 'Send',
    transcriptSent: 'We sent the transcript to {email}',
    transcriptFailed: 'We could not send the transcript',
    transcriptChanged: 'Your e-mail address has changed. Send the transcript to {email}?',
    end: 'End chat',
    endTitle: 'End this chat?',
    endText: 'You can still read it in your previous conversations. To write again, you start a new one.',
    endUnsent: 'What you have not sent yet will be deleted.',
    endStay: 'Continue chat',
    endSending: 'Your message is still being sent. Please wait a moment.',
    endBusy: 'Ending the chat…',
    endFailed: 'The chat could not be ended. Please try again.',
    endCall: 'Please end the call first.',
    endDone: 'The chat has ended.',
    callElsewhere: 'You already have a call in another tab.',
    scaleItem: '{n} of 5: {name}',
    cancel: 'Cancel',
  },
  fa: {
    more: 'گزینه‌های بیشتر',
    sound: 'صدای اعلان‌ها',
    newReplies: 'پاسخ تازه: {n}',
    window: 'باز کردن در پنجره‌ی جدا',
    windowGo: 'رفتن به پنجره‌ی گفتگو',
    windowBusy: 'هنگام تماس، ضبط صدا یا ارسال فایل ممکن نیست.',
    windowHolds: 'اول فایل، پیام صوتی یا نقل‌قول را بفرستید یا حذف کنید.',
    windowBlocked: 'مرورگر شما پنجره را باز نکرد. گفتگو همین‌جا باز می‌ماند.',
    windowFailed: 'پنجره درست باز نشد. گفتگو همین‌جا باز می‌ماند.',
    windowTitle: 'گفتگو با {name}',
    windowStale: 'ارتباط این پنجره با سایت قطع شده است. لطفاً گفتگو را دوباره از سایت باز کنید.',
    pdf: 'چاپ یا ذخیره به‌صورت PDF',
    pdfWait: 'گفتگو برای چاپ آماده می‌شود…',
    pdfFailed: 'گفتگو برای چاپ آماده نشد. لطفاً دوباره تلاش کنید.',
    docTitle: 'گفتگوی شما با {name}',
    docTeam: 'تیم پشتیبانی',
    docStarted: 'شروع: {date}',
    docEnded: 'پایان: {date}',
    docPrinted: 'تاریخ چاپ: {date}',
    docOlder: 'این گفتگو طولانی‌تر است. فقط پیام‌های تازه‌تر در این برگه آمده است: {n} پیام.',
    docFile: 'فایل پیوست: {name}',
    transcript: 'ارسال متن گفتگو به ایمیل',
    transcriptAsk: 'متن گفتگو به {email} فرستاده شود؟',
    transcriptSend: 'ارسال',
    transcriptSent: 'متن گفتگو به {email} فرستاده شد',
    transcriptFailed: 'ارسال متن گفتگو ممکن نشد',
    transcriptChanged: 'نشانی ایمیل شما عوض شده است. متن گفتگو به {email} فرستاده شود؟',
    end: 'پایان گفتگو',
    endTitle: 'این گفتگو تمام شود؟',
    endText: 'بعداً می‌توانید آن را در گفتگوهای قبلی بخوانید. برای نوشتن دوباره، گفتگوی تازه‌ای شروع می‌کنید.',
    endUnsent: 'آنچه هنوز نفرستاده‌اید پاک می‌شود.',
    endStay: 'ادامه‌ی گفتگو',
    endSending: 'پیام شما هنوز در حال ارسال است. لطفاً کمی صبر کنید.',
    endBusy: 'در حال پایان دادن به گفتگو…',
    endFailed: 'گفتگو پایان نیافت. لطفاً دوباره تلاش کنید.',
    endCall: 'لطفاً اول تماس را تمام کنید.',
    endDone: 'گفتگو به پایان رسید.',
    callElsewhere: 'در یک برگه‌ی دیگر در حال تماس هستید.',
    scaleItem: '{n} از ۵: {name}',
    cancel: 'انصراف',
  },
  tr: {
    more: 'Diğer seçenekler',
    sound: 'Bildirim sesleri',
    newReplies: 'Yeni yanıt: {n}',
    window: 'Ayrı pencerede aç',
    windowGo: 'Sohbet penceresine git',
    windowBusy: 'Arama, kayıt veya yükleme sırasında yapılamaz.',
    windowHolds: 'Önce dosyayı, sesli mesajı veya alıntıyı gönderin ya da kaldırın.',
    windowBlocked: 'Tarayıcınız pencereyi engelledi. Sohbet burada açık kalıyor.',
    windowFailed: 'Pencere düzgün açılmadı. Sohbet burada açık kalıyor.',
    windowTitle: '{name} ile sohbet',
    windowStale: 'Bu pencerenin siteyle bağlantısı kesildi. Lütfen sohbeti sitede yeniden açın.',
    pdf: 'Yazdır veya PDF olarak kaydet',
    pdfWait: 'Sohbetiniz yazdırmaya hazırlanıyor…',
    pdfFailed: 'Sohbetiniz yazdırmaya hazırlanamadı. Lütfen tekrar deneyin.',
    docTitle: '{name} ile sohbetiniz',
    docTeam: 'Destek ekibi',
    docStarted: 'Başlangıç: {date}',
    docEnded: 'Bitiş: {date}',
    docPrinted: 'Yazdırma tarihi: {date}',
    docOlder: 'Bu sohbet daha uzun. Burada yalnızca en yeni mesajlar var: {n}.',
    docFile: 'Ekli dosya: {name}',
    transcript: 'Sohbet dökümünü e-postama gönder',
    transcriptAsk: 'Döküm {email} adresine gönderilsin mi?',
    transcriptSend: 'Gönder',
    transcriptSent: 'Döküm {email} adresine gönderildi',
    transcriptFailed: 'Döküm gönderilemedi',
    transcriptChanged: 'E-posta adresiniz değişti. Döküm {email} adresine gönderilsin mi?',
    end: 'Sohbeti bitir',
    endTitle: 'Sohbet bitirilsin mi?',
    endText: 'Önceki sohbetlerinizde okumaya devam edebilirsiniz. Yeniden yazmak için yeni bir sohbet başlatırsınız.',
    endUnsent: 'Henüz göndermedikleriniz silinecek.',
    endStay: 'Sohbete devam et',
    endSending: 'Mesajınız hâlâ gönderiliyor. Lütfen biraz bekleyin.',
    endBusy: 'Sohbet bitiriliyor…',
    endFailed: 'Sohbet bitirilemedi. Lütfen tekrar deneyin.',
    endCall: 'Lütfen önce aramayı bitirin.',
    endDone: 'Sohbet sona erdi.',
    callElsewhere: 'Başka bir sekmede devam eden bir aramanız var.',
    scaleItem: '5 üzerinden {n}: {name}',
    cancel: 'Vazgeç',
  },
};
