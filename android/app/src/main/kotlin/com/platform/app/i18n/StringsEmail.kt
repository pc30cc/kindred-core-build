package com.platform.app.i18n

/**
 * The mailbox's words — its folders, its composer, its trail.
 *
 * A file of their own because there are enough of them to be a screen's
 * vocabulary, and because none of them is used anywhere else.
 */
object StrEmail {
    fun folderInbox(l: Language): String = when (l) {
        Language.EN -> "Inbox"
        Language.FA -> "صندوق"
        Language.TR -> "Gelen kutusu"
    }

    fun folderUnread(l: Language): String = when (l) {
        Language.EN -> "Unread"
        Language.FA -> "خوانده‌نشده"
        Language.TR -> "Okunmamış"
    }

    fun folderStarred(l: Language): String = when (l) {
        Language.EN -> "Starred"
        Language.FA -> "ستاره‌دار"
        Language.TR -> "Yıldızlı"
    }

    /** The filter that shows everything in the folder on screen. */
    fun filterAll(l: Language): String = when (l) {
        Language.EN -> "All"
        Language.FA -> "همه"
        Language.TR -> "Tümü"
    }

    /**
     * A mailbox folder by its id (`inbox`, `sent`, …), for the menu and the
     * title. Null for a label, which the mailbox names itself.
     */
    fun folderName(l: Language, id: String): String? = when (id) {
        "inbox" -> when (l) {
            Language.EN -> "Inbox"
            Language.FA -> "صندوق ورودی"
            Language.TR -> "Gelen kutusu"
        }
        "starred" -> folderStarred(l)
        "important" -> when (l) {
            Language.EN -> "Important"
            Language.FA -> "مهم"
            Language.TR -> "Önemli"
        }
        "sent" -> when (l) {
            Language.EN -> "Sent"
            Language.FA -> "ارسال‌شده"
            Language.TR -> "Gönderilmiş"
        }
        "drafts" -> when (l) {
            Language.EN -> "Drafts"
            Language.FA -> "پیش‌نویس‌ها"
            Language.TR -> "Taslaklar"
        }
        "all" -> when (l) {
            Language.EN -> "All mail"
            Language.FA -> "همهٔ نامه‌ها"
            Language.TR -> "Tüm postalar"
        }
        "spam" -> when (l) {
            Language.EN -> "Spam"
            Language.FA -> "هرزنامه"
            Language.TR -> "Spam"
        }
        "trash" -> when (l) {
            Language.EN -> "Trash"
            Language.FA -> "سطل زباله"
            Language.TR -> "Çöp kutusu"
        }
        else -> null
    }

    /** The menu of a mailbox's folders, and the button that opens it. */
    fun folders(l: Language): String = when (l) {
        Language.EN -> "Folders"
        Language.FA -> "پوشه‌ها"
        Language.TR -> "Klasörler"
    }

    fun labels(l: Language): String = when (l) {
        Language.EN -> "Labels"
        Language.FA -> "برچسب‌ها"
        Language.TR -> "Etiketler"
    }

    fun mailboxes(l: Language): String = when (l) {
        Language.EN -> "Mailboxes"
        Language.FA -> "صندوق‌های ایمیل"
        Language.TR -> "Posta kutuları"
    }

    /** A folder other than the inbox with nothing in it. */
    fun folderEmpty(l: Language): String = when (l) {
        Language.EN -> "Nothing in this folder"
        Language.FA -> "این پوشه خالی است"
        Language.TR -> "Bu klasör boş"
    }

    /** Under the loader while a mailbox's list is on its way. */
    fun loadingMail(l: Language): String = when (l) {
        Language.EN -> "Loading mail…"
        Language.FA -> "در حال دریافت ایمیل‌ها…"
        Language.TR -> "E-postalar yükleniyor…"
    }

    /** Under the loader while a mail opens. */
    fun openingMail(l: Language): String = when (l) {
        Language.EN -> "Opening the email…"
        Language.FA -> "در حال باز کردن ایمیل…"
        Language.TR -> "E-posta açılıyor…"
    }

    /** The page of a mail that could not be drawn. */
    fun pageFailed(l: Language): String = when (l) {
        Language.EN -> "This email could not be shown"
        Language.FA -> "این ایمیل نمایش داده نشد"
        Language.TR -> "Bu e-posta gösterilemedi"
    }

