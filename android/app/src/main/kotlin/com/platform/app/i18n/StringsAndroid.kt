package com.platform.app.i18n

/**
 * Strings this platform needs and iOS does not.
 *
 * Kept apart from both [Str] (generated from `Strings.swift`) and [StrManual]
 * (the fourteen the generator refuses) so that the sync between the two apps
 * stays legible: anything in those two files has a Swift counterpart and must
 * keep agreeing with it, and anything here does not and never will.
 *
 * The reason there is anything here at all is that the two platforms hand
 * different amounts of chrome to the developer. SwiftUI's `NavigationStack`
 * draws its own back button with the system's own translated label; Compose's
 * `TopAppBar` gives you an empty slot and expects a content description, so
 * the word has to exist somewhere.
 */
object StrAndroid {

    /**
     * The loader's spoken label while a launch confirms the session — the
     * Mac's `checkingSession`. Not on screen: the loader says it alone.
     */
    fun restoringSession(l: Language): String = when (l) {
        Language.EN -> "Restoring your session…"
        Language.FA -> "در حال بازیابی نشست…"
        Language.TR -> "Oturum geri yükleniyor…"
    }

    // Super Admin's maintenance notice, in the Mac app's words. Its title
    // names the product: [BrandStr.maintenanceTitle], from each flavor's own
    // `BrandCopy`.

    /** When Super Admin wrote no message of their own. */
    fun maintenanceBody(l: Language): String = when (l) {
        Language.EN -> "We are working on the service and will be back shortly. Your conversations are safe and waiting for you."
        Language.FA -> "در حال کار روی سرویس هستیم و به‌زودی برمی‌گردیم. گفتگوهای شما محفوظ است و منتظرتان می‌ماند."
        Language.TR -> "Hizmet üzerinde çalışıyoruz, kısa süre içinde geri döneceğiz. Konuşmalarınız güvende ve sizi bekliyor."
    }

    fun maintenanceUntil(l: Language, time: String): String = when (l) {
        Language.EN -> "Expected back by $time"
        Language.FA -> "بازگشت پیش‌بینی‌شده: $time"
        Language.TR -> "Tahmini dönüş: $time"
    }

    // The lock card, when the workspace's plan has the mobile app off
    // (docs/operations/MOBILE_APP_PLAN.md, "Strings"). Its title, body and the
    // workspace switch are shared with iOS (`Str.appLocked*`); these two are
    // Android's alone: the iPhone's card names no website and no purchase.
    // The contract's Arabic lines have no place here — this app has no
    // Arabic (`Language`).

    /** Under the lock card's body: how the plan gets the app. */
    fun appLockedVisitWebsite(l: Language): String = when (l) {
        Language.EN -> "To turn it on, visit the website."
        Language.FA -> "برای فعال‌سازی، از طریق وب‌سایت اقدام کنید."
        Language.TR -> "Etkinleştirmek için web sitesini ziyaret edin."
    }

    /** The lock card's button: the web panel's billing page, in the browser. */
    fun appLockedOpenWebsite(l: Language): String = when (l) {
        Language.EN -> "Open the website"
        Language.FA -> "باز کردن وب‌سایت"
        Language.TR -> "Web sitesini aç"
    }

    /**
     * The sign-in screen's website link, unless Super Admin named it
     * otherwise (`MobileAppConfig.websiteName`): the word, never the address
     * (owner, 2026-11-02). The iOS app's `SettingsStr.website`.
     */
    fun website(l: Language): String = when (l) {
        Language.EN -> "Website"
        Language.FA -> "وب‌سایت"
        Language.TR -> "Web sitesi"
    }

    /** The back arrow's spoken label. Drawn as a glyph, never as text. */
    fun back(l: Language): String = when (l) {
        Language.EN -> "Back"
        Language.FA -> "بازگشت"
        Language.TR -> "Geri"
    }

    /** The overflow menu's spoken label. */
    fun moreOptions(l: Language): String = when (l) {
        Language.EN -> "More options"
        Language.FA -> "گزینه‌های بیشتر"
        Language.TR -> "Diğer seçenekler"
    }

    /** Clears a search field. Drawn as an ×. */
    fun clearSearch(l: Language): String = when (l) {
        Language.EN -> "Clear search"
        Language.FA -> "پاک کردن جست‌وجو"
        Language.TR -> "Aramayı temizle"
    }

    // MARK: - Offline and the outbox

    /**
     * The line above a list that is on screen from the cache while the server
     * cannot be reached. Says what the operator is looking at, not what went
     * wrong with the socket.
     */
    fun showingSaved(l: Language): String = when (l) {
        Language.EN -> "Offline — showing what was saved on this phone"
        Language.FA -> "آفلاین — آنچه روی این گوشی ذخیره شده نمایش داده می‌شود"
        Language.TR -> "Çevrimdışı — bu telefonda kayıtlı olanlar gösteriliyor"
    }

    /** Under a bubble the server has not confirmed yet. */
    fun messageSending(l: Language): String = when (l) {
        Language.EN -> "Sending…"
        Language.FA -> "در حال ارسال…"
        Language.TR -> "Gönderiliyor…"
    }

    /** Under a bubble that could not be sent. The bubble itself is the button. */
    fun messageNotSent(l: Language): String = when (l) {
        Language.EN -> "Not sent. Tap for options."
        Language.FA -> "ارسال نشد. برای گزینه‌ها ضربه بزنید."
        Language.TR -> "Gönderilmedi. Seçenekler için dokunun."
    }

    /** Under the name of a file that did not go, beside Retry and Delete. */
    fun fileNotSent(l: Language): String = when (l) {
        Language.EN -> "Not sent"
        Language.FA -> "ارسال نشد"
        Language.TR -> "Gönderilmedi"
    }

    /** Takes an unsent message out of the thread. It was never on the server. */
    fun discardMessage(l: Language): String = when (l) {
        Language.EN -> "Delete"
        Language.FA -> "حذف"
        Language.TR -> "Sil"
    }

    /** On a photo that Data Saver kept from downloading by itself. */
    fun tapToLoad(l: Language): String = when (l) {
        Language.EN -> "Tap to load"
        Language.FA -> "برای بارگیری ضربه بزنید"
        Language.TR -> "Yüklemek için dokunun"
    }

    // MARK: - Storage

