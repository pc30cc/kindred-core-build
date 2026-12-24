import AppKit
import Foundation
import Observation

/// A file picked for an outgoing email, uploaded (staged) as soon as it is added.
struct OutgoingAttachment: Identifiable, Equatable {
    let id = UUID()
    var name: String
    var mime: String
    var size: Int64
    var staged: StagedEmailAttachment?
    var failed = false

    static func == (a: OutgoingAttachment, b: OutgoingAttachment) -> Bool {
        a.id == b.id && a.staged == b.staged && a.failed == b.failed
    }
}

/// How a reply goes out.
enum ReplyMode: String, CaseIterable, Identifiable {
    case reply, replyAll, forward
    var id: String { rawValue }
}

/// The addresses of the reply box, as typed.
struct ReplyAddresses: Equatable {
    var to = "", cc = "", bcc = ""
}

/// What is in the reply box under a thread.
struct ReplyDraft {
    var mode: ReplyMode = .reply
    var text = ""
    var attachments: [OutgoingAttachment] = []
    var addresses = ReplyAddresses()

    /// Nothing written and nothing attached: the addresses alone follow the thread.
    var isEmpty: Bool { text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && attachments.isEmpty }

    func isSameMail(as other: ReplyDraft) -> Bool {
        text.trimmingCharacters(in: .whitespacesAndNewlines) == other.text.trimmingCharacters(in: .whitespacesAndNewlines)
            && attachments.map(\.id) == other.attachments.map(\.id)
    }

    /// What stays of it once `sent` has gone out: the words and the files added since.
    func added(since sent: ReplyDraft) -> ReplyDraft {
        var left = self
        left.text = ChatOutbox.typed(since: sent.text.trimmingCharacters(in: .whitespacesAndNewlines), in: text)
        left.attachments.removeAll { file in sent.attachments.contains { $0.id == file.id } }
        return left
    }
}

/// Half-written replies, each kept for its own thread while another one is open.
struct ReplyDrafts {
    private var byThread: [String: ReplyDraft] = [:]

    mutating func keep(_ draft: ReplyDraft, for thread: String) {
        byThread[thread] = draft.isEmpty ? nil : draft
    }

    mutating func take(_ thread: String) -> ReplyDraft? { byThread.removeValue(forKey: thread) }

    /// It went after its thread was left: only what was added since stays.
    mutating func sent(_ draft: ReplyDraft, in thread: String) {
        if let kept = byThread[thread] { keep(kept.added(since: draft), for: thread) }
    }

    /// It failed after its thread was left: there again, unless something newer already is.
    mutating func failed(_ draft: ReplyDraft, in thread: String) {
        if byThread[thread] == nil { keep(draft, for: thread) }
    }

    /// A file finished uploading (or failed) after its thread was left.
    mutating func update(_ item: OutgoingAttachment) {
        for (thread, draft) in byThread {
            if let i = draft.attachments.firstIndex(where: { $0.id == item.id }) { byThread[thread]?.attachments[i] = item }
        }
    }

    /// Hands them all over, when their mailbox goes: nothing is left here to tell a file on its way of its end.
    mutating func takeAll() -> [(thread: String, draft: ReplyDraft)] {
        defer { byThread = [:] }
        return byThread.map { thread, kept in
            var draft = kept
            for i in draft.attachments.indices where draft.attachments[i].staged == nil { draft.attachments[i].failed = true }
            return (thread, draft)
        }
    }
}

/// A new email as its window has it.
struct NewMailDraft {
    var to = "", cc = "", bcc = "", subject = "", text = ""
    var files: [OutgoingAttachment] = []

    /// What stays of it once `sent` has gone out: the words and the files added since, or all of it when
    /// it is for someone else by then. Nil when that is nothing.
    func added(since sent: NewMailDraft) -> NewMailDraft? {
        guard to == sent.to, cc == sent.cc, bcc == sent.bcc, subject == sent.subject else { return self }
        var left = self
        left.text = ChatOutbox.typed(since: sent.text.trimmingCharacters(in: .whitespacesAndNewlines), in: text)
        left.files.removeAll { file in sent.files.contains { $0.id == file.id } }
        return left.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && left.files.isEmpty ? nil : left
    }
}