    /** While a file of a mail downloads to be opened. */
    fun downloadingFile(l: Language): String = when (l) {
        Language.EN -> "Downloading the file…"
        Language.FA -> "در حال دریافت فایل…"
        Language.TR -> "Dosya indiriliyor…"
    }

    /** A message not sent yet, in the Drafts folder. */
    fun draft(l: Language): String = when (l) {
        Language.EN -> "Draft"
        Language.FA -> "پیش‌نویس"
        Language.TR -> "Taslak"
    }

    fun compose(l: Language): String = when (l) {
        Language.EN -> "Compose"
        Language.FA -> "نوشتن"
        Language.TR -> "Yeni e-posta"
    }

    fun newMessage(l: Language): String = when (l) {
        Language.EN -> "New message"
        Language.FA -> "ایمیل جدید"
        Language.TR -> "Yeni ileti"
    }

    fun markRead(l: Language): String = when (l) {
        Language.EN -> "Mark as read"
        Language.FA -> "علامت خوانده‌شده"
        Language.TR -> "Okundu olarak işaretle"
    }

    fun markUnread(l: Language): String = when (l) {
        Language.EN -> "Mark as unread"
        Language.FA -> "علامت خوانده‌نشده"
        Language.TR -> "Okunmadı olarak işaretle"
    }

    fun star(l: Language): String = when (l) {
        Language.EN -> "Star"
        Language.FA -> "ستاره زدن"
        Language.TR -> "Yıldızla"
    }

    fun unstar(l: Language): String = when (l) {
        Language.EN -> "Remove star"
        Language.FA -> "برداشتن ستاره"
        Language.TR -> "Yıldızı kaldır"
    }

    fun reply(l: Language): String = when (l) {
        Language.EN -> "Reply"
        Language.FA -> "پاسخ"
        Language.TR -> "Yanıtla"
    }

    fun replyAll(l: Language): String = when (l) {
        Language.EN -> "Reply all"
        Language.FA -> "پاسخ به همه"
        Language.TR -> "Tümünü yanıtla"
    }

    fun forward(l: Language): String = when (l) {
        Language.EN -> "Forward"
        Language.FA -> "ارسال به دیگری"
        Language.TR -> "İlet"
    }

    fun to(l: Language): String = when (l) {
        Language.EN -> "To"
        Language.FA -> "به"
        Language.TR -> "Kime"
    }

    fun cc(l: Language): String = "Cc"

    fun bcc(l: Language): String = "Bcc"

    fun ccBcc(l: Language): String = when (l) {
        Language.EN -> "Cc / Bcc"
        Language.FA -> "رونوشت (Cc / Bcc)"
        Language.TR -> "Bilgi (Cc / Bcc)"
    }

    fun subject(l: Language): String = when (l) {
        Language.EN -> "Subject"
        Language.FA -> "موضوع"
        Language.TR -> "Konu"
    }

    fun body(l: Language): String = when (l) {
        Language.EN -> "Write your message"
        Language.FA -> "متن ایمیل را بنویسید"
        Language.TR -> "İletinizi yazın"
    }

    fun addressesHint(l: Language): String = when (l) {
        Language.EN -> "Separate addresses with a comma"
        Language.FA -> "نشانی‌ها را با ویرگول جدا کنید"
        Language.TR -> "Adresleri virgülle ayırın"
    }

    /**
     * [bad] is what the operator typed, isolated: at the end of a Persian
     * line a trailing `.` or `@` — the very typo being reported — is laid out
     * on the far side of the address, so «ali@gmail.» reads back as
     * «.ali@gmail». Inside an isolate it keeps its place.
     */
    fun invalidAddresses(l: Language, bad: String): String {
        val isolated = "\u2068$bad\u2069"
        return when (l) {
            Language.EN -> "Not an email address: $isolated"
            Language.FA -> "نشانی ایمیل معتبر نیست: $isolated"
            Language.TR -> "Geçerli bir e-posta adresi değil: $isolated"
        }
    }

    fun needsRecipient(l: Language): String = when (l) {
        Language.EN -> "Add at least one recipient"
        Language.FA -> "دست‌کم یک گیرنده وارد کنید"
        Language.TR -> "En az bir alıcı ekleyin"
    }

    fun needsSubject(l: Language): String = when (l) {
        Language.EN -> "Add a subject"
        Language.FA -> "موضوع را وارد کنید"
        Language.TR -> "Bir konu ekleyin"
    }