    fun storage(l: Language): String = when (l) {
        Language.EN -> "Storage"
        Language.FA -> "فضای ذخیره‌سازی"
        Language.TR -> "Depolama"
    }

    fun storageConversations(l: Language): String = when (l) {
        Language.EN -> "Conversations and messages"
        Language.FA -> "گفت‌وگوها و پیام‌ها"
        Language.TR -> "Görüşmeler ve mesajlar"
    }

    fun storageImages(l: Language): String = when (l) {
        Language.EN -> "Pictures"
        Language.FA -> "تصاویر"
        Language.TR -> "Görseller"
    }

    fun storageMedia(l: Language): String = when (l) {
        Language.EN -> "Files, voice notes and videos"
        Language.FA -> "فایل‌ها، پیام‌های صوتی و ویدیوها"
        Language.TR -> "Dosyalar, sesli notlar ve videolar"
    }

    fun storageTotal(l: Language): String = when (l) {
        Language.EN -> "Total"
        Language.FA -> "مجموع"
        Language.TR -> "Toplam"
    }

    fun storageCalculating(l: Language): String = when (l) {
        Language.EN -> "Calculating…"
        Language.FA -> "در حال محاسبه…"
        Language.TR -> "Hesaplanıyor…"
    }

    fun clearCache(l: Language): String = when (l) {
        Language.EN -> "Clear cache"
        Language.FA -> "پاک کردن حافظهٔ موقت"
        Language.TR -> "Önbelleği temizle"
    }

    /**
     * What Clear Cache does and, as importantly, what it does not: nothing
     * leaves the account, nobody is signed out, no setting changes.
     */
    fun clearCacheBody(l: Language): String = when (l) {
        Language.EN -> "Saved conversations, pictures and files are removed from this phone. " +
            "Nothing is deleted from your account, you stay signed in, and everything is " +
            "downloaded again when you need it. Messages still waiting to send are kept."
        Language.FA -> "گفت‌وگوها، تصاویر و فایل‌های ذخیره‌شده از این گوشی پاک می‌شوند. " +
            "چیزی از حساب شما حذف نمی‌شود، از حساب خارج نمی‌شوید و هر چیز در صورت نیاز " +
            "دوباره دریافت می‌شود. پیام‌هایی که هنوز در انتظار ارسال‌اند نگه داشته می‌شوند."
        Language.TR -> "Kayıtlı görüşmeler, görseller ve dosyalar bu telefondan kaldırılır. " +
            "Hesabınızdan hiçbir şey silinmez, oturumunuz açık kalır ve her şey gerektiğinde " +
            "yeniden indirilir. Gönderilmeyi bekleyen mesajlar korunur."
    }

    fun cacheCleared(l: Language): String = when (l) {
        Language.EN -> "Cache cleared"
        Language.FA -> "حافظهٔ موقت پاک شد"
        Language.TR -> "Önbellek temizlendi"
    }

    // MARK: - Notifications
    //
    // Channel names are shown by the SYSTEM, in its notification settings, so
    // they are written in the operator's chosen language when the channel is
    // created and rewritten when the language changes.

    fun channelMessages(l: Language): String = when (l) {
        Language.EN -> "Messages"
        Language.FA -> "پیام‌ها"
        Language.TR -> "Mesajlar"
    }

    fun channelMessagesDescription(l: Language): String = when (l) {
        Language.EN -> "New messages in your conversations"
        Language.FA -> "پیام‌های تازه در گفت‌وگوهای شما"
        Language.TR -> "Görüşmelerinizdeki yeni mesajlar"
    }

    /**
     * Under "Notifications are off for …", in place of `Str.pushDeniedBody`,
     * which explains the iPhone's own rule. It stands above either button: the
     * one that asks and the one that opens the system's settings.
     */
    fun pushOffBody(l: Language): String = when (l) {
        Language.EN -> "Turn notifications on to be told about new messages."
        Language.FA -> "برای باخبر شدن از پیام‌های تازه، اعلان‌ها را روشن کنید."
        Language.TR -> "Yeni mesajlardan haberdar olmak için bildirimleri açın."
    }

    /** A notification whose push carried no title of its own. */
    fun newMessage(l: Language): String = when (l) {
        Language.EN -> "New message"
        Language.FA -> "پیام تازه"
        Language.TR -> "Yeni mesaj"
    }

    fun channelCalls(l: Language): String = when (l) {
        Language.EN -> "Calls"
        Language.FA -> "تماس‌ها"
        Language.TR -> "Aramalar"
    }

    fun channelCallsDescription(l: Language): String = when (l) {
        Language.EN -> "Visitors calling the call centre, and colleagues calling you"
        Language.FA -> "تماس بازدیدکنندگان با مرکز تماس و تماس همکاران با شما"
        Language.TR -> "Çağrı merkezini arayan ziyaretçiler ve sizi arayan iş arkadaşları"
    }

    /**
     * The quiet channel a colleague call in progress sits in, apart from the
     * ringing one: an ongoing call must not ring, and silencing it must not
     * silence the next ring.
     */
    fun channelOngoingCalls(l: Language): String = when (l) {
        Language.EN -> "Ongoing calls"
        Language.FA -> "تماس‌های در جریان"
        Language.TR -> "Devam eden aramalar"
    }

    fun channelOngoingCallsDescription(l: Language): String = when (l) {
        Language.EN -> "A call, while it is on"
        Language.FA -> "تماس، تا زمانی که برقرار است"
        Language.TR -> "Sürdüğü sürece bir arama"
    }

    /** Under the caller's name while a call rings. */
    fun incomingCall(l: Language, video: Boolean): String = when (l) {
        Language.EN -> if (video) "Incoming video call" else "Incoming voice call"
        Language.FA -> if (video) "تماس تصویری ورودی" else "تماس صوتی ورودی"
        Language.TR -> if (video) "Gelen görüntülü arama" else "Gelen sesli arama"
    }

    fun answerCall(l: Language): String = when (l) {
        Language.EN -> "Answer"
        Language.FA -> "پاسخ"
        Language.TR -> "Yanıtla"
    }

    fun declineCall(l: Language): String = when (l) {
        Language.EN -> "Decline"
        Language.FA -> "رد"
        Language.TR -> "Reddet"
    }

