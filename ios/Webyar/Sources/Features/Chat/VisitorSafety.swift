import SwiftUI

extension View {
    /// The question before a block, and what came of it. Of its own, so the
    /// chat's long chain of modifiers does not grow by it.
    func visitorBlocking(_ actions: ConversationActionsModel, language: Language, appState: AppState) -> some View {
        modifier(VisitorBlocking(actions: actions, language: language, appState: appState))
    }
}

private struct VisitorBlocking: ViewModifier {
    @Bindable var actions: ConversationActionsModel
    let language: Language
    let appState: AppState

    func body(content: Content) -> some View {
        content
            .confirmationDialog(
                Str.blockVisitorQuestion(language),
                isPresented: $actions.confirmsBlock,
                titleVisibility: .visible
            ) {
                Button(Str.blockVisitor(language), role: .destructive) { block(withIP: false) }
                // Their address is a second choice, never the default: an
                // office or a mobile network shares one.
                Button(Str.blockWithIp(language), role: .destructive) { block(withIP: true) }
                Button(Str.cancel(language), role: .cancel) {}
            } message: {
                Text(Str.blockVisitorExplained(language) + "\n\n" + Str.blockWithIp(language) + ": " + Str.blockWithIpHint(language))
            }
            .alert(
                actions.safetyNotice ?? "",
                isPresented: Binding(get: { actions.safetyNotice != nil }, set: { if !$0 { actions.safetyNotice = nil } })
            ) {
                Button(Str.ok(language), role: .cancel) {}
            }
    }

    private func block(withIP: Bool) {
        Task { await actions.setBlocked(true, withIP: withIP, appState: appState) }
    }
}

/// Why, and in the operator's own words: what the platform's support reads.
struct ReportVisitorSheet: View {
    let model: ConversationActionsModel
    let language: Language

    @Environment(AppState.self) private var appState
    @Environment(\.dismiss) private var dismiss
    @State private var reason: ReportReason = .harassment
    @State private var note = ""
    @State private var isSending = false
    @State private var failure: String?

    /// The server takes this much.
    private static let maxNote = 1000

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker(Str.reportVisitor(language), selection: $reason) {
                        ForEach(ReportReason.allCases) { option in
                            Text(option.label(language)).tag(option)
                        }
                    }
                    .pickerStyle(.inline)
                    .labelsHidden()
                } header: {
                    Text(Str.reportVisitorExplained(language)).textCase(nil)
                }
                Section {
                    TextField(Str.reportNote(language), text: $note, axis: .vertical)
                        .lineLimit(3...8)
                        .onChange(of: note) { _, words in
                            if words.count > Self.maxNote { note = String(words.prefix(Self.maxNote)) }
                        }
                } footer: {
                    if let failure { Text(failure).foregroundStyle(Theme.Palette.danger) }
                }
            }
            .navigationTitle(Str.reportVisitor(language))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(Str.cancel(language)) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(Str.sendReport(language), action: send).disabled(isSending)
                }
            }
        }
        .interactiveDismissDisabled(isSending)
        .presentationDetents([.large])
    }

    private func send() {
        guard !isSending else { return }
        isSending = true
        failure = nil
        Task {
            failure = await model.report(reason, note: note, appState: appState)
            isSending = false
            guard failure == nil else { return }
            dismiss()
            // Said over the chat, once the sheet is out of its way.
            try? await Task.sleep(for: .milliseconds(450))
            model.safetyNotice = Str.reportSent(language)
        }
    }
}
