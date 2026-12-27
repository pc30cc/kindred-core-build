import Foundation

/// The words of the night-and-light screens: sign in, Analytics and Settings.
/// Apart from `Strings.swift` because that file generates the Android app's
/// strings, and Android has none of these screens.
enum StyleStr {
    // MARK: Sign in

    static func loginHeadline(_ l: Language) -> String {
        switch l {
        case .en: "Your site stays awake,\neven when you don’t"
        case .fa: "سایت شما بیدار است،\nحتی وقتی شما نیستید"
        case .tr: "Siteniz uyanık,\nsiz uyurken bile"
        case .ar: "موقعك مستيقظ،\nحتى حين تغيب"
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