    /** A call that stopped ringing with nobody having answered it. */
    fun missedCall(l: Language): String = when (l) {
        Language.EN -> "Missed call"
        Language.FA -> "تماس بی‌پاسخ"
        Language.TR -> "Cevapsız arama"
    }

    /** The call was taken by someone else, or ended, before this phone answered. */
    fun callNoLongerAvailable(l: Language): String = when (l) {
        Language.EN -> "This call is no longer waiting"
        Language.FA -> "این تماس دیگر در انتظار نیست"
        Language.TR -> "Bu arama artık beklemiyor"
    }

        // MARK: - Adaptive layout and appearance

    /** The detail pane beside the inbox on a tablet, before a row is picked. */
    fun pickConversation(l: Language): String = when (l) {
        Language.EN -> "Pick a conversation to read it here"
        Language.FA -> "یک گفتگو را انتخاب کنید تا اینجا نمایش داده شود"
        Language.TR -> "Burada okumak için bir konuşma seçin"
    }

    /** The detail pane beside the contacts on a tablet. */
    fun pickContact(l: Language): String = when (l) {
        Language.EN -> "Pick a contact to see their details"
        Language.FA -> "یک مخاطب را انتخاب کنید تا جزئیاتش را ببینید"
        Language.TR -> "Ayrıntıları görmek için bir kişi seçin"
    }

    /** Any other detail pane beside a list, before anything is picked. */
    fun pickItem(l: Language): String = when (l) {
        Language.EN -> "Pick an item to see it here"
        Language.FA -> "یک مورد را انتخاب کنید تا اینجا نمایش داده شود"
        Language.TR -> "Burada görmek için bir öğe seçin"
    }

    /** Settings → Appearance: Material You colours from the wallpaper. */
    fun wallpaperColors(l: Language): String = when (l) {
        Language.EN -> "Wallpaper colours"
        Language.FA -> "رنگ‌های والپیپر"
        Language.TR -> "Duvar kâğıdı renkleri"
    }

    fun wallpaperColorsBody(l: Language): String = when (l) {
        Language.EN -> "Use colours from your wallpaper instead of the brand's"
        Language.FA -> "به‌جای رنگ‌های برند، از رنگ‌های والپیپر استفاده شود"
        Language.TR -> "Marka renkleri yerine duvar kâğıdındaki renkleri kullan"
    }

    /** Spoken label of the button that jumps to the newest message. */
    fun jumpToLatest(l: Language): String = when (l) {
        Language.EN -> "Jump to the latest message"
        Language.FA -> "رفتن به آخرین پیام"
        Language.TR -> "Son mesaja git"
    }

    /** What tapping the visitor's face or name in a chat does, for a screen reader. */
    fun openContact(l: Language): String = when (l) {
        Language.EN -> "Open contact"
        Language.FA -> "باز کردن مخاطب"
        Language.TR -> "Kişiyi aç"
    }

    /** Ends a recording and keeps it, to be heard and then sent or thrown away. */
    fun stopRecording(l: Language): String = when (l) {
        Language.EN -> "Stop recording"
        Language.FA -> "پایان ضبط"
        Language.TR -> "Kaydı durdur"
    }

    /** The operator's name on the profile, when it is shown as a fact. */
    fun fullName(l: Language): String = when (l) {
        Language.EN -> "Name"
        Language.FA -> "نام و نام خانوادگی"
        Language.TR -> "Ad soyad"
    }

    /** Under the profile's read-only rows: why they are not fields. */
    fun profileManaged(l: Language): String = when (l) {
        Language.EN -> "Set by your workspace. To change it, use the web console or ask an admin."
        Language.FA -> "این موارد را فضای کاری شما تعیین می‌کند. برای تغییرشان از پنل وب استفاده کنید یا به مدیر بگویید."
        Language.TR -> "Bunları çalışma alanınız belirler. Değiştirmek için web panelini kullanın ya da bir yöneticiye sorun."
    }

    /** The inbox strip's last button, and the sheet it opens. */
    fun everyInbox(l: Language): String = when (l) {
        Language.EN -> "All inboxes"
        Language.FA -> "همهٔ صندوق‌ها"
        Language.TR -> "Tüm gelen kutuları"
    }

    /** The sheet's section for the colleagues' chat and the mailbox. */
    fun teamAndMail(l: Language): String = when (l) {
        Language.EN -> "Team and email"
        Language.FA -> "همکاران و ایمیل"
        Language.TR -> "Ekip ve e-posta"
    }

    /** The emoji panel's way back to typing. */
    fun keyboard(l: Language): String = when (l) {
        Language.EN -> "Keyboard"
        Language.FA -> "صفحه‌کلید"
        Language.TR -> "Klavye"
    }

    /**
     * The AI's queue on the inbox strip, written out in full. The shared
     * strings (generated from iOS) say «هوش», which is short for a tab bar;
     * on a chip beside «باز» and «همکاران» it reads as a word cut off.
     */
    fun filterAI(l: Language): String = when (l) {
        Language.EN -> "AI"
        Language.FA -> "هوش مصنوعی"
        Language.TR -> "Yapay zekâ"
    }

    /**
     * A list the server answered with a failure: not "can't reach the
     * server", which is for a request that never got an answer.
     */
    fun loadFailedTitle(l: Language): String = when (l) {
        Language.EN -> "Couldn't load this"
        Language.FA -> "بارگذاری ناموفق بود"
        Language.TR -> "Yüklenemedi"
    }

    /** The Visitors tab in the bar: the Mac's "Online visitors", short enough for a phone's bar. */
    fun tabVisitors(l: Language): String = when (l) {
        Language.EN -> "Visitors"
        Language.FA -> "بازدیدکنندگان"
        Language.TR -> "Ziyaretçiler"
    }

    /** The Website analytics tab in the bar. */
    fun tabAnalytics(l: Language): String = when (l) {
        Language.EN -> "Analytics"
        Language.FA -> "تحلیل سایت"
        Language.TR -> "Analitik"
    }

    fun pickReport(l: Language): String = when (l) {
        Language.EN -> "Pick a report to see it"
        Language.FA -> "یک گزارش را انتخاب کنید"
        Language.TR -> "Görmek için bir rapor seçin"
    }

    fun pickVisitor(l: Language): String = when (l) {
        Language.EN -> "Pick a visitor to see who they are and where they have been"
        Language.FA -> "یک بازدیدکننده را انتخاب کنید تا ببینید کیست و کجاها رفته"
        Language.TR -> "Kim olduğunu ve nerelerde gezindiğini görmek için bir ziyaretçi seçin"
    }

