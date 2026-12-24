import Foundation

/// What stands under a reply the customer's channel (Telegram, Bale, WhatsApp,
/// Instagram, X) did not take.
///
/// The app's half of `shared/channels/deliveryFailure.ts`: the server leaves
/// the outcome in the message's metadata, and the codes mean the same on every
/// screen. The words are the panel's (`inbox.notDelivered`).
enum ChannelDelivery {

    /// `nil` for a reply that is not marked as failed, one on its way included.
    static func failureText(_ meta: [String: JSONValue]?, language: Language) -> String? {
        guard meta?["channel_delivery"]?.stringValue == "failed" else { return nil }
        let code = meta?["channel_delivery_error"]?.stringValue ?? ""

        if code.hasSuffix("_disconnected") || code.hasSuffix("_401") {
            return switch language {
            case .en: "Not delivered: the channel is disconnected"
            case .fa: "تحویل نشد: این کانال وصل نیست"
            case .tr: "İletilmedi: kanal bağlı değil"
            case .ar: "لم تُسلَّم: القناة غير متصلة"
            }
        }
        if code.hasSuffix("_blocked") || code == "telegram_403" || code == "bale_403" {
            return switch language {
            case .en: "Not delivered: the customer has blocked this channel"
            case .fa: "تحویل نشد: مشتری این کانال را مسدود کرده است"
            case .tr: "İletilmedi: müşteri bu kanalı engellemiş"
            case .ar: "لم تُسلَّم: حظر العميل هذه القناة"
            }
        }
        if code.hasSuffix("_window_closed") || code == "131047" {
            return switch language {
            case .en: "Not delivered: more than 24 hours since the customer last wrote"
            case .fa: "تحویل نشد: بیش از ۲۴ ساعت از آخرین پیام مشتری گذشته است"
            case .tr: "İletilmedi: müşterinin son mesajının üzerinden 24 saatten fazla geçti"
            case .ar: "لم تُسلَّم: مرّ أكثر من 24 ساعة على آخر رسالة من العميل"
            }
        }
        if code.hasSuffix("_file") || ["131051", "131052", "131053"].contains(code) {
            return switch language {
            case .en: "The file could not be delivered"
            case .fa: "فایل به مشتری تحویل نشد"
            case .tr: "Dosya müşteriye iletilemedi"
            case .ar: "تعذّر تسليم الملف"
            }
        }
        return switch language {
        case .en: "Not delivered to the customer"
        case .fa: "به مشتری تحویل نشد"
        case .tr: "Müşteriye iletilmedi"
        case .ar: "لم تُسلَّم إلى العميل"
        }
    }
}
