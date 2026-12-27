#if !BRAND_RESPOK
import SwiftUI

/// The page the visitor is reading while they write, above the transcript:
/// "which one do you mean?" answers itself. Only while they are on the site,
/// and only where the plan has the visitors; otherwise nothing at all.
///
/// Read when the chat opens and every fifteen seconds while it is on screen
/// and the app is in front, the same rule the Visitors tab keeps.
struct ChatNowReading: View {
    let conversation: Conversation

    @Environment(AppState.self) private var appState
    @State private var sync = SyncCoordinator.shared
    @State private var visitor: LiveVisitor?

    private var language: Language { appState.language }

    var body: some View {
        let page = VisitorPageGroup.page(visitor?.currentPage)
        // A view that is always there, so the task has something to run on.
        VStack(spacing: 0) {
            if let visitor, !page.isEmpty {
                HStack(spacing: Theme.Space.sm) {
                    PresenceDot(presence: visitor.presence, size: 10)
                    Text(StyleStr.nowReading(language))
                        .foregroundStyle(Night.quiet)
                        .layoutPriority(1)
                    Text(verbatim: "\u{2066}\(page)\u{2069}")
                        .fontWeight(.semibold)
                        .foregroundStyle(Night.accent)
                        .truncationMode(.middle)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .font(.app(.footnote))
                .lineLimit(1)
                .padding(.horizontal, Theme.Space.lg)
                .frame(minHeight: 38)
                .headCard(radius: 19, showsMark: false)
                .padding(.horizontal, Theme.screenInset)
                .padding(.vertical, Theme.Space.xs)
                .accessibilityElement(children: .combine)
                .transition(.opacity)
            }
        }
        .animation(Theme.Motion.standard, value: page)
        .task(id: sync.isForeground) {
            guard sync.isForeground, appState.visitorsVisible else { return }
            while !Task.isCancelled {
                // A read that fails says nothing: the chat is not about this.
                if let list = try? await Backend.current.liveVisitors(
                    workspaceID: conversation.workspaceId, includeOffline: false
                ) {
                    visitor = list.first { $0.conversation?.id == conversation.id }
                }
                try? await Task.sleep(for: .seconds(15))
            }
        }
    }
}
#endif