    /** Hours beside Website analytics' «دقیقه» and «ثانیه», for a long average visit. */
    fun waHours(l: Language): String = when (l) {
        Language.EN -> "h"
        Language.FA -> "ساعت"
        Language.TR -> "sa"
    }

    /** The small picture over a video call, read out while it shows the member's own camera. */
    fun callSelfViewYours(l: Language): String = when (l) {
        Language.EN -> "Your picture"
        Language.FA -> "تصویر شما"
        Language.TR -> "Görüntünüz"
    }

    /** The small picture, swapped: it shows the other side, their video or their face. */
    fun callSelfViewTheirs(l: Language): String = when (l) {
        Language.EN -> "The other person's picture"
        Language.FA -> "تصویر طرف مقابل"
        Language.TR -> "Karşı tarafın görüntüsü"
    }

    /** Read after the small picture: what fills the screen while it shows the member. */
    fun callSelfViewTheyLarge(l: Language): String = when (l) {
        Language.EN -> "The other person is shown large"
        Language.FA -> "طرف مقابل در تصویر بزرگ است"
        Language.TR -> "Karşı taraf büyük görüntüde"
    }

    /** Read after the small picture: what fills the screen once swapped. */
    fun callSelfViewYouLarge(l: Language): String = when (l) {
        Language.EN -> "You are shown large"
        Language.FA -> "شما در تصویر بزرگ هستید"
        Language.TR -> "Siz büyük görüntüdesiniz"
    }

    /** The small picture's tap, and its accessibility action: the two pictures change places. */
    fun callSelfViewSwap(l: Language): String = when (l) {
        Language.EN -> "Swap pictures"
        Language.FA -> "جابه‌جایی تصویرها"
        Language.TR -> "Görüntüleri değiştir"
    }

    fun callSelfViewMove(l: Language): String = when (l) {
        Language.EN -> "Move to the next corner"
        Language.FA -> "انتقال به گوشهٔ بعدی"
        Language.TR -> "Sonraki köşeye taşı"
    }

    fun callSelfViewSmaller(l: Language): String = when (l) {
        Language.EN -> "Smaller"
        Language.FA -> "کوچک‌تر"
        Language.TR -> "Küçült"
    }

    fun callSelfViewLarger(l: Language): String = when (l) {
        Language.EN -> "Larger"
        Language.FA -> "بزرگ‌تر"
        Language.TR -> "Büyüt"
    }

    /** A picked photo that could not be read or turned into one the server takes. */
    fun photoUnreadable(l: Language): String = when (l) {
        Language.EN -> "That photo could not be read. Try another one."
        Language.FA -> "این عکس خوانده نشد. عکس دیگری را امتحان کنید."
        Language.TR -> "Bu fotoğraf okunamadı. Başka bir tane deneyin."
    }

    /** "Send with AI" on a conversation the AI has meanwhile handed over; the words are still in the box. */
    fun notAiManaged(l: Language): String = when (l) {
        Language.EN -> "The AI no longer handles this conversation. Your message was not sent."
        Language.FA -> "این گفتگو دیگر در دست هوش مصنوعی نیست. پیام شما ارسال نشد."
        Language.TR -> "Bu görüşme artık yapay zekâda değil. Mesajınız gönderilmedi."
    }

    /** A team message over the server's length limit, said before it is sent. */
    fun messageTooLong(l: Language, limit: Int): String = when (l) {
        Language.EN -> "This message is too long — ${Format.number(limit, l)} characters at most."
        Language.FA -> "این پیام خیلی طولانی است — حداکثر ${Format.number(limit, l)} نویسه."
        Language.TR -> "Bu mesaj çok uzun — en fazla ${Format.number(limit, l)} karakter."
    }

    /** A message that still holds a saved reply's placeholder was not sent. */
    fun unresolvedPlaceholder(l: Language, placeholders: List<String>): String {
        // Isolated: the names are Latin, and in a right-to-left sentence their
        // braces would otherwise end up on the wrong side.
        val names = placeholders.joinToString(" ") { "\u2066$it\u2069" }
        return when (l) {
            Language.EN -> "This reply still has a placeholder: $names. Edit or remove it before sending."
            Language.FA -> "این پاسخ هنوز متغیری جایگزین‌نشده دارد: $names. پیش از ارسال آن را ویرایش یا حذف کنید."
            Language.TR -> "Bu yanıtta hâlâ doldurulmamış bir değişken var: $names. Göndermeden önce düzenleyin veya kaldırın."
        }
    }

    /**
     * Sign-in refused because the account has never had a password —
     * migrated, or invited and never finished. The reset link chooses the
     * first one.
     */
    fun passwordSetupRequired(l: Language): String = when (l) {
        Language.EN -> "This account doesn't have a password yet. Choose one with “Forgot password?” or on the web, then sign in here."
        Language.FA -> "این حساب هنوز رمز عبور ندارد. با «رمز عبور را فراموش کرده‌اید؟» یا از نسخهٔ وب یکی انتخاب کنید و سپس اینجا وارد شوید."
        Language.TR -> "Bu hesabın henüz bir parolası yok. “Parolanızı mı unuttunuz?” ile ya da web'den bir parola seçin, sonra buradan giriş yapın."
    }

    /** Sign-in refused until a captcha is solved, which this app cannot show. */
    fun captchaRequired(l: Language): String = when (l) {
        Language.EN -> "Too many attempts to sign in. Wait a few minutes and try again, or sign in on the web."
        Language.FA -> "تلاش‌های ورود بیش از حد بوده است. چند دقیقه صبر کنید و دوباره امتحان کنید، یا از نسخهٔ وب وارد شوید."
        Language.TR -> "Çok fazla giriş denemesi yapıldı. Birkaç dakika bekleyip tekrar deneyin ya da web'den giriş yapın."
    }

    // The Colleagues list (the iOS app has no such grouping yet).

    /** Under the Colleagues title: how many there are. */
    fun colleaguesCount(l: Language, count: Int): String = when (l) {
        Language.EN -> if (count == 1) "1 colleague" else "$count colleagues"
        Language.FA -> "${Format.number(count, l)} همکار"
        Language.TR -> "$count meslektaş"
    }

