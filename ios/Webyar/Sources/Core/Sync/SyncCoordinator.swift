import Foundation
import Observation

/// Something that should make a screen read again — or show at once.
enum SyncEvent: Sendable, Equatable {
    /// A message arrived over realtime. `message` is the row when the
    /// envelope carried one that could be read, shown before the read that
    /// fills it in.
    case message(conversationID: String, message: Message?)
    /// A conversation changed (status, assignee, seen, tags…). Nil when the
    /// event did not say which.
    case conversationChanged(conversationID: String?)
    /// A push notification for a conversation arrived while the app was open,
    /// or was tapped. Push may be late, grouped or dropped, so it only ever
    /// starts a read; it is never taken as the message itself.
    case push(conversationID: String, messageID: String?)
    /// Back in front of the operator, or realtime back after a gap: events may
    /// have been missed. A cheap catch-up — a delta for an open thread, a
    /// revalidated list.
    case resync
    /// The saved copy was cleared or replaced: threads read whole.
    case reconcile
    /// The operator read a conversation on this phone. The server announces
    /// nothing when a message is marked seen, so the phone says so itself:
    /// the list's unread count and the Inbox tab's dot follow at once.
    case seen(conversationID: String)
    /// Something changed in one of this operator's team threads: a message
    /// either way, or a read. `peerID` is the colleague it is about; nil when
    /// the team channel has just (re)joined and anything may have been missed.
    case team(peerID: String?)
}

/// Where the local-first pieces meet: the store and the lists of the
/// account and workspace being worked in, realtime, and the app's lifecycle.
///
/// Screens never talk to SQLite or to the socket. They read the saved copy
/// through this, render it at once, and listen to `events()` for the moments
/// that should make them read again:
///
///     saved copy → screen → realtime / push / foreground → delta → merge
///
/// Its lifecycle rules are iOS's:
/// - **Active**: realtime connects; a catch-up read runs on return.
/// - **Background**: realtime disconnects at once. Nothing keeps a socket or
///   a timer alive; APNs is what reaches the operator there.
/// - **Inactive** (Control Centre, the app switcher, a system alert):
///   nothing changes — it is usually over in a second, and tearing a socket
///   down for it would cost a reconnect every time a notification is pulled
///   down.
@MainActor
@Observable
final class SyncCoordinator {
    static let shared = SyncCoordinator()

    /// Realtime is connected: screens relax their polling to a safety net.
    private(set) var realtimeConnected = false
    /// The operator's own team-chat channel is joined too: the colleagues
    /// list and an open team thread relax their polling the same way.
    private(set) var teamRealtimeConnected = false
    /// The scene is active.
    private(set) var isForeground = true
    /// Bumped on every change of account or workspace, so an answer that
    /// belongs to the previous one can be recognised and dropped.
    private(set) var scopeGeneration = 0
    /// The workspace open here has the mobile app off in its plan, and the
    /// app stands faded under the lock card (docs/operations/MOBILE_APP_PLAN.md):
    /// no realtime and no upkeep for it until the plan says otherwise. The
    /// screens that poll are not on screen then, so they do not either.
    private(set) var isSuspended = false

    @ObservationIgnored private(set) var scope: LocalStore.Scope?
    @ObservationIgnored private var stores: [LocalStore.Scope: LocalStore] = [:]
    @ObservationIgnored private(set) var lists: ConversationLists?
    @ObservationIgnored private var realtime: InboxRealtime?
    @ObservationIgnored private var continuations: [UUID: AsyncStream<SyncEvent>.Continuation] = [:]
    @ObservationIgnored private var supportContinuations: [UUID: AsyncStream<SupportSignal>.Continuation] = [:]
    @ObservationIgnored private var emailContinuations: [UUID: AsyncStream<EmailSignal>.Continuation] = [:]
    @ObservationIgnored private var teamCallContinuations: [UUID: AsyncStream<TeamCallSignal>.Continuation] = [:]
    @ObservationIgnored private let api: any WebyarAPI
    /// False for the sample backend: nothing of a screenshot run is kept.
    @ObservationIgnored private let persistent: Bool
    @ObservationIgnored private let storeRoot: URL?
    @ObservationIgnored private let startsRealtime: Bool
    @ObservationIgnored private var upkeep: Task<Void, Never>?
    @ObservationIgnored private var attachmentScopeHandOver: Task<Void, Never>?
    /// The stores last handed off to be closed. `endSession` waits on it
    /// before deleting the account's files, so a purge never removes a
    /// database out from under a close still writing to it.
    @ObservationIgnored private var closing: Task<Void, Never>?
    @ObservationIgnored private var backgroundedAt: Date?

