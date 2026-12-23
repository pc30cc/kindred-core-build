import AppKit

/// Types into the message box where its cursor is: Shift+Enter's new line and a picked emoji go
/// between the words, or over the text selected, as in the web console.
///
/// SwiftUI's text field keeps its cursor to itself before macOS 15. Behind it is the window's text
/// view, which inserts as if typed: the bound draft follows, and Undo takes it back.
@MainActor
enum DraftCaret {
    /// False when the box holding `draft` does not have the keyboard; the caller then adds to the end.
    static func insert(_ text: String, into draft: String) -> Bool {
        // The emoji popover may be the key window; the box is in the one it hangs from.
        let windows = [NSApp.keyWindow, NSApp.keyWindow?.parent, NSApp.mainWindow]
        return insert(text, into: draft, of: windows.compactMap { $0?.firstResponder as? NSTextView })
    }

    static func insert(_ text: String, into draft: String, of views: [NSTextView]) -> Bool {
        // An empty box has no "in between", and matching on it could pick another empty field.
        guard !draft.isEmpty, let view = views.first(where: { $0.isEditable && $0.string == draft }) else { return false }
        view.insertText(text, replacementRange: view.selectedRange())
        return true
    }
}