    /** The colleagues there is already a conversation with. */
    fun colleaguesChats(l: Language): String = when (l) {
        Language.EN -> "Chats"
        Language.FA -> "گفت‌وگوها"
        Language.TR -> "Sohbetler"
    }

    /** The colleagues nobody has written to yet. */
    fun colleaguesStartChat(l: Language): String = when (l) {
        Language.EN -> "Start a chat"
        Language.FA -> "شروع گفت‌وگو"
        Language.TR -> "Sohbet başlat"
    }

    // MARK: - Platform support

    /** Settings: the section that reaches the platform's own team. */
    fun supportSection(l: Language): String = when (l) {
        Language.EN -> "Online support"
        Language.FA -> "پشتیبانی آنلاین"
        Language.TR -> "Canlı destek"
    }

    /** The chat's title when the team's workspace has no name. */
    fun supportTitle(l: Language): String = when (l) {
        Language.EN -> "Support"
        Language.FA -> "پشتیبانی"
        Language.TR -> "Destek"
    }

    fun supportChat(l: Language): String = when (l) {
        Language.EN -> "Chat with support"
        Language.FA -> "گفتگو با پشتیبانی"
        Language.TR -> "Destekle sohbet et"
    }

    fun supportOnline(l: Language): String = when (l) {
        Language.EN -> "Online"
        Language.FA -> "آنلاین"
        Language.TR -> "Çevrimiçi"
    }

    /** Nobody on the team now: a message still reaches them. */
    fun supportOfflineLeaveMessage(l: Language): String = when (l) {
        Language.EN -> "Offline · Leave a message"
        Language.FA -> "آفلاین · پیغام بگذارید"
        Language.TR -> "Çevrimdışı · Mesaj bırakın"
    }

    /** The chat's banner while nobody on the team is online. */
    fun supportOfflineBanner(l: Language): String = when (l) {
        Language.EN -> "Nobody is online right now. Leave a message — we'll answer right here as soon as we can."
        Language.FA -> "الان کسی آنلاین نیست. پیغام بگذارید؛ در اولین فرصت همین‌جا پاسخ می‌دهیم."
        Language.TR -> "Şu anda kimse çevrimiçi değil. Mesaj bırakın; en kısa sürede buradan yanıt vereceğiz."
    }

    /** Over the team's week, in the offline banner. */
    fun supportHoursTitle(l: Language): String = when (l) {
        Language.EN -> "Hours"
        Language.FA -> "ساعات پاسخگویی"
        Language.TR -> "Çalışma saatleri"
    }

    /** A day of the team's week, by the key `/status` files it under (`sat`…`fri`). */
    fun supportWeekday(l: Language, key: String): String = when (key) {
        "sat" -> when (l) {
            Language.EN -> "Saturday"
            Language.FA -> "شنبه"
            Language.TR -> "Cumartesi"
        }
        "sun" -> when (l) {
            Language.EN -> "Sunday"
            Language.FA -> "یکشنبه"
            Language.TR -> "Pazar"
        }
        "mon" -> when (l) {
            Language.EN -> "Monday"
            Language.FA -> "دوشنبه"
            Language.TR -> "Pazartesi"
        }
        "tue" -> when (l) {
            Language.EN -> "Tuesday"
            Language.FA -> "سه‌شنبه"
            Language.TR -> "Salı"
        }
        "wed" -> when (l) {
            Language.EN -> "Wednesday"
            Language.FA -> "چهارشنبه"
            Language.TR -> "Çarşamba"
        }
        "thu" -> when (l) {
            Language.EN -> "Thursday"
            Language.FA -> "پنجشنبه"
            Language.TR -> "Perşembe"
        }
        else -> when (l) {
            Language.EN -> "Friday"
            Language.FA -> "جمعه"
            Language.TR -> "Cuma"
        }
    }

    /** Several days in a row with the same hours: "Saturday–Wednesday". */
    fun supportDayRange(l: Language, first: String, last: String): String = when (l) {
        Language.EN -> "$first–$last"
        Language.FA -> "$first تا $last"
        Language.TR -> "$first–$last"
    }

    /** One opening: "9:00–17:00". */
    fun supportInterval(l: Language, from: String, to: String): String = when (l) {
        Language.EN -> "$from–$to"
        Language.FA -> "$from تا $to"
        Language.TR -> "$from–$to"
    }

    /** A line of the week: the days, then their hours. */
    fun supportHoursLine(l: Language, days: String, times: String): String = when (l) {
        Language.EN -> "$days: $times"
        Language.FA -> "$days $times"
        Language.TR -> "$days: $times"
    }

    fun supportClosedDays(l: Language, days: String): String = when (l) {
        Language.EN -> "$days: closed"
        Language.FA -> "$days تعطیل"
        Language.TR -> "$days: kapalı"
    }

    /** Under the week, when the team keeps another clock than this phone's. */
    fun supportTimeZone(l: Language, zone: String): String = when (l) {
        Language.EN -> "Time zone: $zone"
        Language.FA -> "منطقهٔ زمانی: $zone"
        Language.TR -> "Saat dilimi: $zone"
    }

    /**
     * When the hours open again. [day] is "tomorrow", a weekday or a date,
     * and null for later today.
     */
    fun supportNextOpen(l: Language, day: String?, time: String): String = when (l) {
        Language.EN -> if (day == null) "We'll be back at $time" else "We'll be back $day at $time"
        Language.FA -> if (day == null) "از ساعت $time پاسخگو هستیم" else "از $day ساعت $time پاسخگو هستیم"
        Language.TR -> if (day == null) {
            "Saat $time itibarıyla yanıt veriyoruz"
        } else {
            "${day.replaceFirstChar { it.titlecase(java.util.Locale.forLanguageTag("tr")) }} saat $time itibarıyla yanıt veriyoruz"
        }
    }

    /** Before each conversation after the first, with the day it began. */
    fun supportNewConversation(l: Language, date: String?): String {
        val label = when (l) {
            Language.EN -> "New conversation"
            Language.FA -> "گفتگوی تازه"
            Language.TR -> "Yeni görüşme"
        }
        return if (date.isNullOrBlank()) label else "$label · $date"
    }