/// Mails that had not gone out when the place they were written in was gone: a new one's window closed,
/// the app's window closed, another workspace opened. They are the session's, not a mailbox's: the one
/// opened next in that workspace hands them back.
struct UnsentMail {
    private var new: [(workspace: String, draft: NewMailDraft)] = []
    private var replies: [(workspace: String, thread: String, draft: ReplyDraft)] = []
    private var notices: [String: String] = [:]
    /// What each mail goes out under until it is known to have gone. A day: one that failed waits in its
    /// box until the operator comes back to it.
    var ids = SendIds(keep: 86_400)

    mutating func keep(_ draft: NewMailDraft, in workspace: String) { new.append((workspace, draft)) }

    /// The new mail waiting longest, handed back once.
    mutating func takeNew(in workspace: String) -> NewMailDraft? {
        guard let i = new.firstIndex(where: { $0.workspace == workspace }) else { return nil }
        return new.remove(at: i).draft
    }

    mutating func keep(_ draft: ReplyDraft, for thread: String, in workspace: String) { replies.append((workspace, thread, draft)) }

    /// The reply of a thread waiting longest, handed back once.
    mutating func takeReply(_ thread: String, in workspace: String) -> ReplyDraft? {
        guard let i = replies.firstIndex(where: { $0.workspace == workspace && $0.thread == thread }) else { return nil }
        return replies.remove(at: i).draft
    }

    /// What the mailbox is to say when it is opened next.
    mutating func say(_ message: String, in workspace: String) { notices[workspace] = message }

    mutating func takeNotice(in workspace: String) -> String? { notices.removeValue(forKey: workspace) }
}

/// The workspace mailbox (the web console's email inbox, and the Windows
/// app's EmailPage): folders, search and pages of threads on the left; the
/// open thread with reply, reply all and forward on the right; a window to
/// write a new email.
@MainActor
@Observable
final class EmailModel {
    static let maxAttachment: Int64 = 25 * 1024 * 1024

    @ObservationIgnored private unowned let app: AppModel
    @ObservationIgnored private var poller: Poller?
    @ObservationIgnored private var generation = 0

    private(set) var threads: [EmailThreadSummary] = []
    private(set) var nextBefore: String?
    private(set) var loading = true
    private(set) var loadingMore = false
    private(set) var error: String?
    private(set) var connection: MailboxConnection?
    private(set) var connectionChecked = false

    var folder: EmailFolder = .all {
        didSet { if folder != oldValue { reload() } }
    }
    var search = ""
    @ObservationIgnored private var searchTask: Task<Void, Never>?
    /// The query the list is built for. Only the debounce changes it, so a poll or ⌘R while the operator
    /// is still typing refreshes what is shown instead of mixing a half-typed search into it.
    @ObservationIgnored private var appliedSearch = ""

    // The open thread
    private(set) var selectedId: String?
    @ObservationIgnored private var replyDrafts = ReplyDrafts()
    private(set) var detail: EmailThreadDetail?
    private(set) var detailLoading = false
    private(set) var detailError: String?
    @ObservationIgnored private var openings = 0

    // The reply box under the open thread
    var replyMode: ReplyMode = .reply {
        didSet { if replyMode != oldValue { fillAddresses() } }
    }
    var replyAddresses = ReplyAddresses()
    /// The addresses came back with a half-written reply: opening its thread leaves them as they were.
    @ObservationIgnored private var addressesKept = false
    var replyText = ""
    var replyAttachments: [OutgoingAttachment] = []
    private(set) var sending = false
    /// The reply being sent: its send says what becomes of it.
    @ObservationIgnored private var outgoing: (thread: String, draft: ReplyDraft)?
    var notice: (severity: Banner.Severity, message: String)?

    // A new email
    var composing = false
    /// The compose window on show, if any: a mail's failure is said there only while it is still open.
    @ObservationIgnored private(set) var composeWindow: UUID?
    /// The app's window was closed or another workspace opened: this mailbox is not shown again.
    @ObservationIgnored private var closed = false
    /// Whose mailbox this is.
    @ObservationIgnored private let owner: (user: String?, workspace: String?)

    init(app: AppModel) {
        self.app = app
        owner = (app.user?.id, app.workspace?.id)
        #if DEBUG
        Self.debugCurrent = self
        #endif
    }