    init(
        api: any WebyarAPI = Backend.current,
        persistent: Bool = !Backend.isSample,
        storeRoot: URL? = nil,
        startsRealtime: Bool = true
    ) {
        self.api = api
        self.persistent = persistent
        self.storeRoot = storeRoot
        self.startsRealtime = startsRealtime
    }

    // MARK: - Events

    /// Every event from now on, until the listener stops listening — which a
    /// SwiftUI `.task` does on its own when its view goes away.
    func events() -> AsyncStream<SyncEvent> {
        let id = UUID()
        let (stream, continuation) = AsyncStream.makeStream(of: SyncEvent.self, bufferingPolicy: .bufferingNewest(32))
        continuations[id] = continuation
        continuation.onTermination = { [weak self] _ in
            Task { @MainActor in self?.continuations[id] = nil }
        }
        return stream
    }

    func emit(_ event: SyncEvent) {
        for continuation in continuations.values { continuation.yield(event) }
    }

    var listenerCount: Int { continuations.count }

    /// Platform support's news, for the support screens only: it belongs to
    /// the platform team's workspace, never to the one open here, so it
    /// is not an inbox event. Also told when anything may have been missed
    /// (`SupportSignal.resync`): back in front of the operator, or the
    /// operator's channel back after a gap.
    func supportSignals() -> AsyncStream<SupportSignal> {
        let id = UUID()
        let (stream, continuation) = AsyncStream.makeStream(of: SupportSignal.self, bufferingPolicy: .bufferingNewest(8))
        supportContinuations[id] = continuation
        continuation.onTermination = { [weak self] _ in
            Task { @MainActor in self?.supportContinuations[id] = nil }
        }
        return stream
    }

    func emitSupport(_ signal: SupportSignal) {
        for continuation in supportContinuations.values { continuation.yield(signal) }
    }

    /// A connected mailbox changed — the inbox channel's
    /// `email_mailbox_changed`, an email push, or the app back in front of
    /// the operator — for the mailbox's screens and the strip's count. Not an
    /// inbox event: no conversation moved.
    func emailSignals() -> AsyncStream<EmailSignal> {
        let id = UUID()
        let (stream, continuation) = AsyncStream.makeStream(of: EmailSignal.self, bufferingPolicy: .bufferingNewest(8))
        emailContinuations[id] = continuation
        continuation.onTermination = { [weak self] _ in
            Task { @MainActor in self?.emailContinuations[id] = nil }
        }
        return stream
    }

    func emitEmail(_ signal: EmailSignal) {
        for continuation in emailContinuations.values { continuation.yield(signal) }
    }

    /// An email arrived by push while the app is open, or was tapped.
    func emailPushArrived(workspaceID: String, provider: String?) {
        emitEmail(EmailSignal(workspaceID: workspaceID, provider: provider))
    }

    /// A colleague call of this operator's changed, heard on their own
    /// channel — for `CallManager`, which reads the call again at once
    /// instead of at its next poll. Not an inbox event: nothing in any list
    /// moved.
    func teamCallSignals() -> AsyncStream<TeamCallSignal> {
        let id = UUID()
        let (stream, continuation) = AsyncStream.makeStream(of: TeamCallSignal.self, bufferingPolicy: .bufferingNewest(8))
        teamCallContinuations[id] = continuation
        continuation.onTermination = { [weak self] _ in
            Task { @MainActor in self?.teamCallContinuations[id] = nil }
        }
        return stream
    }

    func emitTeamCall(_ signal: TeamCallSignal) {
        for continuation in teamCallContinuations.values { continuation.yield(signal) }
    }

    // MARK: - Scope