    /** An agent was assigned, or the conversation transferred to them. */
    fun supportJoined(l: Language, name: String?): String {
        val who = name?.takeIf { it.isNotBlank() } ?: supportTeam(l)
        return when (l) {
            Language.EN -> "$who joined the conversation"
            Language.FA -> "$who به گفتگو پیوست"
            Language.TR -> "$who görüşmeye katıldı"
        }
    }

    /** Who joined, when the join names nobody. */
    fun supportTeam(l: Language): String = when (l) {
        Language.EN -> "Support team"
        Language.FA -> "تیم پشتیبانی"
        Language.TR -> "Destek ekibi"
    }

    /** The line under an ended conversation, by its status. */
    fun supportEnded(l: Language, status: String): String = if (status == "closed") {
        when (l) {
            Language.EN -> "This conversation was closed"
            Language.FA -> "این گفتگو بسته شد"
            Language.TR -> "Bu görüşme kapatıldı"
        }
    } else {
        when (l) {
            Language.EN -> "This conversation was resolved"
            Language.FA -> "این گفتگو حل شد"
            Language.TR -> "Bu görüşme çözüldü"
        }
    }

    // Who is asking — the card at the top of a platform-support conversation
    // in the support team's inbox (docs/PLATFORM_SUPPORT.md).

    fun requesterTitle(l: Language): String = when (l) {
        Language.EN -> "Who is asking"
        Language.FA -> "مشخصات درخواست‌کننده"
        Language.TR -> "Talep eden"
    }

    fun requesterTeamOnly(l: Language): String = when (l) {
        Language.EN -> "Only your team sees this"
        Language.FA -> "فقط تیم شما این را می‌بیند"
        Language.TR -> "Bunu yalnızca ekibiniz görür"
    }

    fun requesterMemberSince(l: Language, date: String): String = when (l) {
        Language.EN -> "Member since $date"
        Language.FA -> "عضو از $date"
        Language.TR -> "$date tarihinden beri üye"
    }

    fun requesterVia(l: Language, app: String): String = when (l) {
        Language.EN -> "Wrote from $app"
        Language.FA -> "از $app نوشته"
        Language.TR -> "$app üzerinden yazdı"
    }

    fun requesterFrom(l: Language, workspace: String): String = when (l) {
        Language.EN -> "From $workspace"
        Language.FA -> "از $workspace"
        Language.TR -> "$workspace çalışma alanından"
    }

    fun requesterWorkspaces(l: Language, count: Int): String = when (l) {
        Language.EN -> if (count == 1) "1 workspace" else "$count workspaces"
        Language.FA -> "${Format.number(count, l)} ورک‌اسپیس"
        Language.TR -> "$count çalışma alanı"
    }

    fun requesterMore(l: Language, count: Int): String = when (l) {
        Language.EN -> "and $count more"
        Language.FA -> "و ${Format.number(count, l)} مورد دیگر"
        Language.TR -> "ve $count tane daha"
    }

    fun requesterNoPlan(l: Language): String = when (l) {
        Language.EN -> "No plan"
        Language.FA -> "بدون پلن"
        Language.TR -> "Plan yok"
    }

    /** A member's role in their workspace; an unknown one as the server named it. */
    fun requesterRole(l: Language, role: String): String = when (role) {
        "owner" -> when (l) {
            Language.EN -> "Owner"
            Language.FA -> "مالک"
            Language.TR -> "Sahip"
        }
        "admin" -> when (l) {
            Language.EN -> "Admin"
            Language.FA -> "مدیر"
            Language.TR -> "Yönetici"
        }
        "agent" -> when (l) {
            Language.EN -> "Operator"
            Language.FA -> "اپراتور"
            Language.TR -> "Operatör"
        }
        else -> role
    }

    /** A subscription's state in a word; an unknown one as the server named it. */
    fun requesterPlanStatus(l: Language, status: String): String = when (status) {
        "active" -> when (l) {
            Language.EN -> "Active"
            Language.FA -> "فعال"
            Language.TR -> "Aktif"
        }
        "trialing" -> when (l) {
            Language.EN -> "Trial"
            Language.FA -> "آزمایشی"
            Language.TR -> "Deneme"
        }
        "past_due" -> when (l) {
            Language.EN -> "Past due"
            Language.FA -> "معوق"
            Language.TR -> "Gecikmiş"
        }
        "canceled" -> when (l) {
            Language.EN -> "Canceled"
            Language.FA -> "لغوشده"
            Language.TR -> "İptal edildi"
        }
        else -> status
    }

    fun requesterRenews(l: Language, date: String): String = when (l) {
        Language.EN -> "Renews $date"
        Language.FA -> "تمدید $date"
        Language.TR -> "Yenileme $date"
    }

    fun requesterEnds(l: Language, date: String): String = when (l) {
        Language.EN -> "Ends $date"
        Language.FA -> "پایان $date"
        Language.TR -> "Bitiş $date"
    }

    fun requesterTrialEnds(l: Language, date: String): String = when (l) {
        Language.EN -> "Trial ends $date"
        Language.FA -> "پایان دورهٔ آزمایشی $date"
        Language.TR -> "Deneme bitişi $date"
    }

    fun requesterOperators(l: Language): String = when (l) {
        Language.EN -> "Operators"
        Language.FA -> "اپراتورها"
        Language.TR -> "Operatörler"
    }

    fun requesterConversations(l: Language): String = when (l) {
        Language.EN -> "Conversations this month"
        Language.FA -> "گفتگوهای این ماه"
        Language.TR -> "Bu ayki görüşmeler"
    }

    fun requesterVisitors(l: Language): String = when (l) {
        Language.EN -> "Visitors this month"
        Language.FA -> "بازدیدکنندگان این ماه"
        Language.TR -> "Bu ayki ziyaretçiler"
    }

    fun requesterContacts(l: Language): String = when (l) {
        Language.EN -> "Contacts"
        Language.FA -> "مخاطبان"
        Language.TR -> "Kişiler"
    }

    fun requesterAiMonthlyCredit(l: Language): String = when (l) {
        Language.EN -> "Monthly AI credit"
        Language.FA -> "اعتبار ماهانه‌ی هوش مصنوعی"
        Language.TR -> "Aylık yapay zekâ kredisi"
    }

    fun requesterMessages(l: Language): String = when (l) {
        Language.EN -> "Messages this month"
        Language.FA -> "پیام‌های این ماه"
        Language.TR -> "Bu ayki mesajlar"
    }

