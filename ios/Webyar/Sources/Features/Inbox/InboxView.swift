import SwiftUI

/// Where the inbox's own navigation stack can go besides a conversation.
enum InboxRoute: Hashable {
    case email, colleagues
    /// One of the workspace's mailboxes (`gmail`, `yahoo`), from the list of
    /// every inbox when more than one is connected.
    case emailMailbox(String)
    /// One mail thread — from the mailbox's list, or pushed over the mailbox
    /// when a notification opens it, so Back lands in the mailbox rather
    /// than the conversations.
    case emailThread(EmailThreadRef)
}

struct InboxView: View {
    /// The tab's navigation stack, so the title menu can push the mailbox.
    @Binding var path: NavigationPath

    /// Whether this tab is the one being looked at.
    ///
    /// A `TabView` keeps every tab alive, so "the inbox is on screen" is not
    /// something the inbox can tell from its own state. It has to be told,
    /// and the notification primer is why: it belongs to this screen but
    /// presents over whatever the app is showing.
    var isSelectedTab: Bool = true

    @Environment(AppState.self) private var appState
    @Environment(PromotionCenter.self) private var promotions
    @Environment(\.locale) private var locale
    /// What the Inbox tab's badge counts, owned by the shell. Optional so the
    /// screen still builds on its own, in a preview or a test.
    @Environment(InboxBadge.self) private var inboxBadge: InboxBadge?
    @State private var model = InboxViewModel()
    /// The Colleagues tab on the strip: team chat, in place of the queues.
    @State private var colleagues = ColleaguesViewModel()
    @State private var showsColleagues = false
    @State private var isSearching = false
    @State private var isFiltering = false
    /// The workspace's mailboxes: the strip's envelope counts from it, and the
    /// mailbox's screens read and write through it.
    @State private var email = EmailInboxModel()
    @State private var showsEveryInbox = false
    @Environment(\.scenePhase) private var scenePhase

    @State private var push = PushController.shared
    @State private var isAskingAboutNotifications = false

    private var language: Language { appState.language }

    /// The strip's segments holding something nobody has read, with how many:
    /// Open and Colleagues, from the same counts as the tab's badge, so a dot
    /// here and the number on the tab never disagree. Never the AI queue — the
    /// AI is answering those.
    private var stripUnread: [InboxStripItem: Int] {
        guard let inboxBadge else { return [:] }
        var unread: [InboxStripItem: Int] = [:]
        if inboxBadge.conversations > 0 { unread[.queue(.open)] = inboxBadge.conversations }
        if inboxBadge.teamThreads > 0 { unread[.colleagues] = inboxBadge.teamThreads }
        return unread
    }
    private var workspaceID: String? { appState.selectedWorkspace?.id }
    /// The strip's three lines are lit while the list on screen is one of
    /// theirs: a channel, or a queue that is not on the strip.
    private var elsewhere: Bool {
        !showsColleagues
            && (model.channel != nil || !appState.inboxChips(automated: model.counts?.automated).contains(model.filter))
    }
    /// The installed channel inboxes the plan lets this workspace work in.
    private var channelInboxes: [ChannelInbox] { model.channels.filter { appState.channelInboxVisible($0) } }