    fun addAttachment(l: Language): String = when (l) {
        Language.EN -> "Attach a file"
        Language.FA -> "افزودن پیوست"
        Language.TR -> "Dosya ekle"
    }

    fun removeAttachment(l: Language): String = when (l) {
        Language.EN -> "Remove attachment"
        Language.FA -> "حذف پیوست"
        Language.TR -> "Eki kaldır"
    }

    fun uploading(l: Language): String = when (l) {
        Language.EN -> "Uploading…"
        Language.FA -> "در حال بارگذاری…"
        Language.TR -> "Yükleniyor…"
    }

    fun uploadFailed(l: Language): String = when (l) {
        Language.EN -> "The file could not be attached"
        Language.FA -> "پیوست بارگذاری نشد"
        Language.TR -> "Dosya eklenemedi"
    }

    fun openFailed(l: Language): String = when (l) {
        Language.EN -> "No app on this phone can open this file"
        Language.FA -> "برنامه‌ای برای باز کردن این فایل روی گوشی نیست"
        Language.TR -> "Bu telefonda dosyayı açabilecek bir uygulama yok"
    }

    fun downloadFailed(l: Language): String = when (l) {
        Language.EN -> "The attachment could not be downloaded"
        Language.FA -> "پیوست دریافت نشد"
        Language.TR -> "Ek indirilemedi"
    }

    fun sent(l: Language): String = when (l) {
        Language.EN -> "Sent"
        Language.FA -> "ارسال شد"
        Language.TR -> "Gönderildi"
    }

    fun showQuoted(l: Language): String = when (l) {
        Language.EN -> "Show quoted text"
        Language.FA -> "نمایش متن نقل‌قول"
        Language.TR -> "Alıntıyı göster"
    }

    fun hideQuoted(l: Language): String = when (l) {
        Language.EN -> "Hide quoted text"
        Language.FA -> "پنهان کردن متن نقل‌قول"
        Language.TR -> "Alıntıyı gizle"
    }

    fun toLine(l: Language, who: String): String = when (l) {
        Language.EN -> "to $who"
        Language.FA -> "به $who"
        Language.TR -> "kime: $who"
    }

    fun me(l: Language): String = when (l) {
        Language.EN -> "me"
        Language.FA -> "من"
        Language.TR -> "ben"
    }

    fun messagesCount(l: Language, count: Int): String = when (l) {
        Language.EN -> if (count == 1) "1 message" else "$count messages"
        Language.FA -> "${Format.number(count, l)} پیام"
        Language.TR -> "$count ileti"
    }

    /** A reply in the trail that never reached anyone. */
    fun notDelivered(l: Language): String = when (l) {
        Language.EN -> "Not delivered"
        Language.FA -> "تحویل نشد"
        Language.TR -> "Teslim edilmedi"
    }

    /** The heading over the folded trail: "Earlier messages (3)". */
    fun earlierMessages(l: Language, count: Int): String = when (l) {
        Language.EN -> "Earlier messages ($count)"
        Language.FA -> "پیام‌های قبلی (${Format.number(count, l)})"
        Language.TR -> "Önceki iletiler ($count)"
    }

    fun forwardedHeader(l: Language): String = when (l) {
        Language.EN -> "---------- Forwarded message ----------"
        Language.FA -> "---------- پیام ارسال‌شده ----------"
        Language.TR -> "---------- İletilen ileti ----------"
    }

    fun from(l: Language): String = when (l) {
        Language.EN -> "From"
        Language.FA -> "از"
        Language.TR -> "Kimden"
    }

    fun date(l: Language): String = when (l) {
        Language.EN -> "Date"
        Language.FA -> "تاریخ"
        Language.TR -> "Tarih"
    }

    fun discardDraft(l: Language): String = when (l) {
        Language.EN -> "Discard this draft?"
        Language.FA -> "این پیش‌نویس دور ریخته شود؟"
        Language.TR -> "Bu taslak silinsin mi?"
    }

    fun discard(l: Language): String = when (l) {
        Language.EN -> "Discard"
        Language.FA -> "دور ریختن"
        Language.TR -> "Sil"
    }

    fun keepEditing(l: Language): String = when (l) {
        Language.EN -> "Keep editing"
        Language.FA -> "ادامهٔ نوشتن"
        Language.TR -> "Düzenlemeye devam et"
    }

    fun endOfList(l: Language): String = when (l) {
        Language.EN -> "That's everything"
        Language.FA -> "همه همین بود"
        Language.TR -> "Hepsi bu kadar"
    }
}
