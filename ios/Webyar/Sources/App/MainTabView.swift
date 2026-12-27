import SwiftUI

/// The shell's tabs: the inbox and Settings always, and between them the
/// sections the plan (and Super Admin's switches) grant.
///
/// Five at most, which is where the floating bar stops. Every section is a
/// tab rather than a row buried in Settings because each is somewhere an
/// operator goes to *watch* — the visitors on the site, the traffic — and a
/// tab is what keeps that one tap away. The bar's items shrink their labels
/// rather than clip them, and at five they still fit the narrowest iPhone.
///
/// It lives outside the shell because `AppState` remembers which one is open,
/// and it remembers because a language change rebuilds the shell from
/// scratch — without somewhere outside to keep it, changing the language
/// would drop the operator back on the inbox from wherever they were.
enum AppTab: Hashable { case inbox, contacts, visitors, analytics, settings }

/// Each page's sign: in the menu, and beside its name at the top of the page.
/// Each app has a set of its own.
extension AppTab {
    var icon: String {
        #if BRAND_RESPOK
        switch self {
        case .inbox: "tray"
        case .contacts: "person.2"
        case .visitors: "globe.americas"
        case .analytics: "chart.bar"
        case .settings: "gearshape"
        }
        #else
        switch self {
        // The brand's own bubble with its three dots.
        case .inbox: "ellipsis.bubble"
        case .contacts: "person.crop.rectangle.stack"
        case .visitors: "map"
        case .analytics: "chart.pie"
        case .settings: "slider.horizontal.3"
        }
        #endif
    }

    /// The page that is open; the sliders have no filled form.
    var selectedIcon: String {
        icon.hasPrefix("slider") ? icon : icon + ".fill"
    }
}

/// The signed-in shell.
///
/// Which tabs exist is decided by the plan, not by this file. `TabView` still
/// owns each tab's navigation stack and state; only the chrome is ours, and
/// only the membership is the plan's.
struct MainTabView: View {
    @Environment(AppState.self) private var appState
    /// What `TabView` is showing.
    @State private var selection: Tab
    /// What the operator actually asked for.
    ///
    /// The two come apart because `TabView` re-seats its own selection when
    /// its children change, and the children change the moment the plan
    /// resolves — several seconds after launch on a cold network. Without
    /// this the app quietly lands on Contacts or Settings while the operator is
    /// looking at the inbox.
    @State private var intent: Tab

    /// Both start from the tab `AppState` remembers, so a rebuilt shell opens
    /// where the old one was rather than on the inbox.
    init(initial: Tab) {
        _selection = State(initialValue: initial)
        _intent = State(initialValue: initial)
    }
    @State private var inboxPath = NavigationPath()
    @State private var contactsPath = NavigationPath()
    @State private var visitorsPath = NavigationPath()
    @State private var analyticsPath = NavigationPath()
    @State private var settingsPath = NavigationPath()
    /// Read here so that a conversation asked to be opened — a tapped
    /// notification, or "Open chat" on a visitor — brings the inbox forward,
    /// wherever the operator happens to be.
    @State private var push = PushController.shared
    /// Promotions live here rather than in the inbox so the full-screen card
    /// covers the whole shell — and so a tab change cannot leave one behind.
    @State private var promotions = PromotionCenter()
    /// The dot on the Inbox tab. Here, not in the inbox, because it matters
    /// most while another tab is the one on screen.
    @State private var inboxBadge = InboxBadge()

    typealias Tab = AppTab

    private var language: Language { appState.language }

    /// The tabs this account actually has, in the bar's order.
    ///
    /// Inbox and Settings are core and always present. Contacts, Visitors
    /// and Analytics are plan-gated, and while the plan is still resolving
    /// none of them is rendered — a tab that appears and then vanishes reads
    /// as a bug.
    private var tabs: [Tab] {
        var others: [Tab] = []
        if appState.planResolved {
            if appState.contactsVisible { others.append(.contacts) }
            if appState.visitorsVisible { others.append(.visitors) }
            if appState.webAnalyticsVisible { others.append(.analytics) }
        }
        others.append(.settings)
        return Self.order(inbox: .inbox, among: others)
    }

    /// The inbox in the middle of the bar, the rest around it in their order.
    ///
    /// The middle is where the thumb rests and where the eye lands first,
    /// and the inbox is the tab an operator comes back to between every
    /// other thing they do. With an even number of others it takes the
    /// leading middle, and with only Settings beside it, the leading end.
    static func order(inbox: Tab, among others: [Tab]) -> [Tab] {
        var tabs = others
        tabs.insert(inbox, at: others.count / 2)
        return tabs
    }

