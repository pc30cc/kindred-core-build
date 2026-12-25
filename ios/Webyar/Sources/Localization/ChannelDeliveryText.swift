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

        func isOne(of codes: String) -> Bool { code.range(of: codes, options: .regularExpression) != nil }

        if isOne(of: "_disconnected$|^not_connected$|_401$|^(whatsapp|instagram)_190$|^x_access_withdrawn$") {
            return switch language {
            case .en: "Not delivered: the channel is disconnected"
            case .fa: "تحویل نشد: این کانال وصل نیست"
            case .tr: "İletilmedi: kanal bağlı değil"
            case .ar: "لم تُسلَّم: القناة غير متصلة"
            }
        }
        if isOne(of: "_blocked$|^(telegram|bale)_403$|^instagram_(551|1545041)$|^x_recipient_refused$") {
            return switch language {
            case .en: "Not delivered: the customer has blocked this channel"
            case .fa: "تحویل نشد: مشتری این کانال را مسدود کرده است"
            case .tr: "İletilmedi: müşteri bu kanalı engellemiş"
            case .ar: "لم تُسلَّم: حظر العميل هذه القناة"
            }
        }
        if isOne(of: "_window_closed$|^(whatsapp_)?131047$|^instagram_(2534022|2018278|2018065)$") {
            return switch language {
            case .en: "Not delivered: more than 24 hours since the customer last wrote"
            case .fa: "تحویل نشد: بیش از ۲۴ ساعت از آخرین پیام مشتری گذشته است"
            case .tr: "İletilmedi: müşterinin son mesajının üzerinden 24 saatten fazla geçti"
            case .ar: "لم تُسلَّم: مرّ أكثر من 24 ساعة على آخر رسالة من العميل"
            }
        }
        if isOne(of: "_file$|^(whatsapp_)?13105[123]$|file_not_accepted$") {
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
