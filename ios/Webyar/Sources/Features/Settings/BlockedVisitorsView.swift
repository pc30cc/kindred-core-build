import SwiftUI

/// Who the workspace blocked, each with the way back.
struct BlockedVisitorsView: View {
    @Environment(AppState.self) private var appState

    /// Nil until the first answer.
    @State private var blocks: [VisitorBlock]?
    @State private var removing: String?
    @State private var failure: String?

    private let api: any WebyarAPI = Backend.current
    private var language: Language { appState.language }
    private var workspaceID: String? { appState.selectedWorkspace?.id }

    var body: some View {
        List {
            Section {
                if let blocks {
                    if blocks.isEmpty {
                        Text(Str.noBlockedVisitors(language)).foregroundStyle(Theme.Palette.labelSecondary)
                    }
                    ForEach(blocks) { row($0) }
                } else if failure == nil {
                    ProgressView().frame(maxWidth: .infinity)
                } else {
                    Button(Str.retry(language)) { Task { await load() } }
                }
            } header: {
                Text(Str.blockedVisitorsBody(language)).textCase(nil)
            } footer: {
                if let failure { Text(failure).foregroundStyle(Theme.Palette.danger) }
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle(Str.blockedVisitors(language))
        .navigationBarTitleDisplayMode(.inline)
        .floatingTabBarInset()
        .refreshable { await load() }
        .task(id: workspaceID) { await load() }
    }

    private func row(_ block: VisitorBlock) -> some View {
        HStack(spacing: Theme.Space.md) {
            VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                Text(block.label ?? Str.unnamedVisitor(language))
                    .font(.app(.body))
                    .foregroundStyle(Theme.Palette.label)
                    .lineLimit(1)
                let details = details(of: block)
                if !details.isEmpty {
                    Text(details)
                        .font(Theme.Typo.meta)
                        .foregroundStyle(Theme.Palette.labelSecondary)
                }
            }
            Spacer(minLength: 0)
            Button(Str.unblock(language)) { Task { await unblock(block) } }
                .buttonStyle(.borderless)
                .disabled(removing != nil)
        }
    }

    private func details(of block: VisitorBlock) -> String {
        [
            block.blockedByName,
            block.createdAt.map { $0.formatted(Date.FormatStyle(date: .abbreviated, time: .omitted, locale: language.locale)) },
            block.ipBlocked == true ? Str.blockedIpToo(language) : nil,
        ].compactMap { $0 }.joined(separator: " · ")
    }

    private func load() async {
        guard let workspaceID else { return }
        failure = nil
        do {
            blocks = try await api.visitorBlocks(workspaceID: workspaceID)
        } catch is CancellationError {
        } catch APIError.unauthorized {
            await appState.handleUnauthorized()
        } catch {
            failure = (error as? APIError)?.text(language) ?? Str.offlineBody(language)
        }
    }

    private func unblock(_ block: VisitorBlock) async {
        guard let workspaceID, removing == nil else { return }
        removing = block.id
        failure = nil
        defer { removing = nil }
        do {
            try await api.removeVisitorBlock(id: block.id, workspaceID: workspaceID)
            blocks?.removeAll { $0.id == block.id }
        } catch APIError.unauthorized {
            await appState.handleUnauthorized()
        } catch {
            failure = (error as? APIError)?.text(language) ?? Str.offlineBody(language)
        }
    }
}