    private var items: [FloatingTabBar<Tab>.Item] {
        tabs.map { tab in
            switch tab {
            case .inbox:
                .init(tab: .inbox, title: Str.tabInbox(language),
                      icon: tab.icon, selectedIcon: tab.selectedIcon,
                      badge: inboxBadge.total,
                      badgeLabel: Str.tabUnread(language)
                        .filling("count", with: Format.number(inboxBadge.total, language: language)))
            case .contacts:
                .init(tab: .contacts, title: Str.tabContacts(language),
                      icon: tab.icon, selectedIcon: tab.selectedIcon)
            case .visitors:
                .init(tab: .visitors, title: Str.tabVisitors(language),
                      icon: tab.icon, selectedIcon: tab.selectedIcon)
            case .analytics:
                .init(tab: .analytics, title: Str.tabAnalytics(language),
                      icon: tab.icon, selectedIcon: tab.selectedIcon)
            case .settings:
                .init(tab: .settings, title: Str.tabSettings(language),
                      icon: tab.icon, selectedIcon: tab.selectedIcon)
            }
        }
    }

    /// A pushed detail screen is a full-screen task, so the bar goes away
    /// rather than hovering over a composer.
    private var showsTabBar: Bool {
        switch selection {
        case .inbox: inboxPath.isEmpty
        case .contacts: contactsPath.isEmpty
        case .visitors: visitorsPath.isEmpty
        case .analytics: analyticsPath.isEmpty
        case .settings: settingsPath.isEmpty
        }
    }

    /// The bar writes the operator's choice; `TabView` only ever reads it.
    private var chosen: Binding<Tab> {
        Binding(
            get: { selection },
            set: { tab in
                select(tab)
            }
        )
    }

