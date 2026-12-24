import SwiftUI

extension View {
    /// Hands this thread the replies typed on its banners that did not go, and
    /// says so: when the thread opens, and when it was open already.
    ///
    /// `failure` is the thread's own, so that a message which turns out to have
    /// arrived takes the alert away with it.
    func takesUnsentReplies(
        for target: PushTarget?,
        language: Language,
        failure: Binding<APIError?>,
        take: @escaping @MainActor (UnsentReply) -> Void
    ) -> some View {
        modifier(UnsentReplies(target: target, language: language, failure: failure, take: take))
    }

    /// Says that a reply typed on a banner did not go when its thread, which
    /// says it otherwise, could not be opened. `open` tries the thread again.
    func saysUnopenedReply(
        language: Language,
        open: @escaping @MainActor (PushTarget) async -> Void
    ) -> some View {
        modifier(UnopenedReply(language: language, open: open))
    }
}

private struct UnsentReplies: ViewModifier {
    let target: PushTarget?
    let language: Language
    @Binding var failure: APIError?
    let take: @MainActor (UnsentReply) -> Void

    @State private var push = PushController.shared

    private var waiting: Bool { push.unsentReplies.contains { $0.target == target } }

    func body(content: Content) -> some View {
        content
            .onChange(of: waiting, initial: true) {
                guard waiting, let target else { return }
                // Newest first: each is put above what the composer holds.
                for reply in push.takeUnsentReplies(for: target).reversed() { take(reply) }
            }
            .alert(
                Str.sayNowFailed(language),
                isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } }),
                presenting: failure
            ) { _ in
                Button(Str.ok(language), role: .cancel) { failure = nil }
            } message: { error in
                Text(error.replyText(language))
            }
    }
}

private struct UnopenedReply: ViewModifier {
    let language: Language
    let open: @MainActor (PushTarget) async -> Void

    @State private var push = PushController.shared

    func body(content: Content) -> some View {
        content
            .alert(
                Str.sayNowFailed(language),
                isPresented: Binding(get: { push.unopenedReply != nil }, set: { if !$0 { push.dismissUnopenedReply() } }),
                presenting: push.unopenedReply
            ) { reply in
                Button(Str.pushOpen(language)) { Task { await open(reply.target) } }
                Button(Str.ok(language), role: .cancel) {}
            } message: { reply in
                // With what was typed: there is no thread on screen to tell
                // which message this is.
                Text(reply.body + "\n\n" + reply.error.replyText(language))
            }
    }
}

private extension APIError {
    /// By its status, never in the server's words: a plan's limit is written
    /// there for the web panel, where it can be changed.
    func replyText(_ language: Language) -> String {
        guard case .server(let status, _) = self else { return text(language) }
        return APIError.server(status: status, message: nil).text(language)
    }
}