    fun requesterStorage(l: Language): String = when (l) {
        Language.EN -> "Storage"
        Language.FA -> "فضای ذخیره‌سازی"
        Language.TR -> "Depolama"
    }

    fun requesterAsOf(l: Language, date: String): String = when (l) {
        Language.EN -> "As of $date"
        Language.FA -> "در تاریخ $date"
        Language.TR -> "$date itibarıyla"
    }

    /** The screen of conversations that ended, and the chat's button to it. */
    fun supportClosedTitle(l: Language): String = when (l) {
        Language.EN -> "Closed conversations"
        Language.FA -> "گفتگوهای بسته‌شده"
        Language.TR -> "Kapanan görüşmeler"
    }

    /** The chat bar's button to the closed conversations, in a word. */
    fun supportClosedAction(l: Language): String = when (l) {
        Language.EN -> "Closed"
        Language.FA -> "بسته‌شده‌ها"
        Language.TR -> "Kapananlar"
    }

    fun supportClosedEmpty(l: Language): String = when (l) {
        Language.EN -> "No closed conversations yet"
        Language.FA -> "هنوز گفتگوی بسته‌شده‌ای ندارید"
        Language.TR -> "Henüz kapanan görüşme yok"
    }

    /** How a conversation ended, in a word: a closed conversation's row. */
    fun supportStatusWord(l: Language, status: String): String = if (status == "closed") {
        when (l) {
            Language.EN -> "Closed"
            Language.FA -> "بسته شد"
            Language.TR -> "Kapatıldı"
        }
    } else {
        when (l) {
            Language.EN -> "Resolved"
            Language.FA -> "حل شد"
            Language.TR -> "Çözüldü"
        }
    }

    /** A closed conversation's row, while it waits for its stars. */
    fun supportRateAction(l: Language): String = when (l) {
        Language.EN -> "Rate"
        Language.FA -> "امتیاز دهید"
        Language.TR -> "Değerlendir"
    }

    /** A closed conversation with nothing to name it by. */
    fun supportConversationUntitled(l: Language): String = when (l) {
        Language.EN -> "Conversation with support"
        Language.FA -> "گفتگو با پشتیبانی"
        Language.TR -> "Destekle görüşme"
    }

    /** Under an ended conversation, in place of the composer. */
    fun supportEndedPanelBody(l: Language): String = when (l) {
        Language.EN -> "It can't be continued. Need more help? Start a new conversation."
        Language.FA -> "ادامهٔ این گفتگو ممکن نیست. اگر باز هم کمک لازم دارید، گفتگوی جدیدی شروع کنید."
        Language.TR -> "Bu görüşme sürdürülemez. Yardıma mı ihtiyacınız var? Yeni bir görüşme başlatın."
    }

    fun supportStartNew(l: Language): String = when (l) {
        Language.EN -> "Start a new conversation"
        Language.FA -> "شروع گفتگوی جدید"
        Language.TR -> "Yeni görüşme başlat"
    }

    /** The team ended the conversation while a message was on its way to it. */
    fun supportConversationEnded(l: Language): String = when (l) {
        Language.EN -> "This conversation has ended, so your message wasn't sent. Start a new conversation to send it."
        Language.FA -> "این گفتگو بسته شده و پیام شما ارسال نشد. برای ارسال، گفتگوی جدیدی شروع کنید."
        Language.TR -> "Bu görüşme sona erdi, mesajınız gönderilmedi. Göndermek için yeni bir görüşme başlatın."
    }

    fun supportRateTitle(l: Language): String = when (l) {
        Language.EN -> "Rate this conversation"
        Language.FA -> "به این گفتگو امتیاز دهید"
        Language.TR -> "Bu görüşmeyi değerlendirin"
    }

    /** One star's spoken label: "4 stars". */
    fun supportStars(l: Language, count: Int): String = when (l) {
        Language.EN -> if (count == 1) "1 star" else "$count stars"
        Language.FA -> "${Format.number(count, l)} ستاره"
        Language.TR -> "$count yıldız"
    }

    fun supportRateComment(l: Language): String = when (l) {
        Language.EN -> "Anything to add? (optional)"
        Language.FA -> "نظر شما (اختیاری)"
        Language.TR -> "Eklemek istedikleriniz (isteğe bağlı)"
    }

    fun supportRateSubmit(l: Language): String = when (l) {
        Language.EN -> "Submit rating"
        Language.FA -> "ثبت امتیاز"
        Language.TR -> "Puanı gönder"
    }

    fun supportYourRating(l: Language): String = when (l) {
        Language.EN -> "Your rating"
        Language.FA -> "امتیاز شما"
        Language.TR -> "Puanınız"
    }

    /** An empty chat, before the first message. */
    fun supportGreeting(l: Language): String = when (l) {
        Language.EN -> "Hi! How can we help?"
        Language.FA -> "سلام! چطور می‌توانیم کمکتان کنیم؟"
        Language.TR -> "Merhaba! Size nasıl yardımcı olabiliriz?"
    }

    fun supportNotSent(l: Language): String = when (l) {
        Language.EN -> "Not sent — tap to try again"
        Language.FA -> "ارسال نشد — برای تلاش دوباره بزنید"
        Language.TR -> "Gönderilmedi — tekrar denemek için dokunun"
    }

    /** A file over the support limit (2 MB), refused before the upload. */
    fun supportFileTooLarge(l: Language): String = when (l) {
        Language.EN -> "The file must be 2 MB or smaller"
        Language.FA -> "حجم فایل باید حداکثر ۲ مگابایت باشد"
        Language.TR -> "Dosya en fazla 2 MB olmalı"
    }

    fun supportRateLimited(l: Language): String = when (l) {
        Language.EN -> "That's a lot of messages — wait a moment."
        Language.FA -> "پیام‌ها زیاد شد؛ کمی صبر کنید."
        Language.TR -> "Çok fazla mesaj; biraz bekleyin."
    }

    fun supportUnavailable(l: Language): String = when (l) {
        Language.EN -> "Support isn't available right now."
        Language.FA -> "پشتیبانی در حال حاضر در دسترس نیست."
        Language.TR -> "Destek şu anda kullanılamıyor."
    }

    /** Before a preview the operator wrote themselves: "You: …". */
    fun youPrefix(l: Language): String = when (l) {
        Language.EN -> "You: "
        Language.FA -> "شما: "
        Language.TR -> "Sen: "
    }