    /// Who is signed in and where. Called by `AppState` the moment either
    /// changes, before anything is drawn for the new one.
    func sessionChanged(userID: String?, workspaceID: String?) {
        let next = userID.flatMap { user in workspaceID.map { LocalStore.Scope(userID: user, workspaceID: $0) } }
        guard next != scope else { return }
        let previous = scope
        stopRealtime()
        scope = next
        scopeGeneration += 1
        VisitorIntelCache.shared.use(workspaceID: next?.workspaceID)
        // In order: a sign-out and a sign-in a moment apart must reach the
        // attachment store in that order, never the other way round.
        let attachmentScope = next, previousHandOver = attachmentScopeHandOver
        attachmentScopeHandOver = Task {
            await previousHandOver?.value
            await AttachmentStore.shared.setScope(attachmentScope)
        }
        if previous?.userID != next?.userID {
            // Nothing decoded for one account is on hand for the next.
            ImageCache.shared.clearMemory()
            AttachmentPreviews.clear()
            closeStores()
        }
        guard let next else {
            lists = nil
            return
        }
        let workspaceID = next.workspaceID
        lists = ConversationLists(
            workspaceID: workspaceID,
            store: { [weak self] in self?.store(for: workspaceID) },
            fetch: { [api] filter, etag in
                try await api.conversations(workspaceID: workspaceID, filter: filter, etag: etag)
            }
        )
        if isForeground { startRealtime() }
        scheduleUpkeep()
    }

    /// The saved copy for `workspaceID`, if that is the workspace open now —
    /// never another's, whatever is open by the time a caller asks.
    func store(for workspaceID: String) -> LocalStore? {
        guard persistent, let scope, scope.workspaceID == workspaceID else { return nil }
        if let open = stores[scope] { return open }
        let store = LocalStore(scope: scope, root: storeRoot)
        stores[scope] = store
        return store
    }

    func lists(for workspaceID: String) -> ConversationLists? {
        guard let lists, lists.workspaceID == workspaceID else { return nil }
        return lists
    }

    /// Closes every open store, off the main actor. Returns the work so a
    /// caller that needs the files quiet — `endSession` — can wait for it;
    /// `sessionChanged` is synchronous and keeps it in `closing` instead.
    ///
    /// Chained on the previous close, so two account switches a moment apart
    /// still finish in order.
    @discardableResult
    private func closeStores() -> Task<Void, Never> {
        let open = Array(stores.values)
        stores = [:]
        let previous = closing
        let task = Task.detached(priority: .utility) {
            await previous?.value
            for store in open { await store.close() }
        }
        closing = task
        return task
    }

    // MARK: - Signing out

    /// The session ended. Memory of it goes at once; the saved copy on disk
    /// goes too when the operator chose to leave (`purge`), and stays for the
    /// same account's next sign-in when the session merely expired — it is
    /// in that account's own folder, and no other account can read it.
    func endSession(userID: String?, purge: Bool) async {
        sessionChanged(userID: nil, workspaceID: nil)
        await AttachmentStore.shared.clearMemory()
        ImageCache.shared.clearMemory()
        AttachmentPreviews.clear()
        VisitorIntelCache.shared.clear()
        guard purge, persistent, let userID else { return }
        // The sign-out above (or the one `AppState` made a moment earlier)
        // handed the stores to a close that may still be running.
        await closing?.value
        let root = storeRoot
        await Task.detached(priority: .utility) {
            LocalStore.removeUser(userID, root: root)
        }.value
        await AttachmentDiskCache.shared.removeUser(userID)
    }

    /// The operator is no longer in these workspaces: what this phone saved
    /// of them — messages, lists, files — goes, as it does for the whole
    /// account on a sign-out. Called once the server's own list says so, never
    /// after a failed read.
    func forgetWorkspaces(_ workspaceIDs: [String], userID: String) async {
        guard persistent, !workspaceIDs.isEmpty else { return }
        await closing?.value
        for workspaceID in workspaceIDs {
            let gone = LocalStore.Scope(userID: userID, workspaceID: workspaceID)
            guard gone != scope else { continue }
            // The open store when there is one, so nothing writes to it after.
            let store = stores.removeValue(forKey: gone) ?? LocalStore(scope: gone, root: storeRoot)
            await store.destroy()
            await AttachmentDiskCache.shared.removeWorkspace(gone)
        }
    }

