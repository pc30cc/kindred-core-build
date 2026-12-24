import AppKit
import Observation
import SwiftUI

/// A place in the sidebar.
enum Route: Hashable, Sendable {
    case inbox(InboxFilter)
    case channel(String)
    case colleagues
    case contacts
    case visitors
    case calls
    case email
    case analytics

    var isInbox: Bool {
        switch self {
        case .inbox, .channel: return true
        default: return false
        }
    }

    /// Where the app opens, and where a page that went away leads: the inbox, or for a role without one
    /// the first section it has.
    static func home(_ plan: WorkspacePlan) -> Route {
        if plan.canUseInbox { return .inbox(.open) }
        if plan.teamChat { return .colleagues }
        if plan.contacts { return .contacts }
        if plan.visitors { return .visitors }
        if plan.callCenter { return .calls }
        // Nothing to open: the inbox's page says why.
        return .inbox(.open)
    }
}

/// The app's one set of services and its signed-in state: settings, the API,
/// translations, realtime, presence, notifications and updates — the Windows
/// app's `AppHost` and the session half of its `MainWindow`, in one
/// observable object that every view reads from the environment.
@MainActor
@Observable
final class AppModel {
    enum Phase { case launching, signedOut, signedIn }

    static let version = (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? "0.0.0"

    // MARK: Services

    var settings: AppSettings
    private(set) var strings: Strings
    @ObservationIgnored let client: ApiClient
    @ObservationIgnored let api: WebyarAPI
    @ObservationIgnored let notifier = Notifier()
    let updates = UpdateService()
    @ObservationIgnored private(set) var engagement: EngagementService!
    /// Super Admin → macOS app: the last answer kept on this Mac until the platform is asked again.
    private(set) var config = (AppModel.isSample ? nil : MacAppConfig.cached()) ?? .defaults
    /// The platform is being asked right now (the maintenance card's "Try again").
    private(set) var checkingPlatform = false

    // MARK: Session

    private(set) var phase: Phase = .launching
    var user: User?
    private(set) var account: Account?
    private(set) var workspaces: [Workspace] = []
    private(set) var workspace: Workspace?
    /// The workspace's plan as the server sent it.
    private(set) var workspacePlan = WorkspacePlan.loading
    /// What this operator may see: the plan, less what the platform switched off for the Mac app.
    var plan: WorkspacePlan { workspacePlan.limited(by: config.sections) }
    private(set) var presence: PresenceService?
    private(set) var callQueue: CallQueueWatcher?
    private(set) var realtimeConnected = false
    @ObservationIgnored private(set) var realtime: InboxRealtime?
    /// Realtime has been up before in this workspace: a new connection is a reconnect after a gap.
    @ObservationIgnored private var realtimeWasUp = false
    @ObservationIgnored private var teamRealtimeWasUp = false

    /// This operator's saved messages and lists for the open workspace (see LocalStore). Nil
    /// until both are known, and between workspaces.
    @ObservationIgnored private(set) var localStore: LocalStore?
    /// The workspace's conversation lists, one request for every reader.
    @ObservationIgnored private(set) var lists: ConversationLists?
    @ObservationIgnored private var memoryPressure: DispatchSourceMemoryPressure?
    @ObservationIgnored private var fileTrimTimer: Timer?

    /// Every realtime event.
    @ObservationIgnored let inboxEvents = Signal<InboxEvent>()
    /// Every nudge on the visitors channel.
    @ObservationIgnored let visitorEvents = Signal<JSONValue>()
    /// Team chat on this operator's own channel.
    @ObservationIgnored let teamEvents = Signal<TeamEvent>()
    /// The operator's own realtime channel is joined: team chat is pushed, and its polling relaxes.
    private(set) var teamRealtime = false
    /// Unread messages from colleagues, for the Colleagues badge and the Dock.
    private(set) var teamUnread = 0
    /// The colleague whose thread is on screen, so a message from them is not also notified.
    var visibleColleagueId: String?
    /// A colleague to open once the Colleagues page shows them (from a notification).
    var pendingColleague: String?
    /// Raised when `pendingColleague` is set, for a Colleagues page already on screen.
    @ObservationIgnored let colleagueRequests = Signal<String>()
    @ObservationIgnored private var teamWatcher: TeamWatcher?
    /// Mails that did not go out after their mailbox was gone, for the one opened next (EmailModel).
    @ObservationIgnored var unsentMail = UnsentMail()

    // MARK: Shell state

    var route: Route = .inbox(.open)
    /// A conversation to open once the inbox shows it (from a notification, a contact, a visitor).
    var pendingConversation: String?
    /// The conversation on screen right now.
    var visibleConversationId: String?
    /// The chat details floating over a thread in a narrow window (not saved).
    var detailsFloating = false
    /// The call center should select (or answer) this call when it appears.
    var pendingCall: (id: String, answer: Bool)?
    private(set) var isForeground = true
    /// SwiftUI's openSettings, handed over by the window (macOS 14 has no selector for it).
    @ObservationIgnored var showSettings: (() -> Void)?
    /// Opens the main window again after it was closed (the app kept running in the menu bar).
    @ObservationIgnored var reopenMainWindow: (() -> Void)?
    /// A notification clicked before the workspace was up.
    @ObservationIgnored private var pendingOpen: [String: String]?

    /// Brings the main window forward — reopening it if it was closed, which a closed SwiftUI
    /// window needs: it is no longer among NSApp.windows to bring forward.
    func showMainWindow() {
        NSApp.activate(ignoringOtherApps: true)
        let isMain: (NSWindow) -> Bool = { $0.identifier?.rawValue.hasPrefix("main") == true }
        if let main = NSApp.windows.first(where: { isMain($0) && ($0.isVisible || $0.isMiniaturized) }) {
            if main.isMiniaturized { main.deminiaturize(nil) }
            main.makeKeyAndOrderFront(nil)
        } else if let reopen = reopenMainWindow {
            reopen()
        } else {
            // Hidden at login before any view could hand over the way to reopen it.
            NSApp.windows.first(where: isMain)?.makeKeyAndOrderFront(nil)
        }
    }

    /// The main window is on screen (or in the Dock): somewhere a docked call can be shown.
    var hasMainWindow: Bool {
        NSApp.windows.contains { $0.identifier?.rawValue.hasPrefix("main") == true && ($0.isVisible || $0.isMiniaturized) }
    }
    /// Bumped by each workspace start and by sign-out, so a start still waiting on the plan knows it is stale.
    @ObservationIgnored private var openGeneration = 0

    private(set) var unread = 0
    private(set) var counts = SidebarCounts()
    private(set) var channels: [String] = []
    var visitorsOnline = 0
    private(set) var notificationsBlocked = false

    /// The call ringing in the banner, if any.
    private(set) var ringing: QueueEntry?
    /// A call a colleague handed to this operator, waiting for them to join it.
    private(set) var handedCall: CallSession?
    private(set) var joiningHandedCall = false
    private(set) var handedCallError: String?
    @ObservationIgnored private var handedSeen = Set<String>()
    @ObservationIgnored private var ringSince = Date()
    @ObservationIgnored private var ringTimer: Timer?
    /// The server treats a 45 s ring as missed.
    private let ringFor: TimeInterval = 45

    @ObservationIgnored private var countsPoller: Poller?
    @ObservationIgnored private var planPoller: Poller?
    @ObservationIgnored private var planAskedAt = Date.distantPast
    @ObservationIgnored private var platformTimer: Timer?
    @ObservationIgnored private var background: BackgroundNotifier?
    @ObservationIgnored private var channelsLoaded = false

    init() {
        let settings = AppSettings.load()
        self.settings = settings
        strings = Strings(settings.resolvedLanguage)
        Typeface.persian = settings.resolvedLanguage == .fa
        let origin = settings.apiOrigin.flatMap(URL.init(string:))
        #if DEBUG
        if DebugTools.sample {
            let config = URLSessionConfiguration.ephemeral
            config.protocolClasses = [SampleBackend.self]
            client = ApiClient(store: MemorySessionStore("sample"), origin: origin, appVersion: Self.version, session: URLSession(configuration: config))
        } else {
            client = ApiClient(store: KeychainSessionStore(), origin: origin, appVersion: Self.version)
        }
        #else
        client = ApiClient(store: KeychainSessionStore(), origin: origin, appVersion: Self.version)
        #endif
        api = WebyarAPI(client: client)
        AttachmentStore.shared.api = api
        engagement = EngagementService(app: self)
        client.onUnauthorized = { [weak self] in
            Task { @MainActor in self?.signedOut() }
        }
        notifier.onOpen = { [weak self] args in self?.open(from: args) }
        notifier.isRightToLeft = { [weak self] in self?.strings.isRightToLeft ?? false }
    }

    // MARK: Launch

    func start() async {
        // No permission prompt for notifications the platform does not allow.
        notifier.register(askPermission: config.system.notifications)
        FileCache.trimInBackground()
        SystemURLCache.emptyInBackground()
        startCacheUpkeep()
        Log.write("launch \(Self.version)")
        await refreshPlatform()
        guard client.hasSession else {
            needSignIn()
            return
        }
        do {
            user = try await api.currentUser()
            rememberStoreOwner()
            await enter()
        } catch let e as ApiError where e.failure == .unauthorized {
            client.discardSession()
            needSignIn()
        } catch {
            // Offline at launch: keep the session and show the shell, which retries on its own.
            Log.error("restore session", error)
            await enter()
        }
    }

    /// Asks the platform where it lives and what it wants of the Mac app; keeps the last good answers.
    func refreshPlatform() async {
        checkingPlatform = true
        defer { checkingPlatform = false }
        await client.refreshOrigin()
        let origin = client.origin.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if settings.apiOrigin != origin {
            settings.apiOrigin = origin
            saveSettings()
        }
        if let fetched = await MacAppConfig.fetch(client) {
            // Sample mode shares this Mac's defaults with the real app: keep nothing of its make-believe platform.
            if !Self.isSample { MacAppConfig.remember(fetched.raw) }
            applyPlatform(fetched.config, live: true)
            applyFirstLaunchDefaults()
        } else {
            applyPlatform(config, live: false)
        }
        schedulePlatformRefresh()
    }

    /// `live`: the platform answered just now, rather than this being the answer remembered from before.
    private func applyPlatform(_ next: MacAppConfig, live: Bool) {
        if next != config { config = next }
        updates.configure(config.update, live: live)
        applySystemIntegration()
        // A section the platform just switched off: back to the start, and no ringing for a desk that is gone.
        if !isAllowed(route) { route = Route.home(plan) }
        if !plan.callCenter {
            stopRinging()
            handedCall = nil
            handedCallError = nil
        }
    }

    /// Hourly; every minute while maintenance is on, so the notice clears promptly.
    private func schedulePlatformRefresh() {
        let every: TimeInterval = config.maintenance.enabled ? 60 : 3600
        if let t = platformTimer, t.isValid, t.timeInterval == every { return }
        platformTimer?.invalidate()
        platformTimer = Timer.scheduledTimer(withTimeInterval: every, repeats: true) { [weak self] _ in
            Task { await self?.refreshPlatform() }
        }
    }

    /// What the platform lets the app do on this Mac, applied to what is already there.
    private func applySystemIntegration() {
        let system = config.system
        updateBadge()
        if system.notifications {
            if !notifier.asked { notifier.register() }
        } else {
            notifier.clearDelivered()
            notificationsBlocked = false
        }
        // Not allowed to open at login: take back a login item registered earlier.
        if !system.launchAtLogin, !Self.isSample, LoginItem.isEnabled { LoginItem.set(false) }
    }

    /// Super Admin's defaults for a first launch: once, from the platform's
    /// first answer, and only on a Mac with no saved settings of its own.
    private func applyFirstLaunchDefaults() {
        guard !settings.platformDefaultsApplied else { return }
        let first = config.firstLaunch
        settings.platformDefaultsApplied = true
        settings.appearance = first.appearance
        settings.closeToMenuBar = first.closeToMenuBar
        saveSettings()
        applyAppearance()
        // "system" leaves the language to follow the Mac, as it already does.
        if let language = first.language, language != strings.language { setLanguage(language) }
        if first.launchAtLogin, config.system.launchAtLogin, !Self.isSample, !LoginItem.isEnabled { LoginItem.set(true) }
        Log.write("first-launch defaults applied")
    }

    /// Sample mode shares this Mac's login items and defaults with the real app: leave them alone there.
    static var isSample: Bool {
        #if DEBUG
        return DebugTools.sample
        #else
        return false
        #endif
    }

    // MARK: Platform switches

    /// Closing the window keeps the app running: the operator's choice, when there is a menu bar item to run in.
    /// Only with the menu bar item actually shown: otherwise the app would run on with no way back but the Dock.
    var closesToMenuBar: Bool { showsMenuBarItem && settings.closeToMenuBar }

    var showsMenuBarItem: Bool { config.system.menuBarExtra && settings.menuBarItem }

    /// Mac notifications: the operator's choice, when the platform allows them at all.
    var showsNotifications: Bool { config.system.notifications && settings.notifications }

    /// The Dock badge follows the unread count, unless the platform turned it off.
    /// Unread visitor messages and unread messages from colleagues.
    func updateBadge() {
        notifier.setBadge(config.system.dockBadge ? unread + teamUnread : 0)
    }

    func signIn(email: String, password: String, remember: Bool) async throws {
        user = try await client.login(email: email, password: password)
        rememberStoreOwner()
        if remember { SavedLogin.write(email: email, password: password) } else { SavedLogin.forget() }
        await enter()
    }

    /// After a sign-in or a restored session: pick the workspace and open the shell.
    func enter() async {
        var listed = false
        do {
            workspaces = try await api.workspaces()
            listed = true
            Log.write("workspaces: \(workspaces.count)")
        } catch let e as ApiError where e.failure != .unauthorized {
            Log.error("workspaces", e)
        } catch {
            return
        }
        // The saved one stands in only when the list could not be read (offline at launch): an
        // account the server says has no workspace must not open whichever this Mac used last.
        workspace = workspaces.first { $0.id == settings.workspaceId } ?? workspaces.first
            ?? (listed ? nil : settings.workspaceId.map { Workspace(id: $0, name: "") })
        if let ws = workspace, ws.id != settings.workspaceId {
            settings.workspaceId = ws.id
            saveSettings()
        }
        await openWorkspace()
    }

    /// Starts the chosen workspace: its plan first (briefly, so the sidebar does
    /// not show and then hide sections), then realtime, presence and the shell.
    private func openWorkspace() async {
        resetPlan()
        openGeneration += 1
        let gen = openGeneration
        // Wait for the plan up to five seconds, but never cancel it: on a slow link it must still
        // arrive, not leave the plan "loading" (sections hidden, calls not ringing) until the next poll.
        let plan = Task { await self.loadPlan() }
        await withTaskGroup(of: Void.self) { group in
            group.addTask { await plan.value }
            group.addTask { try? await Task.sleep(nanoseconds: 5_000_000_000) }
            await group.next()
            group.cancelAll()
        }
        // Signed out (which bumps the generation), or another workspace opened, while the plan was
        // awaited: this start is stale. Not a phase check — signing in starts from .signedOut.
        guard gen == openGeneration else { return }
        openLocalStore()
        startRealtime()
        await startPresence()
        // Signed out while presence started (a 401 elsewhere): nothing of this start may go on.
        guard gen == openGeneration else {
            stopPresence()
            return
        }
        startShell()
        phase = .signedIn
        engagement.start()
        engagement.refresh()
        // A notification clicked while the app was still starting.
        if let args = pendingOpen {
            pendingOpen = nil
            open(from: args)
        }
    }

    /// From the workspace menus: moving hangs up the call under way, so that is asked first.
    func requestSwitchWorkspace(_ ws: Workspace) async {
        guard ws.id != workspace?.id else { return }
        if CallCoordinator.shared.isBusy {
            let alert = NSAlert()
            alert.alertStyle = .warning
            alert.messageText = strings["switchWorkspaceOnCallTitle"]
            alert.informativeText = strings["switchWorkspaceOnCallBody"]
            alert.addButton(withTitle: strings["switchWorkspaceOnCallConfirm"])
            alert.addButton(withTitle: strings["cancel"])
            guard alert.runModal() == .alertFirstButtonReturn else { return }
        }
        await switchWorkspace(ws)
    }

    /// Moves to another of the operator's workspaces, as the web's workspace menu does.
    func switchWorkspace(_ ws: Workspace) async {
        guard ws.id != workspace?.id else { return }
        // A call belongs to the workspace it started in.
        CallCoordinator.shared.hangUpForQuit()
        stopShell()
        stopPresence()
        closeLocalStore()
        visitorsOnline = 0
        workspace = ws
        settings.workspaceId = ws.id
        saveSettings()
        unread = 0
        updateBadge()
        route = .inbox(.open)
        phase = .launching
        await openWorkspace()
    }

    /// Opening the workspace menu: bring the list up to date while it shows.
    func refreshWorkspaces() async {
        guard let fresh = try? await api.workspaces(), !fresh.isEmpty else { return }
        if fresh.map(\.id) != workspaces.map(\.id) || fresh != workspaces { workspaces = fresh }
        // Its name and logo too: the header reads them from here, and a launch before the network
        // was up left only the id.
        if let current = fresh.first(where: { $0.id == workspace?.id }), current != workspace { workspace = current }
    }

    #if DEBUG
    func debugSignOut() { client.discardSession(); signedOut() }
    #endif

    func signOut() async {
        // Signing out on purpose: this account's saved messages and files leave the Mac too.
        let leaving = user?.id ?? UserDefaults.standard.string(forKey: Self.storeOwnerKey)
        let store = localStore
        await CallCoordinator.shared.hangUpBeforeSignOut()
        await engagement.sayGoodbye()
        do {
            try await client.logout()
        } catch {
            // Offline: forget the session here anyway; the server lets it lapse.
            Log.error("logout", error)
            client.discardSession()
        }
        signedOut()
        await store?.destroy()
        await Task.detached(priority: .utility) {
            if let leaving { LocalStore.removeUser(leaving) }
            FileCache.clear()
        }.value
    }

    /// The server no longer knows this session (or the operator signed out).
    func signedOut() {
        guard phase != .signedOut else { return }
        // The server no longer takes this session: the next launch must go to sign-in, not an empty shell.
        client.discardSession()
        openGeneration += 1
        // Nothing would be left on screen to hang up with, and the microphone would stay live.
        CallCoordinator.shared.hangUpForQuit()
        stopShell()
        stopPresence()
        visitorsOnline = 0
        realtime?.stop()
        realtime = nil
        realtimeConnected = false
        teamRealtime = false
        visibleColleagueId = nil
        pendingColleague = nil
        engagement.stop()
        closeLocalStore()
        UserDefaults.standard.removeObject(forKey: Self.storeOwnerKey)
        // Nothing of this account stays in memory for whoever signs in next.
        AttachmentStore.shared.clearMemory()
        ImageStore.shared.clearMemory()
        // The copies of attachments and mail files opened in other apps (Attachments.open, EmailModel).
        try? FileManager.default.removeItem(at: FileManager.default.temporaryDirectory.appendingPathComponent(AppBrand.folder, isDirectory: true))
        user = nil
        account = nil
        workspace = nil
        workspaces = []
        pendingConversation = nil
        pendingCall = nil
        pendingOpen = nil
        unsentMail = UnsentMail()
        handedCall = nil
        handedCallError = nil
        stopRinging()
        // Message previews stay in Notification Center otherwise, for whoever uses this Mac next.
        notifier.clearDelivered()
        unread = 0
        updateBadge()
        route = .inbox(.open)
        needSignIn()
    }

    /// The sign-in page, where it can be seen: the menu bar item goes when signed out, and a window
    /// closed to the menu bar (or hidden at login) would leave the app with no way in.
    private func needSignIn() {
        phase = .signedOut
        if !hasMainWindow { showMainWindow() }
    }

    // MARK: Plan

    private func resetPlan() {
        workspacePlan = .loading
        members = nil
        profiles = [:]
        sessionProfiles = [:]
        sessionProfilesAsked = []
        channelsLoaded = false
        channels = []
        counts = SidebarCounts()
    }

    /// Fetches the plan again. The super admin can switch a feature at any
    /// time; a failure keeps the last good snapshot, and only a first failure
    /// leaves it unreadable — nothing gated shows then (fail closed, as on the
    /// web), and the plan poller asks again within 20 seconds.
    func loadPlan() async {
        guard let ws = workspace else { return }
        planAskedAt = Date()
        let next: WorkspacePlan
        do {
            next = try await api.plan(workspaceId: ws.id)
        } catch let e as ApiError where e.failure != .unauthorized {
            Log.error("plan", e)
            if workspacePlan.state == .loaded { return }
            next = .failed
        } catch {
            return
        }
        guard workspace?.id == ws.id else { return }
        // A blip on one of the side requests (the role, the AI or call-center switches) leaves it
        // nil: keep what was known for this workspace rather than hide an admin's pages.
        workspacePlan = next.with(role: next.role ?? workspacePlan.role,
                                  aiAgent: next.aiAgentEnabled ?? workspacePlan.aiAgentEnabled,
                                  aiAuto: next.aiAutoAnswer ?? workspacePlan.aiAutoAnswer,
                                  callCenter: next.callCenterVisible ?? workspacePlan.callCenterVisible,
                                  aiVisible: next.aiCustomerVisible ?? workspacePlan.aiCustomerVisible)
        // If the page on show just went away, or was never this role's: back to the start.
        if !isAllowed(route) { route = Route.home(plan) }
    }

    /// The plan poller's tick: every three minutes, or 20 seconds after it could not be read.
    private func loadPlanIfDue() async {
        let due: TimeInterval = workspacePlan.state == .failed ? 20 : 180
        guard Date().timeIntervalSince(planAskedAt) >= due - 1 else { return }
        await loadPlan()
    }

    func isAllowed(_ r: Route) -> Bool {
        switch r {
        case .contacts: return plan.contacts
        case .visitors: return plan.visitors
        case .calls: return plan.callCenter
        case .email: return plan.emailInbox
        case .analytics: return plan.webAnalytics
        case .colleagues: return plan.teamChat
        case .channel(let key): return plan.isAdmin && plan.channelInbox(key)
        case .inbox(.ai): return plan.canUseInbox && plan.aiQueue(automated: counts.automated)
        case .inbox(.needsHuman): return plan.canUseInbox && plan.needsHumanQueue
        case .inbox: return plan.canUseInbox
        }
    }

    // MARK: Realtime, presence

    func pollInterval(_ normal: TimeInterval) -> TimeInterval {
        realtimeConnected ? TimeInterval(config.pollWithRealtimeSeconds) : normal
    }

    /// The platform's normal list poll, relaxed while realtime is up.
    var listInterval: TimeInterval { pollInterval(TimeInterval(config.pollIntervalSeconds)) }

    private func startRealtime() {
        realtime?.stop()
        realtime = nil
        realtimeConnected = false
        teamRealtime = false
        guard let ws = workspace else { return }
        let rt = InboxRealtime(api: api, workspaceId: ws.id, allowed: { [weak self] in self?.config.realtimeEnabled ?? false })
        realtimeWasUp = false
        teamRealtimeWasUp = false
        rt.onEvent = { [weak self] e in
            // Before anyone reads again: no list read before this event is handed out as current.
            self?.lists?.invalidate()
            self?.inboxEvents.send(e)
        }
        rt.onVisitorEvent = { [weak self] v in self?.visitorEvents.send(v) }
        rt.onTeamEvent = { [weak self] e in self?.teamEvents.send(e) }
        rt.onTeamChannelChanged = { [weak self] up in
            guard let self else { return }
            self.teamRealtime = up
            guard up else { return }
            // With no inbox channel (a role without an Inbox) only this says that team chat came back after a gap.
            if self.teamRealtimeWasUp, !self.realtimeConnected { self.reconcile(reason: "team reconnect") }
            self.teamRealtimeWasUp = true
        }
        rt.onConnectionChanged = { [weak self] up in
            guard let self else { return }
            self.realtimeConnected = up
            // Back after a gap: events may have been missed, so everything reads again.
            if up {
                if self.realtimeWasUp { self.reconcile(reason: "reconnect") }
                self.realtimeWasUp = true
            }
        }
        rt.onPresenceJoined = { [weak self] in self?.presence?.kick() }
        realtime = rt
        rt.start()
    }

    // MARK: Profile photo

    enum AvatarError: Error { case unreadable, tooLarge }

    /// The operator's own photo, from a picked file: squared-off to at most 512 px and sent
    /// as JPEG, as small as the discs it fills; then the account is read again so every
    /// avatar of theirs changes at once.
    func uploadAvatar(from url: URL) async throws {
        let access = url.startAccessingSecurityScopedResource()
        defer { if access { url.stopAccessingSecurityScopedResource() } }
        guard let image = NSImage(contentsOf: url), let data = Self.avatarJPEG(image) else { throw AvatarError.unreadable }
        guard data.count <= 10 * 1024 * 1024 else { throw AvatarError.tooLarge }
        try await api.uploadAvatar(data: data, contentType: "image/jpeg", fileName: "avatar.jpg")
        await reloadAccount()
    }

    func removeAvatar() async throws {
        try await api.removeAvatar()
        await reloadAccount()
    }

    func reloadAccount() async {
        do { account = try await api.account() } catch { Log.error("account", error) }
    }

    /// The middle square of the picture, at most 512 px a side.
    nonisolated static func avatarJPEG(_ image: NSImage) -> Data? {
        guard let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else { return nil }
        let side = min(cg.width, cg.height)
        guard side > 0, let square = cg.cropping(to: CGRect(x: (cg.width - side) / 2, y: (cg.height - side) / 2, width: side, height: side)) else { return nil }
        let out = min(512, side)
        guard let ctx = CGContext(data: nil, width: out, height: out, bitsPerComponent: 8, bytesPerRow: 0,
                                  space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        // A transparent picture sits on white, not black.
        ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
        ctx.fill(CGRect(x: 0, y: 0, width: out, height: out))
        ctx.interpolationQuality = .high
        ctx.draw(square, in: CGRect(x: 0, y: 0, width: out, height: out))
        guard let scaled = ctx.makeImage() else { return nil }
        return NSBitmapImageRep(cgImage: scaled).representation(using: .jpeg, properties: [.compressionFactor: 0.88])
    }

    private func startPresence() async {
        stopPresence()
        do {
            account = try await api.account()
        } catch {
            Log.error("account", error)
        }
        guard let ws = workspace else { return }
        let p = PresenceService(app: self, workspaceId: ws.id)
        presence = p
        p.start()
        let q = CallQueueWatcher(app: self, workspaceId: ws.id)
        q.onRinging = { [weak self] entry in self?.ring(entry) }
        q.onActiveCalls = { [weak self] calls in self?.noticeHandedCalls(calls) }
        callQueue = q
        q.start()
    }

    private func stopPresence() {
        presence?.stop()
        presence = nil
        callQueue?.stop()
        callQueue = nil
        stopRinging()
        // A handed-over call belongs to the workspace (and operator) it came in for.
        handedCall = nil
        handedCallError = nil
        handedSeen = []
    }

    // MARK: Local-first cache

    /// Who the saved copy on this Mac belongs to, so a launch with no connection can show it.
    /// Only an id — never a token — and cleared on sign-out.
    static let storeOwnerKey = "localStore.owner"

    private func rememberStoreOwner() {
        guard let id = user?.id, !Self.isSample else { return }
        UserDefaults.standard.set(id, forKey: Self.storeOwnerKey)
    }

    /// Opens the saved copy of this account in this workspace, and the shared list reader.
    /// Offline at launch the account is not known yet: the last one that signed in on this
    /// Mac (whose session this is) stands in until the server says who it is.
    private func openLocalStore() {
        closeLocalStore()
        guard let ws = workspace else { return }
        let owner = user?.id ?? UserDefaults.standard.string(forKey: Self.storeOwnerKey)
        if let owner, !Self.isSample {
            let store = LocalStore(scope: .init(userId: owner, workspaceId: ws.id))
            localStore = store
            Task.detached(priority: .utility) {
                await store.prune()
                let n = await store.stats()
                Log.write("[store] open threads=\(n.threads) messages=\(n.messages) lists=\(n.lists)")
            }
        }
        let wsId = ws.id
        lists = ConversationLists(workspaceId: wsId, store: { [weak self] in
            // Only ever this workspace's file, whatever is open by the time a read lands.
            self?.localStore.flatMap { $0.scope.workspaceId == wsId ? $0 : nil }
        }, fetch: { [weak self] filter, etag in
            guard let self else { throw CancellationError() }
            return try await self.api.conversations(workspaceId: wsId, filter: filter, etag: etag)
        })
    }

    private func closeLocalStore() {
        if let store = localStore { Task.detached { await store.close() } }
        localStore = nil
        lists = nil
    }

    /// The saved copy for `workspaceId`, if that is the workspace open now.
    func store(for workspaceId: String) -> LocalStore? {
        localStore.flatMap { $0.scope.workspaceId == workspaceId ? $0 : nil }
    }

    /// Everything reads from the server again, threads whole.
    func reconcile(reason: String) {
        Log.write("[sync] reconcile \(reason)")
        lists?.invalidate()
        inboxEvents.send(InboxEvent(type: InboxEvent.reconciled))
    }

    /// Settings → Storage → Clear: the saved messages, lists, files and pictures on this Mac.
    /// Nothing on the server, and not the session. What is on screen stays and reads again.
    func clearLocalCache() async {
        let keep = localStore
        await Task.detached(priority: .userInitiated) {
            FileCache.clear()
            LocalStore.removeAll(except: keep?.url)
        }.value
        await keep?.reset()
        AttachmentStore.shared.clearMemory()
        ImageStore.shared.clearMemory()
        lists?.forget()
        reconcile(reason: "cache cleared")
    }

    /// The file cache is trimmed while the app runs, not only at launch; memory is given back
    /// when macOS asks for it.
    private func startCacheUpkeep() {
        fileTrimTimer?.invalidate()
        fileTrimTimer = Timer.scheduledTimer(withTimeInterval: CachePolicy.fileCacheTrimInterval, repeats: true) { _ in
            FileCache.trimInBackground()
        }
        let source = DispatchSource.makeMemoryPressureSource(eventMask: [.warning, .critical], queue: .main)
        source.setEventHandler {
            MainActor.assumeIsolated {
                AttachmentStore.shared.releaseMemory()
                ImageStore.shared.clearMemory()
            }
        }
        source.resume()
        memoryPressure = source
    }

    // MARK: Shell pollers

    private func startShell() {
        // Never two sets of pollers: a replaced poller would keep running on its own.
        stopShell()
        guard let ws = workspace else { return }
        countsPoller = Poller("sidebar counts", interval: { 15 }) { [weak self] in try await self?.loadSidebar(ws.id) }
        countsPoller?.start()
        // The super admin can change the plan at any time, and nothing announces it:
        // ask again every three minutes, and whenever the window comes forward. A plan
        // that could not be read hides everything gated, so then ask again after 20 seconds.
        planPoller = Poller("plan", interval: { 20 }) { [weak self] in await self?.loadPlanIfDue() }
        planPoller?.start()
        let bg = BackgroundNotifier(app: self, workspaceId: ws.id)
        bg.onUnread = { [weak self] n in
            self?.unread = n
            self?.updateBadge()
        }
        background = bg
        bg.start()
        let team = TeamWatcher(app: self, workspaceId: ws.id)
        team.onUnread = { [weak self] n in
            guard let self, self.teamUnread != n else { return }
            self.teamUnread = n
            self.updateBadge()
        }
        teamWatcher = team
        team.start()
        Task { await refreshNotificationPermission() }
    }

    private func stopShell() {
        countsPoller?.stop()
        countsPoller = nil
        planPoller?.stop()
        planPoller = nil
        background?.stop()
        background = nil
        teamWatcher?.stop()
        teamWatcher = nil
        teamUnread = 0
    }

    /// Team chat changed here (a thread was read): the badge follows at once.
    func kickTeam() { teamWatcher?.kick() }

    private func loadSidebar(_ workspaceId: String) async throws {
        counts = try await api.sidebarCounts(workspaceId: workspaceId)
        // Launched offline: who is signed in is still unknown, and "assign to me", handed calls
        // and the "assigned" notices all need it.
        if user == nil, let me = try? await api.currentUser() {
            user = me
            // Opened offline with the last account's copy: if the session turns out to be
            // someone else's, that copy goes at once.
            if let store = localStore, store.scope.userId != me.id {
                Log.write("[store] owner changed, reopening")
                closeLocalStore()
                rememberStoreOwner()
                openLocalStore()
                reconcile(reason: "owner")
            } else {
                rememberStoreOwner()
            }
        }
        // "Other inboxes" is for owners and admins only, as on the web.
        guard !channelsLoaded, plan.isAdmin else { return }
        channelsLoaded = true
        do {
            channels = try await api.pluginInboxes(workspaceId: workspaceId)
        } catch let e as ApiError where [401, 403, 404].contains(e.status ?? 0) {
            // Everyone else simply has no "Other inboxes".
        } catch {
            // Offline or a server error: ask again on the next round.
            channelsLoaded = false
        }
    }

    func kickBackground() { background?.kick() }

    // MARK: Opening things

    /// Opens a conversation in the inbox, from anywhere.
    func openConversation(_ id: String) {
        guard plan.canUseInbox else { return }
        pendingConversation = id
        if !route.isInbox { route = .inbox(.open) }
    }

    /// Shows a section by name: inbox, contacts, visitors, calls, colleagues.
    func openPage(_ page: String?) {
        let target: Route
        switch page {
        case "contacts": target = .contacts
        case "visitors": target = .visitors
        case "calls": target = .calls
        case "colleagues": target = .colleagues
        case "email": target = .email
        case "analytics": target = .analytics
        case "settings": showSettings?(); return
        default: target = .inbox(.open)
        }
        // A section the plan or Super Admin has switched off since the notice went out stays hidden.
        route = isAllowed(target) ? target : Route.home(plan)
    }

    func openCall(_ id: String, answer: Bool) {
        if ringing?.callSessionId == id { stopRinging() }
        guard isAllowed(.calls) else { return }
        pendingCall = (id, answer)
        route = .calls
    }

    /// A notification was clicked.
    func open(from args: [String: String]) {
        showMainWindow()
        // Still starting (a click that launched the app): opened once the workspace is up. Signed
        // out, a notice from before belongs to nobody on screen now.
        guard phase == .signedIn else {
            if phase == .launching { pendingOpen = args }
            return
        }
        // A notice from another workspace opens there, not under the one on show now.
        if let wsId = args["workspace"], !wsId.isEmpty, wsId != workspace?.id {
            // Moving would hang up the call under way: a click on an old notice is no reason to.
            guard !CallCoordinator.shared.isBusy else {
                CallCoordinator.shared.showCallPage()
                return
            }
            guard let target = workspaces.first(where: { $0.id == wsId }) else { return }
            Task {
                await switchWorkspace(target)
                if workspace?.id == wsId { open(from: args) }
            }
            return
        }
        if let conversation = args["conversation"] {
            openConversation(conversation)
        } else if let colleague = args["colleague"] {
            guard plan.teamChat else { return }
            pendingColleague = colleague
            route = .colleagues
            colleagueRequests.send(colleague)
        } else if args["page"] == "calls", let call = args["call"] {
            openCall(call, answer: false)
        } else if let page = args["page"] {
            openPage(page)
        }
    }

    // MARK: Incoming call banner

    private func ring(_ entry: QueueEntry) {
        // No desk, no calls: nothing to ring for.
        guard ringing == nil, plan.callCenter else { return }
        ringing = entry
        ringSince = Date()
        if settings.notificationSound { Chime.play() }
        ringTimer?.invalidate()
        ringTimer = Timer.scheduledTimer(withTimeInterval: 2.5, repeats: true) { [weak self] t in
            Task { @MainActor in
                guard let self else { t.invalidate(); return }
                // Keep ringing like a phone until someone acts, then fall silent but leave the banner up.
                if self.ringing == nil || Date().timeIntervalSince(self.ringSince) > self.ringFor { t.invalidate(); return }
                if self.settings.notificationSound && !CallCoordinator.shared.isBusy { Chime.play() }
            }
        }
    }

    /// The caller hung up, or a colleague answered: the banner goes with the call.
    /// Run after every read of the line (not from a view: with the window closed to the menu bar
    /// the banner would never go, and a banner left up keeps every later call from ringing).
    func syncRinging() {
        guard let r = ringing, let q = callQueue else { return }
        if !q.queue.contains(where: { $0.callSessionId == r.callSessionId }) {
            stopRinging()
            ringNext(excluding: r.callSessionId)
        }
    }

    /// The next caller still waiting, and new enough to ring for (one that came in while another
    /// rang was not rung, and is only known by the line now).
    private func ringNext(excluding id: String) {
        guard let q = callQueue else { return }
        let now = Date()
        if let next = q.queue.first(where: { $0.callSessionId != id && ($0.createdAt.map { now.timeIntervalSince($0) < ringFor } ?? false) }) {
            ring(next)
        }
    }

    // MARK: Calls handed over by a colleague

    /// A transfer leaves the call assigned to this operator and live, with the colleague
    /// still in the room until this operator joins; the banner offers to join it.
    private func noticeHandedCalls(_ calls: [CallSession]) {
        guard let me = user?.id else { return }
        let handed = calls.filter { c in
            c.assignedAgentId == me && c.transferFromAgentId != nil && c.transferFromAgentId != me
        }
        // Handed back or over: should it come to me again, that is a new handover.
        handedSeen.formIntersection(handed.map(\.id))
        let mine = handed.filter { CallCoordinator.shared.activeCallId != $0.id }
        // Over, or joined from somewhere else: the banner goes.
        if let h = handedCall, !mine.contains(where: { $0.id == h.id }) {
            handedCall = nil
            handedCallError = nil
        }
        guard handedCall == nil, let fresh = mine.first(where: { !handedSeen.contains($0.id) }) else { return }
        handedSeen.insert(fresh.id)
        Log.write("[calls] handed over \(fresh.id)")
        handedCall = fresh
        handedCallError = nil
        if settings.notificationSound { Chime.play() }
        if showsNotifications, !isForeground {
            let from = fresh.transferFromAgentId.map { memberName($0) } ?? ""
            notifier.show(title: strings["callHandedTitle"], body: from.isEmpty ? CallNames.caller(fresh, fallbackId: fresh.id, strings) : strings.get("callHandedFrom", "name", from),
                          silent: true, arguments: ["page": "calls", "workspace": workspace?.id ?? ""])
        }
    }

    /// Still signed in and on this workspace: what an answer that was awaited must check before
    /// it joins anything (the room would open behind another workspace, or the sign-in page).
    func isCurrent(_ workspaceId: String) -> Bool {
        phase == .signedIn && workspace?.id == workspaceId
    }

    /// A call accepted for a workspace this Mac has since left: nobody will join it from here, so
    /// it is ended rather than left assigned to this operator, as hanging up on the switch would
    /// have done had the room been open. Signed out, there is no session to tell the server with.
    func abandonAcceptedCall(workspaceId: String, callId: String) {
        Log.write("[calls] accepted \(callId) after leaving its workspace: ending it")
        guard phase == .signedIn else { return }
        Task {
            do { try await api.endCall(workspaceId: workspaceId, callId: callId) } catch { Log.error("end abandoned call", error) }
        }
    }

    /// Joins the handed-over call: the desk's accept gives this operator a token for the same room.
    func joinHandedCall() async {
        guard let c = handedCall, let ws = workspace, !joiningHandedCall else { return }
        guard CallCoordinator.shared.beginAnswering() else {
            handedCallError = strings["ccOnCall"]
            return
        }
        joiningHandedCall = true
        handedCallError = nil
        defer {
            joiningHandedCall = false
            CallCoordinator.shared.endAnswering()
        }
        do {
            let accept = try await api.acceptCall(workspaceId: ws.id, callId: c.id)
            // Signed out or moved to another workspace while the answer was on its way.
            guard isCurrent(ws.id) else {
                abandonAcceptedCall(workspaceId: ws.id, callId: c.id)
                return
            }
            guard accept.connect?.supported == true else {
                handedCallError = strings["ccAcceptedNoMediaHint"]
                return
            }
            handedCall = nil
            CallCoordinator.shared.joinAccepted(app: self, accept: accept, call: c, callId: c.id)
        } catch {
            Log.error("join handed call", error)
            handedCallError = ErrorText.of(error, strings)
        }
    }

    func dismissHandedCall() {
        handedCall = nil
        handedCallError = nil
    }

    #if DEBUG
    /// A sample call in the banner, for DebugTools.
    func debugRing() {
        ring(QueueEntry(id: "q-debug", callSessionId: "cs-debug", channel: "voice", createdAt: Date(),
                        callSession: CallSession(id: "cs-debug", callType: "voice", visitorName: "Ayşe Yılmaz", visitorEmail: "ayse@example.com.tr", pageTitle: "Pricing — Webyar")))
    }
    #endif

    func stopRinging() {
        ringTimer?.invalidate()
        ringTimer = nil
        ringing = nil
    }

    func rejectRinging() async {
        guard let entry = ringing, let ws = workspace else { return }
        ringTimer?.invalidate()
        do {
            try await api.rejectCall(workspaceId: ws.id, callId: entry.callSessionId)
        } catch {
            Log.error("reject call", error)
        }
        // A poll during the reject may already have moved the banner on to the next caller.
        guard ringing?.callSessionId == entry.callSessionId else { return }
        stopRinging()
        ringNext(excluding: entry.callSessionId)
        callQueue?.kick()
    }

    // MARK: Window

    func setForeground(_ on: Bool) {
        let cameForward = on && !isForeground
        isForeground = on
        if on { presence?.noteInteraction() }
        // What the plan offers may have changed while the app was behind other windows.
        if cameForward, Date().timeIntervalSince(planAskedAt) > 30 {
            planAskedAt = Date()
            Task { await loadPlan() }
            // The photo and logo links come from the storage provider, which Super Admin can change:
            // read them again so the old host is not kept for the whole session.
            if phase == .signedIn {
                Task {
                    await reloadAccount()
                    await refreshWorkspaces()
                }
            }
        }
    }

    func noteInteraction() { presence?.noteInteraction() }

    // MARK: Settings

    func saveSettings() { settings.save() }

    func setLanguage(_ language: Language) {
        settings.language = language.code
        // A choice of the operator's own: the platform's first-launch default no longer applies.
        settings.platformDefaultsApplied = true
        saveSettings()
        Self.forgetSplitFrames()
        strings = Strings(language)
        Typeface.persian = language == .fa
        engagement.refresh()
        background?.kick()
    }

    /// Column frames AppKit saved for the split view. Forgotten at launch and
    /// before the shell is rebuilt for another language: frames saved in one
    /// direction lay the columns out wrongly in the other.
    static func forgetSplitFrames() {
        for key in UserDefaults.standard.dictionaryRepresentation().keys where key.hasPrefix("NSSplitView Subview Frames") {
            UserDefaults.standard.removeObject(forKey: key)
        }
    }

    func setAppearance(_ appearance: Appearance) {
        settings.appearance = appearance
        settings.platformDefaultsApplied = true
        saveSettings()
        applyAppearance()
    }

    func applyAppearance() {
        switch settings.appearance {
        case .light: NSApp.appearance = NSAppearance(named: .aqua)
        case .dark: NSApp.appearance = NSAppearance(named: .darkAqua)
        case .system: NSApp.appearance = nil
        }
    }

    // MARK: People

    @ObservationIgnored private var members: [WorkspaceMember]?
    @ObservationIgnored private var membersAt = Date.distantPast
    @ObservationIgnored private var membersLoading = false
    /// Bumped when the member list arrives, so names drawn from it refresh.
    private(set) var membersVersion = 0

    /// The workspace's people, cached for ten minutes: names for "assigned to" and the transfer menu.
    func loadMembers() async throws -> [WorkspaceMember] {
        guard let ws = workspace else { return [] }
        if let members, Date().timeIntervalSince(membersAt) < 600 { return members }
        let list = try await api.members(workspaceId: ws.id)
        guard workspace?.id == ws.id else { return list }
        members = list
        membersAt = Date()
        membersVersion += 1
        return list
    }

    /// A colleague's name from the cache, or empty when it is not loaded yet.
    func memberName(_ userId: String) -> String {
        _ = membersVersion
        if members == nil, workspace != nil, !membersLoading {
            membersLoading = true
            Task {
                _ = try? await loadMembers()
                membersLoading = false
            }
        }
        return members?.first { $0.userId == userId }?.displayName ?? ""
    }

    /// Who "assigned to" names: nobody, you, or a colleague.
    func assigneeName(_ userId: String?, youKey: String = "assignedToYou") -> String {
        guard let userId else { return strings["unassigned"] }
        if userId == user?.id { return strings[youKey] }
        return memberName(userId)
    }

    @ObservationIgnored private var profiles: [String: VisitorProfile] = [:]
    @ObservationIgnored private var profilesAt = Date.distantPast

    /// Adds each visitor's OS, country and city to a page of conversations,
    /// as the web inbox does (one batched call). Known profiles are reused;
    /// the whole set is refreshed every two minutes.
    func withVisitorProfiles(_ list: [Conversation]) async -> [Conversation] {
        guard let ws = workspace, !list.isEmpty else { return list }
        let stale = Date().timeIntervalSince(profilesAt) > 120
        let wanted = list.map(\.id).filter { stale || profiles[$0] == nil }
        if !wanted.isEmpty {
            let got = await api.visitorProfiles(workspaceId: ws.id, conversationIds: wanted)
            profiles.merge(got) { _, b in b }
            if stale { profilesAt = Date() }
        }
        return list.map { c in
            guard let p = profiles[c.id] else { return c }
            var c = c
            c.visitorOs = p.device?.os
            c.visitorDevice = p.device?.device
            c.visitorCountryCode = p.geo?.countryCode
            c.visitorCountryName = p.geo?.country
            c.visitorCity = p.geo?.city
            c.visitorRegion = p.geo?.region
            return c
        }
    }

    // MARK: Callers' devices

    /// A caller's OS and country by visitor session, for the call center's faces;
    /// a session in `sessionProfilesAsked` but not here has none to give.
    private(set) var sessionProfiles: [String: VisitorProfile] = [:]
    private(set) var sessionProfilesAsked: Set<String> = []
    @ObservationIgnored private var sessionProfilesWanted: Set<String> = []
    @ObservationIgnored private var sessionProfilesTask: Task<Void, Never>?

    /// Asks for a caller's device once; the faces on screen in the same moment go in one call, as the web desk does.
    func wantSessionProfile(_ sessionId: String?) {
        guard let id = sessionId, !id.isEmpty, !sessionProfilesAsked.contains(id) else { return }
        sessionProfilesWanted.insert(id)
        guard sessionProfilesTask == nil else { return }
        sessionProfilesTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 150_000_000)
            await self?.loadSessionProfiles()
        }
    }