    /** A colleague's role, shown only where it sets them apart (the owner, an admin). */
    fun colleagueRole(l: Language, role: String?): String? = when (role) {
        "owner" -> when (l) {
            Language.EN -> "Owner"
            Language.FA -> "مالک"
            Language.TR -> "Sahip"
        }
        "admin" -> when (l) {
            Language.EN -> "Admin"
            Language.FA -> "مدیر"
            Language.TR -> "Yönetici"
        }
        else -> null
    }

    // MARK: - Call screens (Android only: picture-in-picture, the in-app bubble, answer choices)

    /** The call screen's minimise button, and what Back does during a call: the call goes on in a small window. */
    fun callMinimise(l: Language): String = when (l) {
        Language.EN -> "Minimise call"
        Language.FA -> "کوچک کردن تماس"
        Language.TR -> "Aramayı küçült"
    }

    /** The floating call bubble inside the app, tapped to open the call again. */
    fun callReturn(l: Language): String = when (l) {
        Language.EN -> "Return to call"
        Language.FA -> "بازگشت به تماس"
        Language.TR -> "Aramaya dön"
    }

    /** The label under the green button of a ringing video call. */
    fun answerVideoShort(l: Language): String = when (l) {
        Language.EN -> "Video"
        Language.FA -> "تصویری"
        Language.TR -> "Görüntülü"
    }

    /** What that button says to a screen reader. */
    fun answerWithVideo(l: Language): String = when (l) {
        Language.EN -> "Answer with video"
        Language.FA -> "پاسخ با تصویر"
        Language.TR -> "Görüntülü yanıtla"
    }

    /** The label under the button that answers a video call with the camera off. */
    fun answerVoiceShort(l: Language): String = when (l) {
        Language.EN -> "Audio only"
        Language.FA -> "فقط صدا"
        Language.TR -> "Yalnızca ses"
    }

    /** What that button says to a screen reader. */
    fun answerWithVoiceOnly(l: Language): String = when (l) {
        Language.EN -> "Answer with audio only"
        Language.FA -> "پاسخ فقط با صدا"
        Language.TR -> "Yalnızca sesle yanıtla"
    }

    // MARK: - Availability

    /**
     * Under "show me as available". This app being open counts for automatic
     * chats (docs/operations/CHAT_ROUTING.md, "Available means") and the
     * iPhone's does not, so the two apps say it differently and the generated
     * `Str` line of this name is iOS's alone.
     */
    fun availabilityWhenUsingAppHint(l: Language): String = when (l) {
        Language.EN -> "On: visitors see you as available (only within your schedule, if you turn it on), and chats can be given to you automatically while the panel, the desktop app or the Android app is open. Off: you are invisible, and no chats are given to you automatically."
        Language.FA -> "روشن: بازدیدکنندگان شما را در دسترس می‌بینند (اگر زمان‌بندی را روشن کنید، فقط در ساعت‌های آن) و تا وقتی پنل یا اپلیکیشن دسکتاپ یا اندروید باز است، گفتگو می‌تواند خودکار به شما سپرده شود. خاموش: نامرئی هستید و هیچ گفتگویی خودکار به شما سپرده نمی‌شود."
        Language.TR -> "Açık: ziyaretçiler sizi müsait görür (programı açarsanız yalnızca program saatlerinde) ve panel, masaüstü uygulaması ya da Android uygulaması açıkken size otomatik sohbet verilebilir. Kapalı: görünmezsiniz ve size otomatik sohbet verilmez."
    }

    // MARK: - Password fields

    /** The eye at the end of a password field, while the password is hidden. */
    fun showPassword(l: Language): String = when (l) {
        Language.EN -> "Show password"
        Language.FA -> "نمایش رمز عبور"
        Language.TR -> "Şifreyi göster"
    }

    /** The same eye, while the password is shown. */
    fun hidePassword(l: Language): String = when (l) {
        Language.EN -> "Hide password"
        Language.FA -> "پنهان کردن رمز عبور"
        Language.TR -> "Şifreyi gizle"
    }

    /** The policy itself, or the way to it: at the foot of Settings and of the sign-in screen. */
    fun privacyPolicy(l: Language): String = when (l) {
        Language.EN -> "Privacy Policy"
        Language.FA -> "سیاست حفظ حریم خصوصی"
        Language.TR -> "Gizlilik Politikası"
    }

    // Asked once, before the first "Send with AI": what goes to the AI
    // service, and which one it is. The iOS app's `AIConsentStr`, word for
    // word. If the platform moves to another provider, change the name here,
    // there and in the privacy policy.

    fun aiConsentTitle(l: Language): String = when (l) {
        Language.EN -> "Send with AI?"
        Language.FA -> "ارسال با هوش مصنوعی؟"
        Language.TR -> "Yapay zekâ ile gönderilsin mi?"
    }

    fun aiConsentBody(l: Language): String = when (l) {
        Language.EN -> "To write this reply, what you typed and the recent messages of this conversation are sent to OpenAI, the third-party AI service the platform uses. The visitor receives the AI's reply. The Privacy Policy, at the foot of Settings, explains how this data is handled."
        Language.FA -> "برای نوشتن این پاسخ، آنچه نوشته‌اید و پیام‌های اخیر این گفتگو به OpenAI، سرویس هوش مصنوعی شخص ثالثی که پلتفرم از آن استفاده می‌کند، فرستاده می‌شود. بازدیدکننده پاسخ هوش مصنوعی را دریافت می‌کند. سیاست حفظ حریم خصوصی، در پایین صفحهٔ تنظیمات، توضیح می‌دهد این داده‌ها چگونه نگهداری می‌شوند."
        Language.TR -> "Bu yanıtı yazmak için yazdıklarınız ve bu konuşmanın son mesajları, platformun kullandığı üçüncü taraf yapay zekâ hizmeti OpenAI'a gönderilir. Ziyaretçi yapay zekânın yanıtını alır. Bu verilerin nasıl işlendiği, Ayarlar'ın en altındaki Gizlilik Politikası'nda açıklanır."
    }

    fun aiConsentAllow(l: Language): String = when (l) {
        Language.EN -> "Allow and send"
        Language.FA -> "اجازه می‌دهم و ارسال"
        Language.TR -> "İzin ver ve gönder"
    }
}