    // MARK: - The mobile app off in the plan

    /// Set by `AppState` as the plan's mobile app switch locks or unlocks the
    /// app. Locking stops this workspace's realtime and upkeep at once;
    /// unlocking starts them again, with the catch-up read a return to the
    /// app gets. The session, the saved copy and the push device stay as they
    /// are, so unlocking is instant and needs no new permission.
    func setSuspended(_ suspended: Bool) {
        guard suspended != isSuspended else { return }
        isSuspended = suspended
        if suspended {
            stopRealtime()
            upkeep?.cancel()
            return
        }
        guard scope != nil, isForeground else { return }
        startRealtime()
        lists?.invalidate()
        emit(.resync)
        scheduleUpkeep()
    }

    // MARK: - Lifecycle

    func appBecameActive() {
        guard !isForeground || backgroundedAt != nil else { return }
        isForeground = true
        let wasAway = backgroundedAt != nil
        backgroundedAt = nil
        guard scope != nil else { return }
        startRealtime()
        if wasAway {
            lists?.invalidate()
            emit(.resync)
            emitSupport(SupportSignal(kind: SupportSignal.resync))
            if let workspaceID = scope?.workspaceID { emitEmail(EmailSignal(workspaceID: workspaceID, provider: nil)) }
        }
    }

    func appEnteredBackground() {
        isForeground = false
        backgroundedAt = Date()
        // No socket behind the operator's back: APNs is the way in from here.
        stopRealtime()
        upkeep?.cancel()
    }

    // MARK: - Push

    /// A notification for a conversation arrived while the app is open, or
    /// was tapped. It starts a read of that conversation and a revalidation
    /// of the list — nothing is reloaded whole because of it.
    func pushArrived(workspaceID: String?, conversationID: String, messageID: String?) {
        if let workspaceID, workspaceID != scope?.workspaceID { return }
        lists?.invalidate()
        emit(.push(conversationID: conversationID, messageID: messageID))
    }

    /// A colleague's message arrived by push while the app is open, or was
    /// tapped: the team lists and the Inbox tab's count read again, as they
    /// would for the same event over realtime.
    func teamPushArrived(workspaceID: String?, peerID: String) {
        if let workspaceID, workspaceID != scope?.workspaceID { return }
        emit(.team(peerID: peerID))
    }

    /// The platform's support team answered, heard by push. Whichever
    /// workspace the payload files it under: support is the same chat from
    /// every one of them.
    func supportPushArrived(threadID: String?) {
        emitSupport(SupportSignal(kind: SupportSignal.message, threadID: threadID))
    }

    // MARK: - Finding one conversation

    /// A conversation the open list may not have — a notification's. This
    /// session's lists first, then the saved copy, and only then one targeted
    /// read of that conversation (never every queue in turn).
    func conversation(id: String, workspaceID: String) async -> Conversation? {
        if let hit = lists(for: workspaceID)?.conversation(id: id) { return hit }
        if let saved = await store(for: workspaceID)?.conversation(id), saved.workspaceId == workspaceID { return saved }
        let generation = scopeGeneration
        guard let fetched = try? await api.conversation(id: id, workspaceID: workspaceID),
              fetched.workspaceId == workspaceID,
              generation == scopeGeneration
        else { return nil }
        await store(for: workspaceID)?.saveConversation(fetched)
        return fetched
    }

    // MARK: - Realtime