    var body: some View {
        @Bindable var model = model

        list
            // The screen's name sits on the leading edge rather than centred —
            // right in Persian, left in English, which is where the console
            // puts it — and it is also the button that opens the list of every
            // inbox this plan grants. An empty centred title keeps the bar
            // from drawing a second one over it.
            .navigationTitle("")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { inboxMenu }.withoutGlass()
                toolbarButtons
            }
            .floatingTabBarInset()
            .sheet(isPresented: $isFiltering) {
                InboxFilterSheet(filter: $model.fieldFilter, language: language)
            }
            .sheet(isPresented: $showsEveryInbox) { everyInboxSheet }
            .refreshable {
                await model.refresh(workspaceID: workspaceID, appState: appState)
            }
            .task(id: reloadKey) {
                model.load(workspaceID: workspaceID, appState: appState)
            }
            // Realtime events, pushes and the return to the foreground read
            // the list again; without realtime it is polled while on screen.
            // Ends by itself when the workspace changes or the view goes.
            .task(id: workspaceID) {
                await model.listen(workspaceID: workspaceID)
            }
            .onChange(of: isSelectedTab && path.isEmpty, initial: true) { _, onScreen in
                model.isOnScreen = onScreen
            }
            .task(id: workspaceID) {
                await model.loadChannels(workspaceID: workspaceID)
            }
            // Only the inbox offers one, and only once the list is real —
            // a promotion over a skeleton is a promotion over nothing.
            .task(id: "\(workspaceID ?? "-")|\(content.isLoaded)") {
                guard content.isLoaded else { return }
                promotions.offerFullScreen(for: appState)
            }
            // A plan can drop the queue that is currently selected — switching
            // workspace is the ordinary way that happens.
            .onChange(of: appState.inboxFilters(automated: model.counts?.automated)) { _, available in
                model.reconcileFilter(with: available)
            }
            // The same for a channel inbox the plan no longer carries.
            .onChange(of: channelInboxes) { _, available in
                if let channel = model.channel, !available.contains(channel) { model.channel = nil }
            }
            // Colleagues, and their unread count on the strip: read while the
            // inbox is the tab on screen, then kept current by the operator's
            // own team channel, with a slow poll underneath.
            .task(id: "\(workspaceID ?? "-")|\(appState.colleaguesVisible)|\(isSelectedTab)") {
                guard appState.colleaguesVisible, isSelectedTab else {
                    // Left the last workspace: its colleagues go as well.
                    if workspaceID == nil { await colleagues.load(workspaceID: nil, appState: appState) }
                    return
                }
                await colleagues.load(workspaceID: workspaceID, appState: appState)
                await colleagues.listen(workspaceID: workspaceID)
            }
            // The mailboxes and their unread count, for the strip's envelope:
            // counted on the way in, then kept current by change signals —
            // the inbox channel's `email_mailbox_changed`, an email push, the
            // return to the foreground — while the app is in front.
            .task(id: "\(workspaceID ?? "-")|\(appState.emailInboxVisible)") {
                email.language = language
                email.onUnauthorized = { [appState] in await appState.handleUnauthorized() }
                guard appState.emailInboxVisible || workspaceID == nil else { return }
                await email.track(workspaceID)
            }
            .task(id: "\(workspaceID ?? "-")|\(appState.emailInboxVisible)|\(scenePhase == .active)") {
                guard appState.emailInboxVisible, scenePhase == .active else { return }
                for await signal in SyncCoordinator.shared.emailSignals() {
                    email.onSignal(signal)
                }
            }
            .onChange(of: language) { _, now in email.language = now }
            // Team chat switched off, or out of the plan: back to the queues.
            .onChange(of: appState.colleaguesVisible) { _, visible in
                if !visible { showsColleagues = false }
            }
            // Notifications, asked for here rather than at launch.
            //
            // This is the first screen where the question means anything: the
            // operator is signed in, they are looking at the conversations
            // they would be told about, and iOS has not been asked yet. The
            // one system prompt an app ever gets is not spent until the
            // operator has read why it is asked.
            .task(id: "primer|\(content.isLoaded)|\(path.isEmpty)|\(isSelectedTab)") {
                guard content.isLoaded,
                      // Only while the inbox is what is actually on screen.
                      // It owns this sheet but stays alive under whatever is
                      // pushed on top of it AND under every other tab, so
                      // without both of these the question arrives over a
                      // chat, or over Settings — which is where it was found,
                      // presenting itself on top of the profile editor.
                      path.isEmpty,
                      isSelectedTab,
                      !NotificationPrimer.isSuppressed,
                      !NotificationPrimer.hasBeenShown else { return }
                await push.refreshAuthorization()
                guard push.authorization == .notDetermined else { return }
                // After the promotion has had its turn, so the two never land
                // on top of each other.
                try? await Task.sleep(for: .seconds(1.2))
                guard !Task.isCancelled else { return }
                isAskingAboutNotifications = true
            }
            .sheet(isPresented: $isAskingAboutNotifications) {
                NotificationPrimerView(
                    language: language,
                    onContinue: {
                        NotificationPrimer.markShown()
                        isAskingAboutNotifications = false
                        Task { await push.requestAuthorization() }
                    }
                )
            }
            // A tapped notification, once there is a stack to push onto. The
            // tap can arrive while the app is still launching — before this
            // view exists at all — so the controller records it and the inbox
            // acts on it when it can.
            .task(id: pendingOpenKey) {
                await openPendingTarget()
            }
    }

    /// Changes when a notification asks for somewhere, and when the list it
    /// would have to be found in has settled.
    private var pendingOpenKey: String {
        "\(push.pendingOpen?.key ?? "-")|\(content.isSettled)|\(appState.workspaces.map(\.id))|\(appState.workspacesConfirmed)|\(appState.planResolved)"
    }

    /// What the list can show for the workspace on screen — never another's.
    private var content: LoadState<[Conversation]> {
        model.content(for: workspaceID)
    }

    /// Takes the operator to what a banner was about: a conversation, a
    /// colleague's thread, or an email.
    ///
    /// The notification carries identifiers and nothing else. A conversation
    /// is looked for in the loaded list first, then in any list saved on this
    /// phone, and only then is that one conversation asked for — never every
    /// queue in turn. If the server no longer shows it to this operator, the
    /// inbox is still the right place to be left, which beats a dead end or a
    /// blank screen. `couldNotOpen` then has a reply that did not go said there.
    ///
    /// The target is taken only once its screen is known. Taking it changes
    /// `pendingOpenKey`, and SwiftUI then cancels the very task this runs in:
    /// a lookup still waiting for the server would come back empty, and the
    /// tap would open nothing.
    private func openPendingTarget() async {
        // A support reply opens in Settings (`MainTabView`), whatever
        // workspace is open: never a reason to switch one here.
        guard let target = push.pendingOpen, !target.isSupport else { return }

        if appState.selectedWorkspace?.id != target.workspaceID {
            // A tap that launched the app arrives before the workspace list
            // does. An empty list, or this phone's saved copy of it, is "not
            // known yet", not "not yours": wait for the server's — the key
            // names the workspaces, so this runs again the moment they land.
            if let workspace = appState.workspaces.first(where: { $0.id == target.workspaceID }) {
                appState.select(workspace)
                // The list reloads on the workspace change; nothing to push at
                // yet. The key includes whether it has settled, so this runs again.
                return
            }
            guard appState.workspacesConfirmed else { return }
            // Not on the list as last read: the operator joined it since, or
            // was removed from it. Asked once, in a task of its own: the list
            // landing changes the key, which ends this run, and the read
            // still has the plan to bring.
            await Task { await appState.loadWorkspaces() }.value
            guard !appState.workspaces.contains(where: { $0.id == target.workspaceID }) else { return }
            // Not theirs, or not to be learned now. The inbox is where they
            // are left.
            if take(target) { push.couldNotOpen(target) }
            return
        }

        // Settled, not loaded: a list that could not be read must not hold
        // the tap back until some later reload, and then open a thread out of
        // nowhere minutes after the operator gave up on it.
        guard content.isSettled, let workspaceID else { return }
        // A mailbox and team chat are there only if the role and plan say so,
        // and those come from the server after the list, which this phone can
        // show from its own copy at once. Asked before they are in, the gates
        // below say no, and the tap of a notification that launched the app
        // was dropped — the email simply never opened. The key counts the
        // plan, so this runs again when it lands.
        switch target {
        case .email, .colleague:
            guard appState.planResolved else { return }
        case .conversation, .support:
            break
        }

        switch target {
        case .conversation(_, let conversationID):
            let found: Conversation?
            if let listed = model.conversation(id: conversationID) {
                found = listed
            } else {
                found = await SyncCoordinator.shared.conversation(id: conversationID, workspaceID: workspaceID)
            }
            // The banner was about the thread already on screen: nothing to open.
            guard take(target), push.viewing != conversationID else { return }
            guard let conversation = found, conversation.workspaceId == appState.selectedWorkspace?.id else {
                push.couldNotOpen(target)
                return
            }
            path.append(conversation)

        case .colleague(_, let peerID):
            let found: Colleague?
            if !appState.colleaguesVisible {
                found = nil
            } else if let known = colleagues.state.value?.first(where: { $0.userId == peerID }) {
                found = known
            } else {
                found = try? await Backend.current.colleagues(workspaceID: workspaceID)
                    .colleagues.first { $0.userId == peerID }
            }
            guard take(target), push.viewingColleague != peerID else { return }
            guard let colleague = found, appState.selectedWorkspace?.id == workspaceID else {
                push.couldNotOpen(target)
                return
            }
            path.append(colleague)

        case .email(_, let threadID, let provider):
            // The thread reads itself: the mailbox under it, so Back lands
            // there, and the thread over it — both the mailbox the
            // notification names, where the thread is to be found.
            guard take(target), appState.emailInboxVisible, push.viewingEmailThread != threadID else { return }
            path.append(provider.map(InboxRoute.emailMailbox) ?? InboxRoute.email)
            path.append(InboxRoute.emailThread(EmailThreadRef(id: threadID, provider: provider)))

        case .support:
            // Never reached: taken by `MainTabView` before the inbox looks.
            break
        }
    }

    /// Takes the target this run was about, for the screen that opens right
    /// after. False when the run was cancelled or a newer tap replaced the
    /// target while it was being looked for: it is then left for the run that
    /// follows.
    private func take(_ target: PushTarget) -> Bool {
        guard !Task.isCancelled, push.pendingOpen == target else { return false }
        _ = push.takePendingOpen()
        return true
    }

    /// Any change to this reloads the list: switching filter, switching
    /// workspace, or signing in as somebody else.
    private var reloadKey: String {
        "\(workspaceID ?? "-")|\(model.filter.rawValue)"
    }

    @ViewBuilder
    private var list: some View {
        // One list across every state, with the queue filter as its first real
        // row and the search field above that, out of sight until the list is
        // pulled down.
        //
        // The filter rides in the list rather than in a top safe-area inset:
        // an inset there occupies the navigation bar's large-title space and
        // silently swallowed the "Inbox" title. Keeping it here also means it
        // stays reachable when the list is empty — otherwise an operator who
        // filtered into an empty queue would have no way back out.
        SearchableList(
            text: $model.searchText,
            prompt: Str.search(language),
            resetToken: reloadKey,
            isSearching: $isSearching
        ) {
            if let creative = promotions.banner(for: appState) {
                PromoBanner(
                    creative: creative,
                    language: language,
                    onDismiss: { promotions.dismissBanner() }
                )
                .listRowInsets(filterInsets)
                .listRowSeparator(.hidden)
            }

            strip
                .listRowInsets(filterInsets)
                .listRowSeparator(.hidden)

            if !showsColleagues, content.isLoaded, model.syncStatus.isOffline {
                OfflineNotice(text: Str.offlineSavedCopy(language))
                    .listRowInsets(filterInsets)
                    .listRowSeparator(.hidden)
            }

            if showsColleagues {
                colleagueRows
            } else {
                conversationRows
            }
        }
        .inboxPage()
        .navigationDestination(for: Conversation.self) { conversation in
            ChatView(conversation: conversation)
        }
        .navigationDestination(for: Colleague.self) { colleague in
            TeamThreadView(colleague: colleague)
                .onAppear { colleagues.markRead(colleague.userId) }
        }
        .navigationDestination(for: InboxRoute.self) { route in
            switch route {
            case .email: EmailInboxView(model: email)
            case .emailMailbox(let provider): EmailInboxView(model: email, provider: provider)
            case .colleagues: ColleaguesView()
            case .emailThread(let ref): EmailThreadView(ref: ref, inbox: email)
            }
        }
    }

    /// The conversations of the queue or channel selected.
    @ViewBuilder
    private var conversationRows: some View {
        switch content {
        case .loading:
            // A skeleton rather than a bare spinner: the row rhythm is
            // already on screen, so the real content does not shift
            // anything when it lands.
            ForEach(0..<8, id: \.self) { _ in
                ConversationRowSkeleton()
                    .inboxRow()
                    .listRowInsets(rowInsets)
            }

        case .failed(let error):
            ErrorStateView(
                title: Str.offlineTitle(language),
                message: errorMessage(error),
                retryTitle: Str.retry(language),
                onRetry: { model.load(workspaceID: workspaceID, appState: appState) }
            )
            .listRowInsets(EdgeInsets())
            .listRowSeparator(.hidden)

        case .loaded:
            let rows = model.visible(in: workspaceID)
            if rows.isEmpty {
                EmptyStateView(
                    systemImage: model.searchText.isEmpty ? AppTab.inbox.icon : "magnifyingglass",
                    title: model.searchText.isEmpty
                        ? Str.inboxEmptyTitle(language)
                        : Str.noResults(language),
                    message: model.searchText.isEmpty
                        ? Str.inboxEmptyBody(language)
                        : ""
                )
                .listRowInsets(EdgeInsets())
                .listRowSeparator(.hidden)
            } else {
                ForEach(rows) { conversation in
                    ZStack {
                        // A NavigationLink inside a List draws its own
                        // chevron and highlight; overlaying it with zero
                        // opacity keeps that behaviour while letting the
                        // row be laid out exactly as designed.
                        NavigationLink(value: conversation) { EmptyView() }
                            .opacity(0)

                        ConversationRow(
                            conversation: conversation,
                            visitor: model.visitor(for: conversation),
                            language: language,
                            locale: locale,
                            currentUserID: appState.session.user?.id
                        )
                    }
                    .inboxRow(unread: conversation.hasUnread)
                    .listRowInsets(rowInsets)
                    .accessibilityIdentifier(A11y.conversationRow(conversation.id))
                    .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                        swipeAction(for: conversation)
                    }
                    .swipeActions(edge: .leading, allowsFullSwipe: false) {
                        claimAction(for: conversation)
                    }
                }
            }
        }
    }

    /// The Colleagues tab: every colleague, the latest message with each and
    /// what is unread, filtered by the same search field as the queues.
    @ViewBuilder
    private var colleagueRows: some View {
        switch colleagues.state {
        case .loading:
            ForEach(0..<8, id: \.self) { _ in
                ContactRowSkeleton()
                    .inboxRow()
                    .listRowInsets(rowInsets)
            }

        case .failed:
            ErrorStateView(
                title: Str.offlineTitle(language),
                message: Str.offlineBody(language),
                retryTitle: Str.retry(language),
                onRetry: { Task { await colleagues.load(workspaceID: workspaceID, appState: appState) } }
            )
            .listRowInsets(EdgeInsets())
            .listRowSeparator(.hidden)

        case .loaded:
            let rows = colleagues.matching(model.searchText)
            if rows.isEmpty {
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
                ForEach(rows) { colleague in
                    ZStack {
                        // As the conversation rows: the link's own chevron
                        // and highlight, without its layout.
                        NavigationLink(value: colleague) { EmptyView() }
                            .opacity(0)
                        ColleagueRow(colleague: colleague, language: language, locale: locale)
                    }
                    .inboxRow()
                    .listRowInsets(rowInsets)
                }
            }
        }
    }

    /// The queues worked in all day and Colleagues — then, as the Android app
    /// has them, an envelope that opens the mailbox, with its unread dot, and
    /// three lines that open every inbox there is.
    @ViewBuilder
    private var strip: some View {
        #if BRAND_RESPOK
        plainStrip
        #else
        InboxHead(
            selection: stripSelection,
            items: appState.inboxStrip(automated: model.counts?.automated),
            counts: model.counts,
            colleaguesUnread: colleagues.unreadTotal,
            unread: stripUnread,
            waiting: content.isLoaded ? inboxBadge?.conversations : nil,
            workspace: appState.selectedWorkspace?.name ?? "",
            email: appState.emailInboxVisible ? email.unread : nil,
            elsewhere: elsewhere,
            language: language,
            onEmail: { path.append(InboxRoute.email) },
            onEveryInbox: { showsEveryInbox = true }
        )
        .listRowBackground(Color.clear)
        #endif
    }

    private var plainStrip: some View {
        HStack(spacing: Theme.Space.xs + 2) {
            FilterPicker(
                selection: stripSelection,
                items: appState.inboxStrip(automated: model.counts?.automated),
                counts: model.counts,
                colleaguesUnread: colleagues.unreadTotal,
                unread: stripUnread,
                language: language
            )
            .frame(maxWidth: .infinity)

            if appState.emailInboxVisible {
                StripIconButton(
                    systemImage: "envelope",
                    label: Str.emailInbox(language),
                    unread: email.unread,
                    language: language
                ) {
                    path.append(InboxRoute.email)
                }
                .accessibilityIdentifier(A11y.inboxEmail)
            }

            StripIconButton(
                systemImage: "line.3.horizontal",
                label: EmailStr.everyInbox(language),
                lit: elsewhere,
                language: language
            ) {
                showsEveryInbox = true
            }
            .accessibilityIdentifier(A11y.inboxEveryInbox)
        }
    }

    private var everyInboxSheet: some View {
        EveryInboxSheet(
            language: language,
            filters: appState.inboxFilters(automated: model.counts?.automated),
            selectedFilter: model.filter,
            counts: model.counts,
            channels: channelInboxes,
            selectedChannel: model.channel,
            colleaguesShown: showsColleagues,
            colleaguesUnread: appState.colleaguesVisible ? colleagues.unreadTotal : nil,
            openUnread: inboxBadge?.conversations ?? 0,
            emailEntries: appState.emailInboxVisible
                ? EmailEntry.entries(language, mailboxes: email.mailboxes, unread: email.unread)
                : [],
            onSelectFilter: { filter in
                showsColleagues = false
                model.open(filter)
            },
            onSelectChannel: { channel in
                showsColleagues = false
                model.open(channel)
            },
            onOpenColleagues: { showsColleagues = true },
            onOpenEmail: { provider in openEmail(provider) }
        )
    }

    private func openEmail(_ provider: String?) {
        path.append(provider.map(InboxRoute.emailMailbox) ?? InboxRoute.email)
    }

    /// The strip's selection: a queue, or Colleagues. Picking a queue is the
    /// same as picking it from the menu.
    private var stripSelection: Binding<InboxStripItem> {
        Binding(
            get: { showsColleagues ? .colleagues : .queue(model.filter) },
            set: { item in
                switch item {
                case .colleagues:
                    showsColleagues = true
                case .queue(let filter):
                    showsColleagues = false
                    if model.filter != filter || model.channel != nil { model.open(filter) }
                }
            }
        )
    }

    /// The screen's title, and the menu of every inbox behind it.
    ///
    /// The strip above the list keeps the two queues an operator moves between
    /// all day; everything else — the AI handover queue, Resolved, Spam, and
    /// the mailbox — lives here, which is how the console arranges it too.
    private var inboxMenu: some View {
        Menu {
            // The queues, then the channels the workspace actually runs, then
            // the two inboxes that are their own screens. A `Picker` would
            // draw the checkmark for us but only over one set of values, and
            // these are three sets that behave as one list — so the mark is
            // put where it belongs by hand.
            Section {
                ForEach(appState.inboxFilters(automated: model.counts?.automated)) { filter in
                    Button {
                        showsColleagues = false
                        model.open(filter)
                    } label: {
                        Label(
                            filter.title(language),
                            systemImage: isCurrent(filter) ? "checkmark" : filter.icon
                        )
                    }
                }
            }

            if !channelInboxes.isEmpty {
                Section(Str.otherInboxes(language)) {
                    ForEach(channelInboxes) { channel in
                        Button {
                            showsColleagues = false
                            model.open(channel)
                        } label: {
                            Label(
                                channel.title(language),
                                systemImage: !showsColleagues && model.channel == channel ? "checkmark" : channel.icon
                            )
                        }
                    }
                }
            }

            Section {
                if appState.colleaguesVisible {
                    Button {
                        showsColleagues = true
                    } label: {
                        Label(Str.colleagues(language), systemImage: showsColleagues ? "checkmark" : "person.2")
                    }
                }
                if appState.emailInboxVisible {
                    ForEach(EmailEntry.entries(language, mailboxes: email.mailboxes, unread: email.unread), id: \.label) { entry in
                        Button {
                            openEmail(entry.provider)
                        } label: {
                            Label(entry.label, systemImage: "envelope")
                        }
                    }
                }
            }
        } label: {
            #if BRAND_RESPOK
            HStack(spacing: Theme.Space.xs) {
                Text(showsColleagues
                     ? Str.colleagues(language)
                     : model.channel?.title(language) ?? model.filter.headerTitle(language))
                    .font(.app(.headline))
                    .foregroundStyle(Theme.Palette.label)
                Image(systemName: "chevron.down")
                    .font(.system(size: 11, weight: .bold))
                    .foregroundStyle(Theme.Palette.labelSecondary)
            }
            .contentShape(Rectangle())
            #else
            BarTitle(
                title: showsColleagues
                    ? Str.colleagues(language)
                    : model.channel?.title(language) ?? model.filter.headerTitle(language),
                icon: showsColleagues ? "person.2.fill" : model.channel?.icon ?? AppTab.inbox.selectedIcon,
                opensMenu: true
            )
            #endif
        }
        .accessibilityLabel(Str.allInboxes(language))
        .accessibilityIdentifier(A11y.inboxTitleMenu)
    }

    @ToolbarContentBuilder
    private var toolbarButtons: some ToolbarContent {
        ToolbarItemGroup(placement: .topBarTrailing) {
            Button {
                isFiltering = true
            } label: {
                // A filled funnel when something is filtering, so the state is
                // visible without opening the sheet to find out.
                Image(systemName: model.fieldFilter.isEmpty
                      ? "line.3.horizontal.decrease.circle"
                      : "line.3.horizontal.decrease.circle.fill")
                    .barBubble(isLit: !model.fieldFilter.isEmpty)
            }
            .accessibilityLabel(Str.filters(language))
            .accessibilityIdentifier(A11y.inboxFilter)

            Button {
                // Toggles: the magnifier is the only way in and the only way out,
                // so a second tap has to close what the first opened.
                isSearching.toggle()
            } label: {
                Image(systemName: "magnifyingglass")
                    .barBubble(isLit: isSearching)
            }
            .accessibilityLabel(Str.search(language))
            .accessibilityIdentifier(A11y.inboxSearch)
        }
        .withoutGlass()
    }

    /// A queue is current only when no channel is laid over it.
    private func isCurrent(_ filter: InboxFilter) -> Bool {
        !showsColleagues && model.channel == nil && model.filter == filter
    }

    /// The row the list rests on, leaving the search field just above the fold.

    private var filterInsets: EdgeInsets {
        EdgeInsets(
            top: Theme.Space.xs,
            leading: Theme.screenInset,
            bottom: Theme.Space.md,
            trailing: Theme.screenInset
        )
    }

    private var rowInsets: EdgeInsets {
        // Between cards, half the gap on either side.
        let gap = InboxRowStyle.isCard ? Theme.Space.xs + 1 : Theme.Space.md
        return EdgeInsets(
            top: gap,
            leading: Theme.screenInset,
            bottom: gap,
            trailing: Theme.screenInset
        )
    }

    @ViewBuilder
    private func swipeAction(for conversation: Conversation) -> some View {
        if conversation.status == .resolved || conversation.status == .closed {
            Button {
                Task { await model.setStatus(.open, for: conversation, appState: appState) }
            } label: {
                Label(Str.reopen(language), systemImage: "arrow.uturn.backward")
            }
            .tint(InboxRowStyle.accent)
        } else {
            Button {
                Task { await model.setStatus(.resolved, for: conversation, appState: appState) }
            } label: {
                Label(Str.markResolved(language), systemImage: "checkmark")
            }
            .tint(Theme.Palette.success)
        }
    }

    /// Taking a thread is a leading-edge action and never a full swipe: it is
    /// not undoable the way resolving is, so it asks for a deliberate gesture.
    @ViewBuilder
    private func claimAction(for conversation: Conversation) -> some View {
        if conversation.assignedTo == nil {
            Button {
                Task { await model.claim(conversation, workspaceID: workspaceID, appState: appState) }
            } label: {
                Label(Str.claim(language), systemImage: "person.crop.circle.badge.checkmark")
            }
            .tint(InboxRowStyle.accent)
        }
    }

    private func errorMessage(_ error: APIError) -> String {
        error.text(language)
    }
}

