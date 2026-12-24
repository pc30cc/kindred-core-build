import Foundation
import Observation

/// The conversation list for the queue or channel picked in the sidebar,
/// and the open conversation beside it — the Windows app's InboxPage.
@MainActor
@Observable
final class InboxModel {
    @ObservationIgnored private unowned let app: AppModel
    @ObservationIgnored private var poller: Poller?
    @ObservationIgnored private var events: Signal<InboxEvent>.Token?
    @ObservationIgnored private var generation = 0

    private(set) var filter: InboxFilter = .open
    private(set) var channel: String?
    private(set) var conversations: [Conversation] = []
    private(set) var loading = true
    private(set) var error: String?
    var search = ""

    /// The open conversation's thread; replaced when another one is picked.
    private(set) var chat: ChatModel?
    /// Each conversation's half-written reply, and its replies still on their way or failed, kept while the
    /// operator moves between threads: a reply that fails after they have moved on is there, with Retry,
    /// when they come back.
    @ObservationIgnored private var outboxes: [String: ChatOutbox] = [:]
    var selectedId: String? { chat?.id }

    init(app: AppModel) {
        self.app = app
    }

    func start() {
        guard poller == nil else { return }
        poller = Poller("inbox", interval: { [weak self] in self?.app.listInterval ?? 15 }) { [weak self] in try await self?.load() }
        poller?.start()
        events = app.inboxEvents.subscribe { [weak self] _ in self?.poller?.kick() }
    }

    /// The thread open when the queue changed, to close once the new queue shows it is not there.
    @ObservationIgnored private var closeIfNotListed: String?

    private func closeChat() {
        chat?.close()
        chat = nil
        app.visibleConversationId = nil
    }

    func stop() {
        poller?.stop()
        poller = nil
        events?.cancelNow()
        chat?.close()
    }

    func refresh() { poller?.kick() }

    /// Switches to one of the inboxes in the sidebar: a queue/status,
    /// optionally narrowed to one channel ("Other inboxes"), as the web does.
    /// The inbox is off screen (another page): its open thread is not "visible", so
    /// its new messages are notified and not marked seen.
    func hide() {
        if app.visibleConversationId == chat?.id { app.visibleConversationId = nil }
        // Nobody is there to stop it: a recording is dropped, as the colleagues page does.
        chat?.stopRecording(keep: false)
    }

    func show(_ route: Route) {
        start()
        if let id = chat?.id { app.visibleConversationId = id }
        let (f, ch): (InboxFilter, String?) = {
            switch route {
            case .inbox(let f): return (f, nil)
            case .channel(let key): return (.open, key)
            default: return (.open, nil)
            }
        }()
        guard f != filter || ch != channel else { return }
        filter = f
        channel = ch
        // The thread open in the old queue closes if the new one does not list it (checked when it loads),
        // rather than staying beside an empty or unrelated list.
        closeIfNotListed = chat?.id
        generation += 1
        conversations = []
        loading = true
        error = nil
        poller?.kick()
    }

    var title: String {
        let s = app.strings
        if let channel { return Display.channelLabel(channel, s) }
        switch filter {
        case .ai: return s["navInboxAi"]
        case .needsHuman: return s["navInboxNeedsHuman"]
        case .pending: return s["navInboxPending"]
        case .resolved: return s["navInboxResolved"]
        case .spam: return s["navInboxSpam"]
        case .open: return s["navInboxOpen"]
        }
    }