    private func loadSessionProfiles() async {
        defer { sessionProfilesTask = nil }
        let ids = Array(sessionProfilesWanted)
        sessionProfilesWanted = []
        guard let ws = workspace, !ids.isEmpty else { return }
        let got = await api.sessionProfiles(workspaceId: ws.id, sessionIds: ids)
        sessionProfiles.merge(got) { _, b in b }
        sessionProfilesAsked.formUnion(ids)
        // Asked for while this batch was out.
        if !sessionProfilesWanted.isEmpty {
            sessionProfilesTask = Task { [weak self] in await self?.loadSessionProfiles() }
        }
    }

    // MARK: Me

    var myName: String {
        if let n = account?.profile?.fullName, !n.isEmpty { return n }
        if let n = user?.fullName, !n.isEmpty { return n }
        return user?.email ?? strings["account"]
    }

    var myState: String { presence?.state ?? PresenceState.offline }

    func presenceLabel(_ state: String) -> String {
        switch state {
        case PresenceState.active: return strings["presenceActive"]
        case PresenceState.away: return strings["presenceAway"]
        case PresenceState.disconnected: return strings["presenceDisconnected"]
        default: return strings["presenceOffline"]
        }
    }

    func setInvisible(_ invisible: Bool) async -> String? {
        guard let presence, presence.isInvisible != invisible else { return nil }
        do {
            try await presence.setInvisible(invisible)
            return nil
        } catch {
            Log.error("set status", error)
            return ErrorText.of(error, strings)
        }
    }

    /// The operator's state as a line: the state, and why when the schedule keeps them offline.
    var myStatusLine: String {
        var parts = [presenceLabel(myState)]
        if let reason = presence?.offScheduleReason {
            parts.append(strings[reason == "day_disabled" ? "presenceDayOff" : "presenceOutsideSchedule"])
        } else if presence?.isInvisible == true {
            parts.append(strings["statusInvisible"])
        }
        return parts.joined(separator: " · ")
    }

    /// Turns the weekly schedule off, so visitors see the operator whenever they are not invisible.
    func turnScheduleOff() async -> String? {
        guard let presence else { return nil }
        do {
            try await presence.setScheduleEnabled(false)
            return nil
        } catch {
            Log.error("schedule off", error)
            return ErrorText.of(error, strings)
        }
    }

    func refreshNotificationPermission() async {
        let allowed = await notifier.refreshAuthorization()
        notificationsBlocked = showsNotifications && !allowed
    }
}
