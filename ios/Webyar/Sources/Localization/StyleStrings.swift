import Foundation

/// The words of the night-and-light screens: sign in, the inbox,
/// Analytics and Settings.
/// Apart from `Strings.swift` because that file generates the Android app's
/// strings, and Android has none of these screens.
enum StyleStr {
    // MARK: Sign in

    static func loginHeadline(_ l: Language) -> String {
        switch l {
        case .en: "Your support is always online,\neven when you’re not available"
        case .fa: "پشتیبانی شما همیشه آنلاین است،\nحتی وقتی شما در دسترس نیستید"
        case .tr: "Desteğiniz her zaman çevrimiçi,\nsiz müsait olmasanız bile"
        case .ar: "دعمك متصل دائمًا،\nحتى عندما لا تكون متاحًا"
        }
    }

    // MARK: Inbox

    /// The head of the inbox: how many conversations hold something unread.
    static func unreadConversations(_ l: Language, _ count: Int) -> String {
        let n = Format.number(count, language: l)
        if count == 0 {
            return switch l {
            case .en: "You’re all caught up"
            case .fa: "همه را خوانده‌اید"
            case .tr: "Hepsi okundu"
            case .ar: "قرأت كل شيء"
            }
        }
        return switch l {
        case .en: count == 1 ? "1 unread conversation" : "\(n) unread conversations"
        case .fa: "\(n) گفتگوی خوانده‌نشده"
        case .tr: "\(n) okunmamış görüşme"
        case .ar: "محادثات غير مقروءة: \(n)"
        }
    }

    // MARK: Support

    /// The team's name over the support chat. The server's is the support
    /// workspace's own name, which is in English whatever the app speaks.
    static func supportTeam(_ l: Language) -> String {
        let name = BrandStr.appName(l)
        return switch l {
        case .en: "\(name) Support"
        case .fa: "پشتیبانی \(name)"
        case .tr: "\(name) Destek"
        case .ar: "دعم \(name)"
        }
    }

    // MARK: Contacts

    /// The button that turns the contacts into a list, or into cards.
    static func contactsLook(_ l: Language, asList: Bool) -> String {
        switch l {
        case .en: asList ? "Show as a list" : "Show as cards"
        case .fa: asList ? "نمایش به شکل لیست" : "نمایش به شکل کارت"
        case .tr: asList ? "Liste olarak göster" : "Kart olarak göster"
        case .ar: asList ? "عرض كقائمة" : "عرض كبطاقات"
        }
    }

    /// After the number of them.
    static func peopleInBook(_ l: Language) -> String {
        switch l {
        case .en: "contacts"
        case .fa: "مخاطب"
        case .tr: "kişi"
        case .ar: "جهة اتصال"
        }
    }

    static func contactsShelf(_ l: Language, _ shelf: ContactsShelf) -> String {
        switch (shelf, l) {
        case (.all, .en): "All"
        case (.all, .fa): "همه"
        case (.all, .tr): "Tümü"
        case (.all, .ar): "الكل"
        case (.known, .en): "Known"
        case (.known, .fa): "شناخته‌شده"
        case (.known, .tr): "Tanınan"
        case (.known, .ar): "معروفون"
        case (.anonymous, .en): "Anonymous"
        case (.anonymous, .fa): "ناشناس"
        case (.anonymous, .tr): "Anonim"
        case (.anonymous, .ar): "مجهولون"
        }
    }

    // MARK: Visitors and the chat

    static func visitorsGone(_ l: Language) -> String {
        switch l {
        case .en: "No longer on the site"
        case .fa: "دیگر در سایت نیستند"
        case .tr: "Artık sitede değil"
        case .ar: "غادروا الموقع"
        }
    }

    static func visitorsNoPage(_ l: Language) -> String {
        switch l {
        case .en: "Page not known"
        case .fa: "صفحهٔ نامشخص"
        case .tr: "Sayfa bilinmiyor"
        case .ar: "صفحة غير معروفة"
        }
    }

    /// Before the address the visitor has open while they write.
    static func nowReading(_ l: Language) -> String {
        switch l {
        case .en: "Now reading"
        case .fa: "الان در صفحهٔ"
        case .tr: "Şu an sayfada:"
        case .ar: "يتصفح الآن"
        }
    }

