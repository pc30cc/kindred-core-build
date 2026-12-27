import SwiftUI
import Observation

// The internal inbox: operators talking to each other, not to visitors.
//
// The console keeps it inside the Inbox under "Internal inbox", and so does
// this — it is reached from the same switcher. It is a different shape from a
// conversation though: no contact, no queue, no status, just a colleague and a
// thread with them, which is why it is its own screen rather than another
// filter over the same list.

struct ColleaguesView: View {
    @Environment(AppState.self) private var appState
    @Environment(\.locale) private var locale
    @State private var model = ColleaguesViewModel()
    @State private var isSearching = false

    private var language: Language { appState.language }
    private var workspaceID: String? { appState.selectedWorkspace?.id }

    var body: some View {
        @Bindable var model = model

        content
            .navigationTitle(Str.colleagues(language))
            .pageBar(Str.colleagues(language), icon: "person.2.fill")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        // Toggles: the magnifier is the only way in and the only way out,
                        // so a second tap has to close what the first opened.
                        isSearching.toggle()
                    } label: {
                        Image(systemName: "magnifyingglass").barBubble(isLit: isSearching)
                    }
                    .accessibilityLabel(Str.search(language))
                }
                .withoutGlass()
            }
            .refreshable { await model.refresh(workspaceID: workspaceID) }
            .task(id: workspaceID) {
                await model.load(workspaceID: workspaceID, appState: appState)
            }
            // Live: team events read the list again; a slow poll covers the rest.
            .task(id: workspaceID) {
                await model.listen(workspaceID: workspaceID)
            }
    }

    @ViewBuilder
    private var content: some View {
        @Bindable var model = model

        SearchableList(
            text: $model.searchText,
            prompt: Str.search(language),
            resetToken: workspaceID ?? "-",
            isSearching: $isSearching
        ) {
            switch model.state {
            case .loading:
                ForEach(0..<8, id: \.self) { _ in
                    ContactRowSkeleton()
                }

            case .failed:
                ErrorStateView(
                    title: Str.offlineTitle(language),
                    message: Str.offlineBody(language),
                    retryTitle: Str.retry(language),
                    onRetry: { Task { await model.load(workspaceID: workspaceID, appState: appState) } }
                )
                .listRowInsets(EdgeInsets())
                .listRowSeparator(.hidden)

            case .loaded:
                if model.visible.isEmpty {
                    EmptyStateView(
                        systemImage: model.searchText.isEmpty ? "person.2" : "magnifyingglass",
                        title: model.searchText.isEmpty
                            ? Str.colleaguesEmptyTitle(language)
                            : Str.noResults(language),
                        message: model.searchText.isEmpty ? Str.colleaguesEmptyBody(language) : ""
                    )
                    .listRowInsets(EdgeInsets())
                    .listRowSeparator(.hidden)
                } else {
                    ForEach(Array(model.visible.enumerated()), id: \.element.id) { index, colleague in
                        NavigationLink(value: colleague) {
                            ColleagueRow(colleague: colleague, language: language, locale: locale)
                        }
                        .id(colleague.id)
                    }
                }
            }
        }
    }

}

struct ColleagueRow: View {
    let colleague: Colleague
    let language: Language
    let locale: Locale

    private var unread: Int { colleague.unread ?? 0 }

    var body: some View {
        HStack(spacing: Theme.Space.md) {
            Avatar(
                name: colleague.displayName,
                imageURL: colleague.avatarURL,
                size: Theme.Size.avatarSmall,
                subject: .member
            )

            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: Theme.Space.xs) {
                    Text(colleague.displayName)
                        .font(Theme.Typo.rowTitle)
                        .foregroundStyle(Theme.Palette.label)
                        .lineLimit(1)

                    Spacer(minLength: Theme.Space.xs)

                    if let at = colleague.lastMessage?.createdAt {
                        Text(Format.listTimestamp(at, locale: locale))
                            .font(Theme.Typo.meta)
                            .foregroundStyle(Theme.Palette.labelTertiary)
                    }
                }

                HStack(spacing: Theme.Space.xs) {
                    if let call = colleague.lastMessage?.call {
                        // A call's line by its icon and title, never its
                        // body (the older apps' 📞 / 📹).
                        TeamCallLogPreview(
                            call: call,
                            viewerIsCaller: TeamCallLog.viewerIsCaller(call, peerID: colleague.userId),
                            language: language
                        )
                    } else {
                        Text(preview)
                            .font(Theme.Typo.rowSubtitle)
                            .foregroundStyle(Theme.Palette.labelSecondary)
                            .lineLimit(1)
                    }

                    Spacer(minLength: Theme.Space.xs)

                    if unread > 0 {
                        Text(Format.number(unread, language: language))
                            .font(Theme.Typo.metaEmphasis)
                            .foregroundStyle(InboxRowStyle.badgeText)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 1)
                            .background(Capsule().fill(InboxRowStyle.badge))
                    }
                }
            }
        }
        .padding(.vertical, Theme.Space.xxs)
    }

    /// An attachment-only message has no body, so it is named by what it is —
    /// the same rule the conversation rows follow.
    private var preview: String {
        guard let last = colleague.lastMessage else { return "" }
        if let body = last.body, !body.trimmingCharacters(in: .whitespaces).isEmpty { return body }
        switch last.attachmentKind {
        case "image": return Str.photo(language)
        case "audio": return Str.voiceNote(language)
        case "video": return Str.videoFile(language)
        case "file": return Str.file(language)
        default: return ""
        }
    }
}