// MARK: - Row

/// One conversation in the list.
///
/// The layout is a fixed avatar gutter and then a two-line text column, so
/// every name in the list starts on the same vertical line and every preview
/// sits directly under its own name. The timestamp is pinned to the trailing
/// edge of the first line and given a fixed layout priority, so a long name
/// truncates instead of pushing the time off screen.
struct ConversationRow: View {
    let conversation: Conversation
    /// Device and country behind this thread, when the server knew them.
    var visitor: VisitorProfile?
    let language: Language
    let locale: Locale
    /// Who is signed in, so a thread assigned to them can say so. Assignment
    /// to somebody else is deliberately not labelled — on a phone that is
    /// noise, and the operator's own queue is what they came for.
    var currentUserID: String?

    private var isMine: Bool {
        guard let assigned = conversation.assignedTo, let currentUserID else { return false }
        return assigned == currentUserID
    }

    /// The third line only exists when it has something to say.
    private var hasFooter: Bool {
        conversation.hasUnread
            || conversation.status == .resolved
            || conversation.priority?.isElevated == true
            || isMine
    }

    private var displayName: String {
        Format.contactName(
            name: conversation.contact?.name,
            email: conversation.contact?.email,
            visitorCode: conversation.contact?.visitorCode,
            language: language
        )
    }

