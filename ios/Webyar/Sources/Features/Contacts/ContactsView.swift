import SwiftUI

struct ContactsView: View {
    @Binding var path: NavigationPath

    @Environment(AppState.self) private var appState
    @Environment(\.locale) private var locale
    @State private var model = ContactsViewModel()
    @State private var isSearching = false
    /// Cards two across, or one under the other as a list.
    @AppStorage("contacts.asList") private var asList = true
    @Environment(\.dynamicTypeSize) private var textSize

    private var language: Language { appState.language }
    private var workspaceID: String? { appState.selectedWorkspace?.id }

    var body: some View {
        @Bindable var model = model

        content
            // Same chrome as the inbox: a small inline title and a magnifier
            // that brings the in-list field down.
            .navigationTitle(Str.tabContacts(language))
            .rootBar(Str.tabContacts(language), icon: AppTab.contacts.selectedIcon)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    #if !BRAND_RESPOK
                    Button {
                        Haptics.selection()
                        withAnimation(Theme.Motion.standard) { asList.toggle() }
                    } label: {
                        Image(systemName: asList ? "square.grid.2x2" : "list.bullet").barBubble()
                    }
                    .accessibilityLabel(StyleStr.contactsLook(language, asList: !asList))
                    .accessibilityIdentifier(A11y.contactsLook)
                    #endif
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
            .inboxPage()
            .floatingTabBarInset()
            .refreshable {
                await model.refresh(workspaceID: workspaceID, appState: appState)
            }
            .task(id: workspaceID) {
                model.shelf = .all
                await model.load(workspaceID: workspaceID, appState: appState)
            }
            .task(id: model.question) {
                await model.answer(workspaceID: workspaceID, appState: appState)
            }
    }

    /// Nothing narrows the list, so an empty one is an empty book.
    private var isWholeBook: Bool { model.searchText.isEmpty && model.shelf == .all }

    private var cardInsets: EdgeInsets {
        EdgeInsets(
            top: Theme.Space.xs + 2, leading: Theme.screenInset,
            bottom: Theme.Space.xs + 2, trailing: Theme.screenInset
        )
    }

    private var rowInsets: EdgeInsets {
        EdgeInsets(top: 4, leading: Theme.screenInset, bottom: 4, trailing: Theme.screenInset)
    }

    @ViewBuilder
    private var content: some View {
        // Same arrangement as the inbox: one list for every state, with search
        // inside it and the list resting just below it.
        SearchableList(
            text: $model.searchText,
            prompt: Str.search(language),
            resetToken: workspaceID ?? "-",
            isSearching: $isSearching
        ) {
            switch model.state {
            case .loading:
                ForEach(0..<10, id: \.self) { _ in
                    ContactRowSkeleton()
                        .inboxRow()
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
                #if !BRAND_RESPOK
                if !(model.visible.isEmpty && isWholeBook) {
                    ContactsHead(shelf: $model.shelf, counts: model.counts, language: language)
                        .listRowSeparator(.hidden)
                        .listRowBackground(Color.clear)
                        .listRowInsets(cardInsets)
                }
                #endif
                let shown = model.visible
                if shown.isEmpty, model.isAsking {
                    ForEach(0..<6, id: \.self) { _ in
                        ContactRowSkeleton()
                            .inboxRow()
                            .listRowInsets(cardInsets)
                    }
                } else if shown.isEmpty, !model.moreFailed, !model.hasMore {
                    EmptyStateView(
                        systemImage: isWholeBook ? "person.2" : "magnifyingglass",
                        title: isWholeBook
                            ? Str.contactsEmptyTitle(language)
                            : Str.noResults(language),
                        message: isWholeBook ? Str.contactsEmptyBody(language) : ""
                    )
                    .listRowInsets(EdgeInsets())
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
                } else {
                    #if BRAND_RESPOK
                    ForEach(shown) { contact in
                        Group {
                            if contact.isLocked {
                                LockedContactRow(language: language)
                            } else {
                                NavigationLink(value: contact) {
                                    ContactRow(
                                        contact: contact,
                                        language: language,
                                        visitor: model.visitors[contact.id]
                                    )
                                }
                            }
                        }
                        // The first row is what the list rests on.
                        .id(contact.id)
                    }
                    #else
                    let open = shown.filter { !$0.isLocked }
                    if asList {
                        ForEach(open) { contact in
                            Button { path.append(contact) } label: {
                                ContactRow(contact: contact, language: language, visitor: model.visitors[contact.id])
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .inboxRow()
                            }
                            .buttonStyle(.plain)
                            .listRowSeparator(.hidden)
                            .listRowBackground(Color.clear)
                            .listRowInsets(rowInsets)
                        }
                    } else {
                    let columns = textSize.isAccessibilitySize ? 1 : 2
                    ForEach(Array(stride(from: 0, to: open.count, by: columns)), id: \.self) { start in
                        ContactsShelfRow(
                            contacts: Array(open[start..<min(start + columns, open.count)]),
                            columns: columns,
                            visitors: model.visitors,
                            language: language,
                            onOpen: { path.append($0) }
                        )
                        .listRowSeparator(.hidden)
                        .listRowBackground(Color.clear)
                        .listRowInsets(cardInsets)
                    }
                    }
                    ForEach(shown.filter(\.isLocked)) { _ in
                        LockedContactRow(language: language)
                            .inboxRow()
                            .listRowInsets(cardInsets)
                    }
                    #endif
                }
                // Drawn when the end of the list comes on screen, which is
                // what asks for the next page; a new one after every page,
                // so a page that does not fill the screen asks again.
                if model.moreFailed {
                    Button(Str.retry(language)) {
                        Task { await model.retry(workspaceID: workspaceID, appState: appState) }
                    }
                    .font(.app(.subheadline, .semibold))
                    .frame(maxWidth: .infinity, minHeight: Theme.Size.minTouchTarget)
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
                } else if model.hasMore, !model.isAsking {
                    ProgressView()
                        .frame(maxWidth: .infinity, minHeight: Theme.Size.minTouchTarget)
                        .listRowSeparator(.hidden)
                        .listRowBackground(Color.clear)
                        .id("more-\(model.end)")
                        .onAppear { Task { await model.more(workspaceID: workspaceID, appState: appState) } }
                }
            }
        }
        .navigationDestination(for: Contact.self) { contact in
            ContactDetailView(contact: contact)
        }
    }
}

/// A contact in the list: avatar, name, and the best secondary identifier we
/// have. The secondary line is omitted entirely rather than shown blank, so a
/// row never carries an empty second line.
struct ContactRow: View {
    let contact: Contact
    let language: Language
    /// Device and country behind this contact, when the server knew them.
    var visitor: VisitorProfile?