    /// The list on show: the loaded page, narrowed by the search box.
    var visible: [Conversation] {
        let q = search.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return conversations }
        let s = app.strings
        return conversations.filter { c in
            Display.conversationName(c, s).localizedCaseInsensitiveContains(q)
                || Display.preview(c.lastMessage, me: app.user?.id, visitor: c.contacts?.name, s).localizedCaseInsensitiveContains(q)
                || (c.contacts?.email?.localizedCaseInsensitiveContains(q) ?? false)
        }
    }

    var unreadConversations: Int { conversations.filter { ($0.unreadCount ?? 0) > 0 }.count }

    private func load() async throws {
        guard let ws = app.workspace, let lists = app.lists, lists.workspaceId == ws.id else { return }
        let gen = generation
        defer { if gen == generation { loading = false } }
        // Never this role's to read (WorkspacePlan.inboxRoles): the page says so instead.
        guard app.plan.canUseInbox else {
            conversations = []
            error = nil
            return
        }
        // Nothing on show yet (a launch, another queue): the list saved on this Mac first, while the server is asked.
        if conversations.isEmpty, let saved = await lists.cached(filter), !saved.isEmpty, gen == generation, conversations.isEmpty {
            apply(saved)
            loading = false
        }
        do {
            var list = try await lists.fetch(filter)
            guard gen == generation else { return } // the inbox changed while this was loading
            list = await app.withVisitorProfiles(list)
            guard gen == generation else { return }
            apply(list)
            if let id = closeIfNotListed {
                closeIfNotListed = nil
                // `conversations`, not what was fetched: a channel's inbox shows only its own part of the open queue.
                if chat?.id == id, !conversations.contains(where: { $0.id == id }) { closeChat() }
            }
            error = nil
        } catch let e as ApiError where e.failure != .unauthorized {
            guard gen == generation else { throw e }
            // Offline with a list on show: say it is the saved copy rather than show an error over it.
            error = e.failure == .transport && !conversations.isEmpty ? app.strings["offlineSavedCopy"] : ErrorText.of(e, app.strings)
            throw e
        }
    }

    private func apply(_ list: [Conversation]) {
        conversations = list
            .filter { channel == nil || $0.channelKey == channel }
            .sorted { ($0.lastActivity ?? .distantPast) > ($1.lastActivity ?? .distantPast) }
        if let chat, let c = conversations.first(where: { $0.id == chat.id }) { chat.update(c) }
        if let pending = app.pendingConversation {
            app.pendingConversation = nil
            open(pending)
        }
    }

    // MARK: Selection

    func select(_ id: String?, fromKeyboard: Bool = false) {
        guard let id else { return }
        guard id != chat?.id else { return }
        if let c = conversations.first(where: { $0.id == id }) {
            openChat(id: id, conversation: c, focusComposer: !fromKeyboard)
        } else {
            open(id)
        }
    }

    /// Opens a conversation, e.g. from a notification, even when it is not in the current list.
    func open(_ id: String) {
        // Already open: keep its draft, file and outbox. It was asked for, so it stays whatever the queue lists.
        guard id != chat?.id else {
            closeIfNotListed = nil
            return
        }
        if let c = conversations.first(where: { $0.id == id }) {
            openChat(id: id, conversation: c)
            return
        }
        openChat(id: id, conversation: nil)
        Task { await find(id) }
    }

    private func openChat(id: String, conversation: Conversation?, focusComposer: Bool = true) {
        chat?.close()
        // Only threads with something half-written, still out or failed keep an outbox.
        outboxes = outboxes.filter { !$0.value.isEmpty }
        let outbox = outboxes[id] ?? ChatOutbox()
        outboxes[id] = outbox
        let model = ChatModel(app: app, id: id, conversation: conversation, outbox: outbox)
        model.focusComposerOnOpen = focusComposer
        model.onChanged = { [weak self] in
            self?.poller?.kick()
            self?.app.kickBackground()
        }
        model.onReleasedByAi = { [weak self] in
            self?.app.lists?.invalidate()
            Task { await self?.find(id) }
        }
        chat = model
        app.visibleConversationId = id
        model.start()
    }

    /// A conversation outside the list on show (a notification, another queue):
    /// the queues are searched for it so the header, the AI state and the
    /// actions are right, not just the messages.
    private func find(_ id: String) async {
        guard let ws = app.workspace else { return }
        guard let lists = app.lists, lists.workspaceId == ws.id else { return }
        for f in [InboxFilter.ai, .open, .pending, .resolved, .spam] {
            do {
                let list = try await lists.fetch(f)
                guard let hit = list.first(where: { $0.id == id }) else { continue }
                guard chat?.id == id else { return }
                let enriched = await app.withVisitorProfiles([hit])
                if chat?.id == id { chat?.update(enriched[0]) }
                return
            } catch {
                Log.error("find conversation", error)
                return
            }
        }
    }
}