    #if DEBUG
    /// The live mailbox, for the debug command file.
    nonisolated(unsafe) static weak var debugCurrent: EmailModel?
    #endif

    func start() {
        closed = false
        if let ws = app.workspace, let said = app.unsentMail.takeNotice(in: ws.id) { notice = (.error, said) }
        guard poller == nil else { return }
        // A mailbox is not a chat: a minute between looks is plenty, and ⌘R is there.
        poller = Poller("email", interval: { 60 }) { [weak self] in try await self?.load() }
        poller?.start()
        Task { await checkConnection() }
        // A search typed just before the section was left never reached its debounce.
        applySearch()
    }

    func stop() {
        poller?.stop()
        poller = nil
        searchTask?.cancel()
    }

    /// The pages are let go: a mail still on its way has no box here to come back to, and the replies
    /// written here wait for the mailbox opened next.
    func close() {
        closed = true
        stop()
        keepReply()
        selectedId = nil
        detail = nil
        let replies = replyDrafts.takeAll()
        guard let workspace = owner.workspace, owner.user == app.user?.id else { return }
        for (thread, draft) in replies {
            if let outgoing, outgoing.thread == thread, outgoing.draft.isSameMail(as: draft) { continue }
            app.unsentMail.keep(draft, for: thread, in: workspace)
        }
    }

    func refresh() { poller?.kick() }

    private func reload() {
        generation += 1
        threads = []
        nextBefore = nil
        loading = true
        error = nil
        poller?.kick()
    }

