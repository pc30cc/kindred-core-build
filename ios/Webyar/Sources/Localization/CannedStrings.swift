import Foundation

/// What the composer says about a saved reply's placeholders. The Android
/// app's `StrAndroid.unresolvedPlaceholder`, and the web's
/// `inbox.unresolvedPlaceholder*`.
enum CannedStr {
    /// A message that still holds a placeholder was not sent.
    static func unresolvedPlaceholder(_ l: Language, _ placeholders: [String]) -> String {
        // Isolated: the names are Latin, and in a right-to-left sentence their
        // braces would otherwise end up on the wrong side.
        let names = placeholders.map { "\u{2066}\($0)\u{2069}" }.joined(separator: " ")
        return switch l {
        case .en: "This reply still has a placeholder: \(names). Edit or remove it before sending."
        case .fa: "این پاسخ هنوز متغیری جایگزین‌نشده دارد: \(names). پیش از ارسال آن را ویرایش یا حذف کنید."
        case .tr: "Bu yanıtta hâlâ doldurulmamış bir değişken var: \(names). Göndermeden önce düzenleyin veya kaldırın."
        case .ar: "لا يزال في هذا الرد متغيّر لم يُملأ: \(names). عدّله أو احذفه قبل الإرسال."
        }
    }
}