    // MARK: Analytics

    /// Under the big number of visitors. `{count}` is the number of days.
    static func visitorsInDays(_ l: Language) -> String {
        switch l {
        case .en: "people visited your site in the last {count} days"
        case .fa: "نفر در {count} روز گذشته به سایت شما سر زدند"
        case .tr: "kişi son {count} günde sitenizi ziyaret etti"
        case .ar: "شخصًا زاروا موقعك خلال آخر {count} يومًا"
        }
    }

    static func moreThanBefore(_ l: Language) -> String {
        switch l {
        case .en: "{count} more than before"
        case .fa: "{count} بیشتر از دورهٔ قبل"
        case .tr: "Öncekinden {count} fazla"
        case .ar: "أكثر من السابق بنسبة {count}"
        }
    }

    static func lessThanBefore(_ l: Language) -> String {
        switch l {
        case .en: "{count} less than before"
        case .fa: "{count} کمتر از دورهٔ قبل"
        case .tr: "Öncekinden {count} az"
        case .ar: "أقل من السابق بنسبة {count}"
        }
    }

    static func sameAsBefore(_ l: Language) -> String {
        switch l {
        case .en: "Same as before"
        case .fa: "مانند دورهٔ قبل"
        case .tr: "Önceki dönemle aynı"
        case .ar: "مثل الفترة السابقة"
        }
    }

    static func busiestDay(_ l: Language) -> String {
        switch l {
        case .en: "Busiest day"
        case .fa: "پررونق‌ترین روز"
        case .tr: "En yoğun gün"
        case .ar: "أكثر الأيام نشاطًا"
        }
    }

    static func howTheyBrowse(_ l: Language) -> String {
        switch l {
        case .en: "How they browse"
        case .fa: "بازدیدکننده‌ها چگونه می‌گردند"
        case .tr: "Nasıl geziyorlar"
        case .ar: "كيف يتصفّحون"
        }
    }

    static func goDeeper(_ l: Language) -> String {
        switch l {
        case .en: "Go deeper"
        case .fa: "بیشتر ببینید"
        case .tr: "Daha fazlası"
        case .ar: "المزيد من التفاصيل"
        }
    }

    static func seeAll(_ l: Language) -> String {
        switch l {
        case .en: "See all"
        case .fa: "همه"
        case .tr: "Tümü"
        case .ar: "الكل"
        }
    }

    // MARK: Settings

    static func workspaces(_ l: Language) -> String {
        switch l {
        case .en: "Your workspaces"
        case .fa: "کسب‌وکارهای شما"
        case .tr: "Çalışma alanlarınız"
        case .ar: "مساحات عملك"
        }
    }

    static func appAndAccount(_ l: Language) -> String {
        switch l {
        case .en: "App and account"
        case .fa: "برنامه و حساب"
        case .tr: "Uygulama ve hesap"
        case .ar: "التطبيق والحساب"
        }
    }

    static func look(_ l: Language) -> String {
        switch l {
        case .en: "Look and language"
        case .fa: "ظاهر و زبان"
        case .tr: "Görünüm ve dil"
        case .ar: "المظهر واللغة"
        }
    }

    static func notificationsHint(_ l: Language) -> String {
        switch l {
        case .en: "What rings, and when"
        case .fa: "چه چیزی و کی خبرتان کند"
        case .tr: "Ne zaman haber verilsin"
        case .ar: "ما الذي ينبّهك ومتى"
        }
    }

    static func securityHint(_ l: Language) -> String {
        switch l {
        case .en: "Password and devices"
        case .fa: "رمز عبور و دستگاه‌ها"
        case .tr: "Şifre ve cihazlar"
        case .ar: "كلمة المرور والأجهزة"
        }
    }

    static func storageHint(_ l: Language) -> String {
        switch l {
        case .en: "What is kept on this phone"
        case .fa: "آنچه روی گوشی نگه داشته شده"
        case .tr: "Telefonda saklananlar"
        case .ar: "ما هو محفوظ على الهاتف"
        }
    }
}