    /// "You" is the signed-in operator alone; a colleague's file is named as
    /// theirs, as the web panel's list names it.
    private var sentByMe: Bool {
        guard let last = conversation.lastMessage, last.senderType == "agent",
              let sender = last.senderID, let currentUserID else { return false }
        return sender == currentUserID
    }

    /// Who wrote the last message. The server names its own team only: a
    /// visitor's name is the contact's.
    private var senderName: String? {
        switch conversation.lastMessage?.senderType {
        case "agent":
            let name = (conversation.lastMessage?.senderName ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            return name.isEmpty ? Str.teamCallColleague(language) : name
        case "ai", "bot":
            return Str.aiReply(language)
        default:
            return conversation.contact?.name
        }
    }

    /// The one line under the name.
    ///
    /// Three things can be there, in this order. A system notice is rebuilt
    /// from its metadata, because the body the server froze into the row is
    /// English. An attachment-only message has no body at all and has to be
    /// described. Everything else is the message itself, and a thread with no
    /// messages falls back to its subject.
    private var preview: String {
        let last = conversation.lastMessage

        if let text = SystemMessage.text(last?.systemMeta, language: language) {
            return text
        }

        if let kind = last?.attachmentKind, !kind.isEmpty,
           Format.preview(last?.body).isEmpty {
            return SystemMessage.attachmentPreview(
                kind: kind,
                isMe: sentByMe,
                name: senderName,
                language: language
            )
        }

        let body = Format.preview(last?.body)
        return body.isEmpty ? Format.preview(conversation.subject) : body
    }

    var body: some View {
        HStack(alignment: .top, spacing: Theme.Space.md) {
            Avatar(
                name: displayName,
                imageURL: conversation.contact?.avatarURL,
                size: Theme.Size.avatarMedium,
                os: visitor?.device?.os,
                device: visitor?.device?.device,
                countryCode: visitor?.geo?.countryCode
            )

            VStack(alignment: .leading, spacing: Theme.Space.xs) {
                HStack(alignment: .center, spacing: Theme.Space.sm) {
                    Text(displayName)
                        .font(Theme.Typo.rowTitle)
                        .foregroundStyle(Theme.Palette.label)
                        .lineLimit(1)

                    // Where they are writing from, beside who they are — the
                    // console's badge, on every row, the website's included;
                    // a support conversation names the app it came from.
                    ChannelLabel(
                        key: ConversationChannel.of(conversation),
                        language: language,
                        platform: ConversationChannel.clientPlatform(conversation),
                        compact: true
                    )
                    .layoutPriority(0.5)

                    Spacer(minLength: Theme.Space.xs)

                    Text(Format.listTimestamp(conversation.lastActivity, locale: locale))
                        .font(Theme.Typo.meta)
                        .foregroundStyle(Theme.Palette.labelSecondary)
                        // The time is short and must never be the thing that
                        // gets truncated.
                        .layoutPriority(1)
                        .fixedSize(horizontal: true, vertical: false)
                }

                if !preview.isEmpty {
                    Text(preview)
                        .font(Theme.Typo.rowSubtitle)
                        .foregroundStyle(Theme.Palette.labelSecondary)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }

                if hasFooter {
                    HStack(spacing: Theme.Space.sm) {
                        if let priority = conversation.priority, priority.isElevated {
                            StatusPill(
                                text: priority == .urgent
                                    ? Str.priorityUrgent(language)
                                    : Str.priorityHigh(language),
                                tint: priority == .urgent ? Theme.Palette.danger : Theme.Palette.warning
                            )
                        }
                        if conversation.status == .resolved {
                            StatusPill(text: Str.filterResolved(language), tint: Theme.Palette.success)
                        }
                        if isMine {
                            StatusPill(text: Str.assignedToYou(language), tint: InboxRowStyle.accent)
                        }
                        Spacer(minLength: 0)
                        if let count = conversation.unreadCount, count > 0 {
                            UnreadBadge(count: count, fill: InboxRowStyle.badge, text: InboxRowStyle.badgeText)
                        }
                    }
                    .padding(.top, Theme.Space.xxs)
                }
            }
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

/// The loading placeholder. Its shapes match the real row's metrics exactly,
/// which is what stops the list from jumping when the data arrives.
struct ConversationRowSkeleton: View {
    var body: some View {
        HStack(alignment: .top, spacing: Theme.Space.md) {
            // The face is the silhouette every avatar stands in with, so the
            // row that loads is the row that arrives, less its words.
            AvatarSkeleton()
                .frame(width: Theme.Size.avatarMedium, height: Theme.Size.avatarMedium)
                .clipShape(Circle())

            VStack(alignment: .leading, spacing: Theme.Space.sm) {
                RoundedRectangle(cornerRadius: Theme.Radius.sm)
                    .fill(Theme.Palette.skeletonBase)
                    .frame(width: 140, height: 13)

                RoundedRectangle(cornerRadius: Theme.Radius.sm)
                    .fill(Theme.Palette.skeletonBase)
                    .frame(maxWidth: .infinity)
                    .frame(height: 11)

                RoundedRectangle(cornerRadius: Theme.Radius.sm)
                    .fill(Theme.Palette.skeletonBase)
                    .frame(width: 200, height: 11)
            }
        }
        // One sweep across the whole row rather than one per shape.
        .skeletonSweep()
        .accessibilityHidden(true)
    }
}