    var body: some View {
        TabView(selection: $selection) {
            NavigationStack(path: $inboxPath) {
                InboxView(path: $inboxPath, isSelectedTab: selection == .inbox)
            }
            // The same counts the tab's badge shows, for the dots on the
            // inbox strip's Open and Colleagues segments.
            .environment(inboxBadge)
            .toolbar(.hidden, for: .tabBar)
            .tag(Tab.inbox)

            // The plan-gated tab is always *here* and only sometimes has
            // anything in it. Adding and removing `TabView` children is what
            // makes it re-seat its own selection, and the plan resolves a few
            // seconds after launch — long enough for the operator to be
            // reading the inbox when the app slides out from under them.
            // Keeping the children fixed and their contents conditional costs
            // nothing: an empty stack is never reachable, because the bar only
            // lists the tabs the plan grants.
            NavigationStack(path: $contactsPath) {
                if appState.contactsVisible {
                    ContactsView(path: $contactsPath)
                }
            }
            .toolbar(.hidden, for: .tabBar)
            .tag(Tab.contacts)

            // The same arrangement for the other two gated sections: always
            // a child, only sometimes with anything in it.
            NavigationStack(path: $visitorsPath) {
                if appState.visitorsVisible {
                    VisitorsView(path: $visitorsPath, isSelectedTab: selection == .visitors)
                }
            }
            .toolbar(.hidden, for: .tabBar)
            .tag(Tab.visitors)

            NavigationStack(path: $analyticsPath) {
                if appState.webAnalyticsVisible {
                    AnalyticsView(isSelectedTab: selection == .analytics)
                }
            }
            .toolbar(.hidden, for: .tabBar)
            .tag(Tab.analytics)

            NavigationStack(path: $settingsPath) {
                SettingsView()
            }
            .toolbar(.hidden, for: .tabBar)
            .tag(Tab.settings)
        }
        .overlay(alignment: .bottom) {
            if showsTabBar {
                FloatingTabBar(selection: chosen, items: items)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        // The keyboard must not take the tab bar with it.
        //
        // SwiftUI treats the keyboard as a bottom safe area, so anything
        // aligned to the bottom rides up on top of it — which put the whole
        // bar in the middle of the screen the moment a search field or a
        // composer opened. The bar belongs to the device, not to the text
        // being typed: it stays where it is and the keyboard covers it, the
        // way it does in Mail and Messages.
        .ignoresSafeArea(.keyboard, edges: .bottom)
        .animation(Theme.Motion.standard, value: showsTabBar)
        .animation(Theme.Motion.standard, value: tabs)
        // A plan change can remove the tab that is currently open — switching
        // workspace is the ordinary way that happens. Without this the shell
        // would be left showing a tab that no longer exists.
        .onChange(of: tabs) { _, newTabs in
            if !newTabs.contains(intent) { intent = .inbox; appState.selectedTab = .inbox }
            if selection != intent { selection = intent }
        }
        // And this is the other half: adding a tab moves `TabView`'s own
        // selection even when the current one is still there, so put the
        // operator back where they were.
        .onChange(of: selection) { _, now in
            guard now != intent, tabs.contains(intent) else { return }
            selection = intent
        }
        .environment(promotions)
        // Unread in the Inbox, kept current by realtime whichever tab is
        // open. Starts over when the workspace changes or team chat is turned
        // on or off, since either changes what counts.
        .task(id: "\(appState.selectedWorkspace?.id ?? "-")|\(appState.colleaguesVisible)") {
            await inboxBadge.track(
                workspaceID: appState.selectedWorkspace?.id,
                includesTeam: appState.colleaguesVisible
            )
        }
        // The number on the app icon is the number on the Inbox tab while
        // the app is open, so leaving the app never shows a different count
        // from the one just on screen. Closed, the next push's badge — counted
        // by the server the same way — takes over.
        .onChange(of: inboxBadge.total, initial: true) { _, total in
            push.applyBadge(total)
        }
        // Another workspace: a thread or contact of the last one open in a
        // tab's stack would go on showing it. The stacks start over; the tab
        // the switch was made from (Settings) keeps its place.
        .onChange(of: appState.selectedWorkspace?.id) { old, new in
            guard old != nil, old != new else { return }
            inboxPath = NavigationPath()
            contactsPath = NavigationPath()
            visitorsPath = NavigationPath()
            analyticsPath = NavigationPath()
        }
        // A conversation somebody asked to open is shown in the inbox, so the
        // inbox comes forward; `InboxView` takes it from there, exactly as it
        // does for a tapped notification. A support reply is the exception:
        // the support chat lives in Settings, and opens there. `initial`, for
        // the tap that launched the app before this view existed.
        .onChange(of: push.pendingOpen, initial: true) { _, target in
            guard let target else { return }
            if target.isSupport {
                openSupportChat()
                return
            }
            guard selection != .inbox else { return }
            select(.inbox)
        }
        .saysUnopenedReply(language: language) { target in
            // Colleagues are there only once the plan has been read.
            if appState.entitlements.value == nil { await appState.loadPlan() }
            push.pendingOpen = target
        }
        .task(id: appState.selectedWorkspace?.id) {
            await openRequestedScreen()
        }
        .task(id: "\(appState.selectedWorkspace?.id ?? "-")|\(appState.language.rawValue)") {
            await promotions.load(
                workspaceID: appState.selectedWorkspace?.id,
                language: appState.language
            )
        }
        // An overlay rather than a `fullScreenCover`, for two reasons. It
        // reads the state directly in this body, so SwiftUI's observation
        // tracks it — a binding's getter is evaluated inside the presentation
        // modifier's own view, and the card simply never appeared. And the
        // floating tab bar is part of this view, so an overlay covers it the
        // same way a sheet would, without a gesture that can half-dismiss the
        // card and leave it looking broken.
        .overlay {
            if let creative = promotions.fullscreen {
                PromoFullScreen(
                    creative: creative,
                    language: language,
                    onDismiss: { promotions.dismissFullScreen() }
                )
                .transition(.opacity)
                .zIndex(1)
            }
        }
        .animation(Theme.Motion.standard, value: promotions.fullscreen)
    }

    private func select(_ tab: Tab) {
        intent = tab
        selection = tab
        appState.selectedTab = tab
    }

    /// The platform team answered: Settings, with the support chat on top —
    /// one chat, whichever conversation the reply is in.
    private func openSupportChat() {
        _ = push.takePendingOpen()
        select(.settings)
        guard !push.viewingSupport else { return }
        settingsPath = NavigationPath()
        settingsPath.append(SettingsRoute.support)
    }

    /// Opens a detail screen on launch when a Debug run asked for one, so a
    /// screenshot pass can capture the chat and contact screens too. Compiled
    /// out of Release entirely.
    private func openRequestedScreen() async {
        #if DEBUG
        guard SampleRoute.current != nil else { return }

        // Wait for the workspace rather than giving up without one.
        //
        // This used to `guard let … else { return }` and that was the flake.
        // The route runs from `.task(id: appState.selectedWorkspace?.id)`,
        // which fires once with nil and again when the workspace arrives —
        // except that a task is cancelled when its id changes, so an
        // `await` in flight at that moment throws, the `try?` swallows it,
        // and the whole navigation is quietly abandoned. Nothing retried it.
        // A UI test then waited its full timeout for a screen that was never
        // going to be pushed and reported "the chat never opened".
        for _ in 0..<60 where appState.selectedWorkspace == nil {
            try? await Task.sleep(for: .milliseconds(100))
        }
        guard let workspace = appState.selectedWorkspace else { return }

        // The plan decides whether Contacts exists at all, and it resolves a
        // beat after the workspace does. Without waiting, a Debug run that
        // asks for Contacts silently lands on the inbox instead — which looks
        // like the tab is broken rather than like the route was early.
        for _ in 0..<40 where !appState.planResolved {
            try? await Task.sleep(for: .milliseconds(100))
        }

        switch SampleRoute.current {
        case .chat, .aiChat, .call, .videoCall, .anonymousChat:
            // Asked for again if the first attempt came back empty-handed:
            // a cancelled fetch and a workspace with no conversations look
            // identical from here, and only one of them is worth waiting on.
            guard inboxPath.isEmpty else { return }
            var fetched: [Conversation]?
            for _ in 0..<10 {
                fetched = try? await Backend.current
                    .conversations(workspaceID: workspace.id, filter: .open)
                if !(fetched ?? []).isEmpty { break }
                try? await Task.sleep(for: .milliseconds(200))
            }
            guard let all = fetched, !all.isEmpty else { return }
            // `aiChat` picks a thread the AI still owns, so the composer's
            // AI state can be screenshotted too; `anonymousChat` picks one
            // whose visitor never gave a name.
            let wanted: Conversation?
            switch SampleRoute.current {
            case .aiChat: wanted = all.first { AIState.resolve($0) == .aiManaged }
            case .anonymousChat: wanted = all.first { ($0.contact?.name ?? "").isEmpty }
            default: wanted = all.first
            }
            guard let conversation = wanted else { return }
            inboxPath.append(conversation)

        case .contact:
            guard contactsPath.isEmpty, appState.contactsVisible,
                  let contact = try? await Backend.current.contacts(workspaceID: workspace.id).first
            else { return }
            select(.contacts)
            contactsPath.append(contact)

        case .contacts:
            if appState.contactsVisible { select(.contacts) }

        case .visitors:
            if appState.visitorsVisible { select(.visitors) }

        case .analytics:
            if appState.webAnalyticsVisible { select(.analytics) }

        case .settings:
            select(.settings)

        case .colleagueCall, .colleagueRing:
            CallManager.shared.showSample(incoming: SampleRoute.current == .colleagueRing)

        case .profile, .security, .notifications, .support, .supportOffline:
            // All of them live behind Settings, so the tab has to be selected
            // before the destination is pushed onto its stack.
            select(.settings)
            guard settingsPath.isEmpty else { return }
            switch SampleRoute.current {
            case .profile: settingsPath.append(SettingsRoute.profile)
            case .notifications: settingsPath.append(SettingsRoute.notifications)
            case .support, .supportOffline: settingsPath.append(SettingsRoute.support)
            default: settingsPath.append(SettingsRoute.security)
            }

        case .email, .emailThread:
            guard inboxPath.isEmpty, appState.emailInboxVisible else { return }
            inboxPath.append(InboxRoute.email)
            if SampleRoute.current == .emailThread {
                inboxPath.append(InboxRoute.emailThread(EmailThreadRef(id: "e-1")))
            }

        case .colleagues, .colleagueThread:
            guard inboxPath.isEmpty, appState.colleaguesVisible else { return }
            inboxPath.append(InboxRoute.colleagues)
            guard SampleRoute.current == .colleagueThread,
                  let first = try? await Backend.current
                      .colleagues(workspaceID: workspace.id).colleagues.first
            else { return }
            inboxPath.append(first)

        case .inbox, .login, .appLocked, .none:
            break
        }
        #endif
    }
}

/// Reserves room at the bottom of a scrollable screen for the floating bar,
/// so the last row can always be scrolled clear of it.
struct FloatingTabBarInset: ViewModifier {
    func body(content: Content) -> some View {
        content.safeAreaInset(edge: .bottom, spacing: 0) {
            Color.clear.frame(height: Theme.Size.floatingBarClearance)
        }
    }
}

extension View {
    /// Apply to any screen that scrolls under the floating tab bar.
    func floatingTabBarInset() -> some View {
        modifier(FloatingTabBarInset())
    }
}