    private func startRealtime() {
        guard startsRealtime, !isSuspended, realtime == nil, let scope else { return }
        let connection = InboxRealtime(api: api, workspaceID: scope.workspaceID)
        connection.onEvent = { [weak self] event in self?.handle(event, from: scope.workspaceID) }
        connection.onConnectionChanged = { [weak self] up in
            guard let self, self.scope == scope else { return }
            self.realtimeConnected = up
            if up {
                // Events published before this socket was up were never seen:
                // one catch-up read covers them, first connection included.
                self.lists?.invalidate()
                self.emit(.resync)
            }
        }
        connection.onTeamEvent = { [weak self] event in
            guard let self, self.scope == scope else { return }
            self.emit(.team(peerID: event.peer(me: scope.userID)))
        }
        connection.onSupportEvent = { [weak self] signal in
            guard let self, self.scope == scope else { return }
            self.emitSupport(signal)
        }
        connection.onTeamCallEvent = { [weak self] signal in
            guard let self, self.scope == scope else { return }
            self.emitTeamCall(signal)
        }
        connection.onTeamConnectionChanged = { [weak self] up in
            guard let self, self.scope == scope else { return }
            self.teamRealtimeConnected = up
            // Team messages sent before the channel was joined were never
            // heard: one catch-up read covers them — and support's too.
            if up {
                self.emit(.team(peerID: nil))
                self.emitSupport(SupportSignal(kind: SupportSignal.resync))
            }
        }
        realtime = connection
        connection.start()
    }

    private func stopRealtime() {
        realtime?.onEvent = nil
        realtime?.onConnectionChanged = nil
        realtime?.onTeamEvent = nil
        realtime?.onSupportEvent = nil
        realtime?.onTeamCallEvent = nil
        realtime?.onTeamConnectionChanged = nil
        realtime?.stop()
        realtime = nil
        realtimeConnected = false
        teamRealtimeConnected = false
    }

    private func handle(_ event: RealtimeEvent, from workspaceID: String) {
        guard scope?.workspaceID == workspaceID, !event.needsNoRead else { return }
        if event.isMailboxChange {
            emitEmail(EmailSignal(workspaceID: workspaceID, provider: event.provider))
            return
        }
        // Before anyone reads again: no list read before this is handed out as current.
        lists?.invalidate()
        if event.isMessage, let conversationID = event.conversationID {
            emit(.message(conversationID: conversationID, message: event.message))
        } else {
            emit(.conversationChanged(conversationID: event.conversationID))
        }
    }

    // MARK: - Upkeep

    /// Pruning the store and trimming the files: off the main thread, at
    /// utility priority, a few seconds after the screen is up — never on the
    /// way to the first frame. Compaction waits for a phone not saving power.
    private func scheduleUpkeep() {
        guard persistent, !isSuspended, let scope else { return }
        upkeep?.cancel()
        let store = store(for: scope.workspaceID)
        upkeep = Task.detached(priority: .utility) {
            try? await Task.sleep(nanoseconds: 5_000_000_000)
            guard !Task.isCancelled else { return }
            let lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled
            await store?.prune(allowVacuum: !lowPower)
            await AttachmentDiskCache.shared.trim()
        }
    }

    // MARK: - Clearing

    /// Settings → Storage → Clear: the saved messages, lists, files and
    /// pictures on this phone. Not the server, not the session, not a
    /// preference. What is on screen stays, and is read again.
    func clearCache() async {
        // Every store that is open, not only this workspace's: one visited
        // earlier keeps its connection until the account changes.
        let open = Array(stores.values)
        let root = storeRoot
        await Task.detached(priority: .userInitiated) {
            LocalStore.removeAll(except: open.map { $0.url }, root: root)
        }.value
        for store in open { await store.reset() }
        await AttachmentDiskCache.shared.removeAll()
        await AttachmentStore.shared.clearMemory()
        ImageCache.shared.clearAll()
        AttachmentPreviews.clear()
        VisitorIntelCache.shared.clear()
        lists?.forget()
        emit(.reconcile)
    }

    /// What Settings shows: the saved conversations, the files, and the
    /// pictures, measured on disk.
    func storageUsage() async -> StorageUsage {
        let root = storeRoot
        let messages = await Task.detached(priority: .utility) { LocalStore.measure(root: root) }.value
        let files = await AttachmentDiskCache.shared.size()
        let pictures = Int64(ImageCache.shared.diskBytes)
        return StorageUsage(messages: messages, files: files, pictures: pictures)
    }
}

struct StorageUsage: Sendable, Equatable {
    var messages: Int64
    var files: Int64
    var pictures: Int64
    var total: Int64 { messages + files + pictures }
}
