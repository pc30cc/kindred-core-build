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
                Text(words(for: error))
            }
    }

    /// By its status, never in the server's words: a plan's limit is written
    /// there for the web panel, where it can be changed.
    private func words(for error: APIError) -> String {
        guard case .server(let status, _) = error else { return error.text(language) }
        return APIError.server(status: status, message: nil).text(language)
    }
}