    /// Searches as the operator types, a moment after they stop.
    func searchChanged() {
        searchTask?.cancel()
        searchTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 400_000_000)
            guard !Task.isCancelled, let self else { return }
            self.applySearch()
        }
    }

    private func applySearch() {
        let q = search.trimmingCharacters(in: .whitespaces)
        guard q != appliedSearch else { return }
        appliedSearch = q
        reload()
    }

    private func checkConnection() async {
        guard let ws = app.workspace else { return }
        let fresh = await app.api.mailboxConnection(workspaceId: ws.id)
        connectionChecked = true
        // A check that failed leaves what was known.
        guard let fresh else { return }
        // Filled in before the mailbox's own address was known, and not edited since: filled in again without it.
        let untouched = detail != nil && replyAddresses == threadAddresses
        connection = fresh
        if untouched { fillAddresses() }
    }

    private func load() async throws {
        guard let ws = app.workspace else { return }
        let gen = generation
        defer { if gen == generation { loading = false } }
        do {
            let page = try await app.api.emailThreads(workspaceId: ws.id, folder: folder, search: appliedSearch)
            guard gen == generation else { return }
            let merged = Self.merge(threads, fresh: page.threads ?? [], hasMore: page.nextBefore != nil)
            threads = merged.threads
            // Only while nothing past the first page is loaded does its cursor apply; after "Load more"
            // (to the end or not) the deeper cursor stands, or a poll would send the list back to page two.
            if !merged.keptOlder { nextBefore = page.nextBefore }
            error = nil
            // The mailbox answers, so one is connected: its address is asked for again if it is not known yet.
            if connectionChecked, connection?.connected != true { Task { await checkConnection() } }
        } catch let e as ApiError where e.failure != .unauthorized {
            // 409: no mailbox connected — shown as its own empty state, not an error.
            if e.status == 409 {
                connection = MailboxConnection(connected: false)
                threads = []
                error = nil
                return
            }
            error = ErrorText.of(e, app.strings)
            throw e
        }
    }

    func loadMore() {
        guard let ws = app.workspace, let before = nextBefore, !loadingMore else { return }
        loadingMore = true
        let gen = generation
        Task {
            defer { loadingMore = false }
            do {
                let page = try await app.api.emailThreads(workspaceId: ws.id, folder: folder, search: appliedSearch, before: before)
                guard gen == generation else { return }
                let known = Set(threads.map(\.id))
                threads = Self.sorted(threads + (page.threads ?? []).filter { !known.contains($0.id) })
                nextBefore = page.nextBefore
            } catch {
                Log.error("email more", error)
            }
        }
    }

    /// A fresh first page over what is loaded, and whether any thread past it was kept.
    static func merge(_ loaded: [EmailThreadSummary], fresh: [EmailThreadSummary], hasMore: Bool) -> (threads: [EmailThreadSummary], keptOlder: Bool) {
        let freshIds = Set(fresh.map(\.id))
        // Everything already loaded that the fresh page does not carry and that is older than it: new mail
        // pushes the old first page's tail down, and dropping a fixed count would lose it. One missing from
        // within the page's span no longer belongs in this folder or search; with no next page, none do.
        let oldest = hasMore ? fresh.map { $0.lastMessageAt ?? .distantPast }.min() : nil
        let older = loaded.filter { t in
            guard let oldest, !freshIds.contains(t.id) else { return false }
            return (t.lastMessageAt ?? .distantPast) <= oldest
        }
        return (Self.sorted(fresh + older), !older.isEmpty)
    }

    private static func sorted(_ list: [EmailThreadSummary]) -> [EmailThreadSummary] {
        list.sorted { ($0.lastMessageAt ?? .distantPast) > ($1.lastMessageAt ?? .distantPast) }
    }

    var unreadCount: Int { threads.filter(\.unread).count }

    /// Only when the server said so; a check that failed says nothing about the mailbox.
    var notConnected: Bool { connection?.connected == false && threads.isEmpty && appliedSearch.isEmpty }

    // MARK: Reading

    func select(_ id: String?) {
        guard let id, id != selectedId else { return }
        keepReply()
        selectedId = id
        detail = nil
        detailError = nil
        // Half-written, or failed after the operator had moved on: a reply comes back in its own thread.
        let kept = replyDrafts.take(id) ?? app.workspace.flatMap { app.unsentMail.takeReply(id, in: $0.id) }
        let draft = kept ?? ReplyDraft()
        replyText = draft.text
        replyAttachments = draft.attachments
        replyMode = draft.mode
        replyAddresses = draft.addresses
        addressesKept = kept != nil
        notice = nil
        Task { await openThread(id, markRead: true) }
    }

    /// The open thread is being left: what is in its reply box waits for it.
    private func keepReply() {
        guard let id = selectedId else { return }
        replyDrafts.keep(written, for: id)
    }

    /// What the reply box holds now.
    private var written: ReplyDraft {
        ReplyDraft(mode: replyMode, text: replyText, attachments: replyAttachments, addresses: replyAddresses)
    }

    private func openThread(_ id: String, markRead: Bool) async {
        guard let ws = app.workspace else { return }
        // Only the latest read counts: the thread may have been left and opened again before this one answers.
        openings += 1
        let opening = openings
        detailLoading = true
        defer { if opening == openings { detailLoading = false } }
        do {
            let d = try await app.api.emailThread(workspaceId: ws.id, threadId: id)
            guard selectedId == id, opening == openings else { return }
            detail = d
            if addressesKept { addressesKept = false } else { fillAddresses() }
            if markRead, threads.first(where: { $0.id == id })?.unread == true {
                try? await app.api.setEmailRead(workspaceId: ws.id, threadId: id, isRead: true)
                patch(id) { $0.isRead = true }
            }
        } catch {
            Log.error("email thread", error)
            if selectedId == id, opening == openings { detailError = ErrorText.of(error, app.strings) }
        }
    }

    var selected: EmailThreadSummary? { threads.first { $0.id == selectedId } ?? detail?.thread }

    private func patch(_ id: String, _ change: (inout EmailThreadSummary) -> Void) {
        if let i = threads.firstIndex(where: { $0.id == id }) { change(&threads[i]) }
        if var t = detail?.thread, t.id == id {
            change(&t)
            detail?.thread = t
        }
    }

    func toggleStar(_ id: String) {
        guard let ws = app.workspace else { return }
        let starred = !(threads.first { $0.id == id }?.starred ?? detail?.thread?.starred ?? false)
        patch(id) { $0.isStarred = starred }
        Task {
            do {
                try await app.api.setEmailStarred(workspaceId: ws.id, threadId: id, starred: starred)
                if folder == .starred && !starred { threads.removeAll { $0.id == id } }
            } catch {
                Log.error("email star", error)
                patch(id) { $0.isStarred = !starred }
            }
        }
    }

    func setRead(_ id: String, _ isRead: Bool) {
        guard let ws = app.workspace else { return }
        patch(id) { $0.isRead = isRead }
        if !isRead && selectedId == id {
            // As on Windows: marking the open thread unread closes it.
            keepReply()
            selectedId = nil
            detail = nil
        }
        Task {
            do {
                try await app.api.setEmailRead(workspaceId: ws.id, threadId: id, isRead: isRead)
            } catch {
                Log.error("email read", error)
                patch(id) { $0.isRead = !isRead }
            }
        }
    }

    // MARK: Replying

    private var myAddress: String? { (connection?.emailAddress ?? app.user?.email)?.lowercased() }

    /// Who a reply goes to: the other side of the thread (everyone for reply all).
    func replyRecipients(_ mode: ReplyMode) -> (to: [EmailAddress], cc: [EmailAddress]) {
        guard let d = detail else { return ([], []) }
        let me = myAddress
        let messages = (d.messages ?? []).sorted { ($0.sentAt ?? .distantPast) < ($1.sentAt ?? .distantPast) }
        func notMe(_ a: EmailAddress) -> Bool { a.email.lowercased() != me && !a.email.isEmpty }
        func unique(_ list: [EmailAddress]) -> [EmailAddress] {
            var seen = Set<String>()
            return list.filter { seen.insert($0.id).inserted }
        }
        switch mode {
        case .forward:
            return ([], [])
        case .reply:
            if let last = messages.last(where: { !$0.isOutbound }) { return ([last.from].filter(notMe), []) }
            if let last = messages.last { return (unique(last.to.filter(notMe)), []) }
            return (unique((d.thread?.participants ?? []).filter(notMe)), [])
        case .replyAll:
            guard let last = messages.last else { return (unique((d.thread?.participants ?? []).filter(notMe)), []) }
            let to = unique(([last.isOutbound ? nil : last.from].compactMap { $0 } + last.to).filter(notMe))
            let cc = unique(last.cc.filter(notMe)).filter { c in !to.contains(where: { $0.id == c.id }) }
            return (to, cc)
        }
    }

    private var threadAddresses: ReplyAddresses {
        let r = replyRecipients(replyMode)
        return ReplyAddresses(to: r.to.map(\.email).joined(separator: ", "), cc: r.cc.map(\.email).joined(separator: ", "))
    }

    /// The addresses follow the mode, as every mail app does.
    private func fillAddresses() {
        replyAddresses = threadAddresses
        addressesKept = false
    }

    func subject(for mode: ReplyMode) -> String {
        let base = (detail?.thread?.subject ?? selected?.subject ?? "").trimmingCharacters(in: .whitespaces)
        let prefix = mode == .forward ? "Fwd:" : "Re:"
        if base.lowercased().hasPrefix(prefix.lowercased()) { return base }
        return base.isEmpty ? prefix : "\(prefix) \(base)"
    }

    /// The original, quoted under a forward.
    func forwardedText() -> String {
        guard let last = (detail?.messages ?? []).max(by: { ($0.sentAt ?? .distantPast) < ($1.sentAt ?? .distantPast) }) else { return "" }
        let s = app.strings
        let body = last.textBody ?? EmailHTML.plainText(last.htmlBody ?? "")
        var lines = ["", "", "---------- \(s["emailForwarded"]) ----------",
                     "\(s["emailFrom"]): \(last.fromAddress ?? "")"]
        if let at = last.sentAt { lines.append("\(s["emailDate"]): \(Display.dateTime(at, s))") }
        lines.append("\(s["emailSubject"]): \(detail?.thread?.subject ?? "")")
        let to = last.to.map(\.email).joined(separator: ", ")
        if !to.isEmpty { lines.append("\(s["emailTo"]): \(to)") }
        lines.append("")
        lines.append(body)
        return lines.joined(separator: "\n")
    }

    /// The same mail tried again keeps its id, whichever box it was written in.
    private func send(workspaceId: String, threadId: String?, to: [EmailAddress], cc: [EmailAddress], bcc: [EmailAddress],
                      subject: String, body: String, attachments: [StagedEmailAttachment]) async throws {
        let people = [to, cc, bcc].map { $0.map(\.email) }
        // A staged file's key may be the file itself, so only its hash is held.
        let files = attachments.map { "\($0.filename) \($0.storageKey.hashValue)" }
        var mail = [workspaceId, threadId ?? "", subject, body]
        mail += people.map { $0.joined(separator: ",") }
        mail += files
        try await app.api.sendEmail(workspaceId: workspaceId, threadId: threadId, to: people[0], cc: people[1], bcc: people[2],
                                    subject: subject, body: body, attachments: attachments, clientRequestId: app.unsentMail.ids.id(for: mail, files: files))
        app.unsentMail.ids.sent(mail)
    }

    func sendReply(to: [EmailAddress], cc: [EmailAddress], bcc: [EmailAddress]) {
        guard let ws = app.workspace, let threadId = detail?.thread?.id ?? selectedId else { return }
        let s = app.strings
        let text = replyText.trimmingCharacters(in: .whitespacesAndNewlines)
        let mode = replyMode
        guard !text.isEmpty, !to.isEmpty, !sending, replyAttachments.allSatisfy({ $0.staged != nil }) else { return }
        sending = true
        let draft = ReplyDraft(mode: mode, text: replyText, attachments: replyAttachments, addresses: replyAddresses)
        let body = mode == .forward ? text + forwardedText() : text
        let staged = replyAttachments.compactMap(\.staged)
        let subject = self.subject(for: mode)
        let me = app.user?.id
        outgoing = (threadId, draft)
        Task {
            defer {
                sending = false
                outgoing = nil
            }
            do {
                // A forward starts a new conversation with its new recipient.
                try await send(workspaceId: ws.id, threadId: mode == .forward ? nil : threadId, to: to, cc: cc, bcc: bcc,
                               subject: subject, body: body, attachments: staged)
                // Only the thread it was written in: another one may be open, with its own draft, by now.
                if selectedId == threadId {
                    // Words and files added while it was on its way are the next mail.
                    let left = written.added(since: draft)
                    replyText = left.text
                    replyAttachments = left.attachments
                    addressesKept = !left.isEmpty
                    notice = (.success, s["emailSent"])
                    await openThread(threadId, markRead: false)
                } else {
                    replyDrafts.sent(draft, in: threadId)
                }
                poller?.kick()
            } catch {
                Log.error("email reply", error)
                guard me == app.user?.id else { return }
                // Its own box still has it while its thread is open; left, it is given back there.
                if closed {
                    app.unsentMail.keep(draft, for: threadId, in: ws.id)
                } else if selectedId != threadId {
                    replyDrafts.failed(draft, in: threadId)
                }
                let onShow = !closed && app.route == .email && selectedId == threadId
                notSent(error, kept: onShow ? nil : s.get("emailDraftKept", "subject", subject), workspaceId: ws.id)
            }
        }
    }

    /// Says that a mail did not go out: in the mailbox, and in a notification that leads back to it when
    /// another section, or no window, is on show.
    private func notSent(_ error: Error, kept: String?, workspaceId: String) {
        let s = app.strings
        let why = ErrorText.of(error, s)
        let message = ["\(s["emailSendFailed"]) — \(why)", kept].compactMap { $0 }.joined(separator: "\n")
        if closed { app.unsentMail.say(message, in: workspaceId) } else { notice = (.error, message) }
        guard closed || app.route != .email, app.showsNotifications else { return }
        app.notifier.show(title: s["emailSendFailed"], body: [why, kept].compactMap { $0 }.joined(separator: "\n"),
                          silent: !app.settings.notificationSound, arguments: ["page": "email", "workspace": workspaceId])
    }

    /// The compose window opened: a new mail that did not go out after its own was closed is in it again.
    func composeOpened(_ window: UUID) -> NewMailDraft? {
        guard composeWindow != window else { return nil }
        composeWindow = window
        return app.workspace.flatMap { app.unsentMail.takeNew(in: $0.id) }
    }

    /// It closed, or its section was left with it.
    func composeClosed(_ window: UUID) {
        guard composeWindow == window else { return }
        composeWindow = nil
        composing = false
    }

    /// A new email from the compose window. Returns the words of a failure while that window is open;
    /// one that fails after it closed is kept for the next.
    func sendNew(_ draft: NewMailDraft, from window: UUID) async -> String? {
        guard let ws = app.workspace else { return app.strings["offlineBody"] }
        let me = app.user?.id
        do {
            try await send(workspaceId: ws.id, threadId: nil,
                           to: EmailAddress.parse(draft.to), cc: EmailAddress.parse(draft.cc), bcc: EmailAddress.parse(draft.bcc),
                           subject: draft.subject.trimmingCharacters(in: .whitespaces),
                           body: draft.text.trimmingCharacters(in: .whitespacesAndNewlines),
                           attachments: draft.files.compactMap(\.staged))
            poller?.kick()
            return nil
        } catch {
            Log.error("email send", error)
            if !closed, composeWindow == window { return "\(app.strings["emailSendFailed"]) — \(ErrorText.of(error, app.strings))" }
            guard me == app.user?.id else { return nil }
            app.unsentMail.keep(draft, in: ws.id)
            notSent(error, kept: app.strings["emailDraftKeptNew"], workspaceId: ws.id)
            return nil
        }
    }

    // MARK: Attachments

    /// Reads and stages a file; the list shows it at once and marks it when it is ready (or failed).
    /// One that cannot go never reaches the list: `refused` says why, in the box it was meant for.
    func stage(_ url: URL, refused: (String) -> Void, into list: @escaping (OutgoingAttachment?, UUID?) -> Void) {
        guard let ws = app.workspace else { return }
        let accessing = url.startAccessingSecurityScopedResource()
        // The size from the file system, so an oversized file is refused without reading it.
        guard let fileSize = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize else {
            if accessing { url.stopAccessingSecurityScopedResource() }
            refused(app.strings["attachmentFailed"])
            return
        }
        guard Int64(fileSize) <= Self.maxAttachment else {
            if accessing { url.stopAccessingSecurityScopedResource() }
            refused(app.strings["fileTooLarge"])
            return
        }
        let name = url.lastPathComponent
        let mime = Mime.of(name)
        let item = OutgoingAttachment(name: name, mime: mime, size: Int64(fileSize))
        list(item, nil)
        let id = item.id
        Task {
            var done = item
            do {
                // Up to 25 MB: read off the main actor, keeping the sandbox grant until it is read.
                let data = try await Task.detached(priority: .userInitiated) { () throws -> Data in
                    defer { if accessing { url.stopAccessingSecurityScopedResource() } }
                    return try Data(contentsOf: url)
                }.value
                done.staged = try await app.api.stageEmailAttachment(workspaceId: ws.id, filename: name, contentType: mime, data: data)
            } catch {
                Log.error("email attachment", error)
                done.failed = true
            }
            list(done, id)
        }
    }

    func stageReply(_ url: URL) {
        stage(url, refused: { notice = (.error, $0) }) { [weak self] item, replacing in
            guard let self, let item else { return }
            if let replacing, let i = self.replyAttachments.firstIndex(where: { $0.id == replacing }) {
                self.replyAttachments[i] = item
            } else if replacing == nil {
                self.replyAttachments.append(item)
            }
            // Its thread may have been left while it was uploading.
            if replacing != nil { self.replyDrafts.update(item) }
        }
    }

    /// A picture the open message draws in place; nil when it is not one or could not be fetched.
    func inlinePicture(_ a: EmailAttachmentView) async -> (type: String, data: Data)? {
        guard let type = EmailHTML.pictureType(a) else { return nil }
        do {
            return (type, try await app.api.emailAttachmentData(a))
        } catch {
            Log.error("email inline picture", error)
            return nil
        }
    }

    /// Opens (or saves) a file from a message.
    func openAttachment(_ a: EmailAttachmentView, save: Bool = false) {
        Task {
            do {
                let data = try await app.api.emailAttachmentData(a)
                let name = (a.filename?.isEmpty == false ? a.filename! : "attachment").components(separatedBy: CharacterSet(charactersIn: "/:\\")).joined(separator: "_")
                if save {
                    let panel = NSSavePanel()
                    panel.nameFieldStringValue = name
                    if panel.runModal() == .OK, let url = panel.url { try data.write(to: url) }
                    return
                }
                let dir = FileManager.default.temporaryDirectory.appendingPathComponent("\(AppBrand.folder)/mail-\(a.id)", isDirectory: true)
                try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                let file = dir.appendingPathComponent(name)
                try data.write(to: file)
                NSWorkspace.shared.open(file)
            } catch {
                Log.error("email attachment open", error)
                notice = (.error, ErrorText.of(error, app.strings))
            }
        }
    }
}