    private var displayName: String {
        Format.contactName(
            name: contact.name,
            email: contact.email,
            visitorCode: contact.visitorCode,
            language: language
        )
    }

    private var secondary: String? {
        if let email = contact.email, !email.isEmpty { return email }
        if let phone = contact.phone, !phone.isEmpty { return phone }
        return nil
    }

    var body: some View {
        HStack(spacing: Theme.Space.md) {
            // Same size and same rule as an inbox row, deliberately: a
            // visitor is the same person on both screens and has to look it.
            Avatar(
                name: displayName,
                imageURL: contact.avatarURL,
                size: Theme.Size.avatarMedium,
                os: visitor?.device?.os,
                device: visitor?.device?.device,
                countryCode: visitor?.geo?.countryCode
            )

            VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                Text(displayName)
                    .font(Theme.Typo.rowTitle)
                    .foregroundStyle(Theme.Palette.label)
                    .lineLimit(1)

                if let secondary {
                    Text(secondary)
                        .font(Theme.Typo.rowSubtitle)
                        .foregroundStyle(Theme.Palette.labelSecondary)
                        .lineLimit(1)
                        // An address or a phone number is an LTR string in
                        // every language.
                        .environment(\.layoutDirection, .leftToRight)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
        .padding(.vertical, Theme.Space.xs)
    }
}

/// A contact over the plan's limit, as the dashboard shows it: a lock, that it
/// is locked and why, and nothing to open. It says nothing of how to change
/// the plan (App Review).
struct LockedContactRow: View {
    let language: Language

    var body: some View {
        HStack(spacing: Theme.Space.md) {
            Image(systemName: "lock.fill")
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(Theme.Palette.labelTertiary)
                .frame(width: Theme.Size.avatarMedium, height: Theme.Size.avatarMedium)
                .background(Circle().fill(Theme.Palette.surfaceElevated))
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                Text(Str.contactLocked(language))
                    .font(Theme.Typo.rowTitle)
                    .foregroundStyle(Theme.Palette.labelSecondary)
                    .lineLimit(1)

                Text(Str.contactLockedReason(language))
                    .font(Theme.Typo.rowSubtitle)
                    .foregroundStyle(Theme.Palette.labelSecondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(.vertical, Theme.Space.xs)
        .accessibilityElement(children: .combine)
    }
}

struct ContactRowSkeleton: View {
    var body: some View {
        HStack(spacing: Theme.Space.md) {
            AvatarSkeleton()
                .frame(width: Theme.Size.avatarMedium, height: Theme.Size.avatarMedium)
                .clipShape(Circle())

            VStack(alignment: .leading, spacing: Theme.Space.sm) {
                RoundedRectangle(cornerRadius: Theme.Radius.sm)
                    .fill(Theme.Palette.skeletonBase)
                    .frame(width: 130, height: 13)
                RoundedRectangle(cornerRadius: Theme.Radius.sm)
                    .fill(Theme.Palette.skeletonBase)
                    .frame(width: 180, height: 11)
            }
            // Pushes the row to full width, so the sweep crosses the whole
            // row and not just the shapes' own width.
            Spacer(minLength: 0)
        }
        .padding(.vertical, Theme.Space.xs)
        .skeletonSweep()
        .accessibilityHidden(true)
    }
}
