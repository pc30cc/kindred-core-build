import SwiftUI
import Observation
import AVFoundation

/// Everything the chat screen's menu can change about a conversation.
///
/// One model rather than one per sheet, because the server takes them
/// together: `PATCH /api/conversations/:id` records a single diff across
/// status, priority, assignee and tags, and splitting that up on the client
/// would only invent orderings the server never sees.
///
/// Also where the screen reads how the conversation stands. The row it was
/// opened with is a moment in time: while the chat is on screen the AI can
/// hand it to the team, or a colleague can take it over, and the composer,
/// the header and the menu have to follow. `listen` reads the row again
/// whenever something says it may have changed.
@MainActor
@Observable
final class ConversationActionsModel {

    private(set) var status: ConversationStatus
    private(set) var priority: ConversationPriority
    private(set) var assignedTo: String?
    private(set) var tags: [String]
    /// Who is answering, as last read — or as just changed by a take-over
    /// made here.
    private(set) var aiState: AIState?

    private(set) var members: [WorkspaceMember] = []
    private(set) var notes: LoadState<[ConversationNote]> = .loading
    /// The note being written.
    var noteDraft = ""
    private(set) var isSaving = false
    /// Set when a change was rejected, so the screen can say so instead of
    /// silently reverting under the operator's hands.
    var saveFailed = false
    /// The invitation the call screen is showing. Set when one goes out,
    /// cleared when the operator closes the screen.
    var pendingInvitation: CallInvitation?
    var inviteFailed = false
    /// The microphone is off for this app in iOS Settings, so no call was
    /// offered: the visitor would have answered and heard nothing.
    var callNeedsMicrophone = false
    /// A colleague call is on (minimised over the app): a visitor call would
    /// share its audio, so none is offered until it ends.
    var callBlockedByColleagueCall = false
    var takeOverConfirmed = false
    var takeOverFailed = false

    /// In the Spam box. Changes only once the server has taken it, like the
    /// take-over: the move reaches the contact's other conversations too, so
    /// the screen should not claim it before it happened.
    private(set) var isSpam: Bool
    /// The question before marking, because of those other conversations.
    var confirmsSpam = false
    /// What happened, once it has: marked, or taken back out.
    var spamChanged = false

    /// Nothing the visitor sends arrives. As with spam, only once the server
    /// has taken it.
    private(set) var isBlocked: Bool
    var confirmsBlock = false
    /// What came of a block, an unblock or a report, to be said once.
    var safetyNotice: String?

    /// `tags` in the conversation update schema: `z.string().max(50)`.
    static let maxTagLength = 50
    /// And `.max(20)` of them.
    static let maxTags = 20

    private let conversationID: String
    private let workspaceID: String
    private let api: any WebyarAPI
    @ObservationIgnored private let sync: SyncCoordinator
    /// The account and workspace this screen was opened in.
    @ObservationIgnored private let generation: Int
    @ObservationIgnored private var isReading = false
    @ObservationIgnored private var readAgain = false
    @ObservationIgnored private var readSoon: Task<Void, Never>?
    /// Changes on their way to the server, and a count that moves as each one
    /// starts and ends: a row read across either may be from before it.
    @ObservationIgnored private var saving = 0
    @ObservationIgnored private var edits = 0
    @ObservationIgnored private var readAfterSaving = false
    /// The tags the server last said it has. `tags` runs ahead of them while
    /// a change is on its way.
    @ObservationIgnored private var savedTags: [String]
    @ObservationIgnored private var tagEdits = 0
    @ObservationIgnored private var lastTagEdit: Task<Void, Never>?

    init(conversation: Conversation, api: any WebyarAPI = Backend.current, sync: SyncCoordinator = .shared) {
        self.conversationID = conversation.id
        self.workspaceID = conversation.workspaceId
        self.status = conversation.status
        self.priority = conversation.priority ?? .normal
        self.assignedTo = conversation.assignedTo
        self.tags = conversation.tags ?? []
        self.savedTags = conversation.tags ?? []
        self.aiState = AIState.resolve(conversation)
        self.isSpam = conversation.isSpam ?? false
        self.isBlocked = conversation.visitorBlockedAt != nil
        self.api = api
        self.sync = sync
        self.generation = sync.scopeGeneration
    }

    var assigneeName: String? {
        guard let assignedTo else { return nil }
        return members.first { $0.userId == assignedTo }?.displayName
    }

    /// Members who may actually be handed a conversation; `me` is the
    /// signed-in operator.
    func transferCandidates(me: String?) -> [WorkspaceMember] {
        members
            .filter { $0.takesConversations(me: me) }
            .sorted { $0.displayName.localizedCaseInsensitiveCompare($1.displayName) == .orderedAscending }
    }

    func load(appState: AppState) async {
        async let membersResult = try? await api.workspaceMembers(workspaceID: workspaceID)
        async let notesResult = try? await api.notes(
            conversationID: conversationID,
            workspaceID: workspaceID
        )
        members = await membersResult ?? []
        // A note list that failed to load is an empty list with a retry, not
        // an error that hides the rest of the menu.
        notes = .loaded(await notesResult ?? [])
    }

    // MARK: - Staying current

    /// For as long as the screen exists: the row once on the way in (the one
    /// it was opened with can be a saved copy), then again whenever the
    /// conversation changed or a change may have been missed. Without
    /// realtime it is read at the pace the thread is.
    func listen() async {
        await withTaskGroup(of: Void.self) { group in
            group.addTask { await self.consumeEvents() }
            group.addTask { await self.poll() }
        }
    }

    private func consumeEvents() async {
        let events = sync.events()
        await refresh()
        for await event in events {
            switch event {
            case .conversationChanged(let id) where id == nil || id == conversationID:
                refreshShortly()
            case .push(let id, _) where id == conversationID:
                refreshShortly()
            case .resync:
                refreshShortly()
            default:
                continue
            }
        }
    }

    private func poll() async {
        while !Task.isCancelled {
            let interval = sync.realtimeConnected ? CachePolicy.threadSafetyInterval : CachePolicy.threadPollInterval
            try? await Task.sleep(nanoseconds: UInt64(interval * 1_000_000_000))
            guard !Task.isCancelled else { return }
            guard sync.isForeground else { continue }
            await refresh()
        }
    }

    /// One read for a burst of events. A wait already running covers this
    /// event too, and a read already running is never cut short.
    private func refreshShortly() {
        guard readSoon == nil else { return }
        readSoon = Task {
            try? await Task.sleep(nanoseconds: UInt64(CachePolicy.realtimeDeltaDelay * 1_000_000_000))
            readSoon = nil
            await refresh()
        }
    }

    /// Reads the conversation's row and takes on what it says. A read that
    /// fails leaves things as they are; the thread's own read is what tells
    /// the operator about a lost connection or session.
    func refresh() async {
        if isReading {
            readAgain = true
            return
        }
        isReading = true
        defer { isReading = false }
        repeat {
            readAgain = false
            guard generation == sync.scopeGeneration else { return }
            let asked = edits
            let answer = try? await api.conversation(id: conversationID, workspaceID: workspaceID)
            guard let row = answer, generation == sync.scopeGeneration else { continue }
            if saving > 0 {
                // It may be from before the change being saved, and would
                // undo it on screen: read once that has its answer.
                readAfterSaving = true
            } else if edits != asked {
                readAgain = true
            } else {
                take(row)
            }
        } while readAgain
    }

    private func take(_ row: Conversation) {
        status = row.status
        priority = row.priority ?? .normal
        assignedTo = row.assignedTo
        savedTags = row.tags ?? []
        if tagEdits == 0 { tags = savedTags }
        aiState = AIState.resolve(row)
        isSpam = row.isSpam ?? false
        isBlocked = row.visitorBlockedAt != nil
    }

    private func beganSaving() {
        saving += 1
        edits += 1
        isSaving = true
    }

    private func endedSaving() {
        saving -= 1
        edits += 1
        isSaving = saving > 0
        guard saving == 0, readAfterSaving else { return }
        readAfterSaving = false
        Task { await refresh() }
    }

    // MARK: - Edits

    /// True once the server has the new status. Resolved or closed, the
    /// conversation's old place in the lists is forgotten with it, so the list
    /// the operator returns to no longer shows it there.
    @discardableResult
    func setStatus(_ new: ConversationStatus, appState: AppState) async -> Bool {
        let previous = status
        status = new
        let saved = await save(appState: appState, revert: { self.status = previous }) {
            try await self.api.updateConversation(
                conversationID: self.conversationID,
                workspaceID: self.workspaceID,
                status: new, priority: nil, assignedTo: nil, tags: nil
            )
        }
        if saved, new.isOver { sync.lists(for: workspaceID)?.remove(conversationID) }
        return saved
    }

    func setPriority(_ new: ConversationPriority, appState: AppState) async {
        let previous = priority
        priority = new
        await save(appState: appState, revert: { self.priority = previous }) {
            try await self.api.updateConversation(
                conversationID: self.conversationID,
                workspaceID: self.workspaceID,
                status: nil, priority: new, assignedTo: nil, tags: nil
            )
        }
    }

    /// `nil` hands the thread back to the queue.
    func assign(to userID: String?, appState: AppState) async {
        let previous = assignedTo
        assignedTo = userID
        await save(appState: appState, revert: { self.assignedTo = previous }) {
            try await self.api.updateConversation(
                conversationID: self.conversationID,
                workspaceID: self.workspaceID,
                status: nil, priority: nil,
                // The double optional is what tells the client the difference
                // between "clear the assignee" and "leave it alone".
                assignedTo: .some(userID), tags: nil
            )
        }
    }

    func addTag(_ raw: String, appState: AppState) async {
        let tag = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !tag.isEmpty, !tags.contains(tag), tags.count < Self.maxTags else { return }
        // The server takes at most fifty characters a tag, and refuses the
        // whole update over one that is longer — every other tag with it.
        // Counted in UTF-16 because that is what a JavaScript string's
        // length is. Said here rather than sent and reverted.
        guard tag.utf16.count <= Self.maxTagLength else {
            saveFailed = true
            return
        }
        await editTags(appState: appState) { $0.contains(tag) ? $0 : $0 + [tag] }
    }

    func removeTag(_ tag: String, appState: AppState) async {
        await editTags(appState: appState) { $0.filter { $0 != tag } }
    }

    /// One tag more or one less, on the list the server has now.
    ///
    /// The server stores the whole list as it is sent, and this screen is not
    /// its only writer: a colleague tags from the web, and so does the AI.
    /// So the list is read just before it is sent, never taken from what the
    /// chat was opened with. One change at a time, so two made quickly are
    /// both kept.
    private func editTags(appState: AppState, _ edit: @escaping @MainActor ([String]) -> [String]) async {
        tags = edit(tags)
        tagEdits += 1
        let earlier = lastTagEdit
        let task = Task {
            await earlier?.value
            await save(appState: appState, revert: {}) {
                guard let row = try await self.api.conversation(id: self.conversationID, workspaceID: self.workspaceID) else {
                    throw APIError.server(status: 404, message: nil)
                }
                let current = row.tags ?? []
                self.savedTags = current
                let new = edit(current)
                guard new != current else { return }
                guard new.count <= Self.maxTags else { throw APIError.server(status: 400, message: nil) }
                try await self.api.updateConversation(
                    conversationID: self.conversationID,
                    workspaceID: self.workspaceID,
                    status: nil, priority: nil, assignedTo: nil, tags: new
                )
                self.savedTags = new
            }
            tagEdits -= 1
            // While another change waits, the screen keeps showing it.
            if tagEdits == 0 { tags = savedTags }
        }
        lastTagEdit = task
        await task.value
    }

    // MARK: - Notes

    /// Saves the note being written. Its words leave the field at once and
    /// come back to it when they were not saved, whether or not the notes
    /// are still open by then.
    func addNote(appState: AppState) async {
        let text = noteDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        noteDraft = ""
        beganSaving()
        defer { endedSaving() }
        do {
            try await api.addNote(
                conversationID: conversationID,
                workspaceID: workspaceID,
                body: text
            )
        } catch APIError.unauthorized {
            await appState.handleUnauthorized()
            return
        } catch {
            noteDraft = ChatViewModel.handedBack(text, to: noteDraft)
            saveFailed = true
            return
        }
        // Re-reading is cheap and gives the note its server id, author and
        // timestamp — all three of which a local guess would get wrong. The
        // note is saved by now, whether or not the list can be read.
        if let fresh = try? await api.notes(conversationID: conversationID, workspaceID: workspaceID) {
            notes = .loaded(fresh)
        }
    }

    func deleteNote(_ note: ConversationNote, appState: AppState) async {
        let previous = notes.value ?? []
        notes = .loaded(previous.filter { $0.id != note.id })
        do {
            try await api.deleteNote(
                conversationID: conversationID,
                workspaceID: workspaceID,
                noteID: note.id
            )
        } catch APIError.unauthorized {
            await appState.handleUnauthorized()
        } catch {
            notes = .loaded(previous)
            saveFailed = true
        }
    }

    // MARK: - Calls

    /// Asks the visitor to join a call. The operator never dials out: an
    /// invitation is created, the widget offers it, and a room only exists
    /// once the visitor accepts — which is why this ends in "waiting", not in
    /// a ringing tone.
    func invite(_ channel: CallChannel, appState: AppState) async {
        guard !CallManager.shared.isOnCall else {
            callBlockedByColleagueCall = true
            return
        }
        // Asked before the visitor is: iOS records silence rather than
        // failing when the microphone is refused, and its own question
        // arriving after the visitor answers lands in the middle of the call.
        guard await AVAudioApplication.requestRecordPermission() else {
            callNeedsMicrophone = true
            return
        }
        // The camera's answer is the call's to handle: refused, a video call
        // carries on as audio.
        if channel == .video {
            _ = await AVCaptureDevice.requestAccess(for: .video)
        }
        // Asked again after the permission prompts, which can take as long
        // as the member likes: a colleague call may have rung meanwhile.
        guard !CallManager.shared.isOnCall else {
            callBlockedByColleagueCall = true
            return
        }
        // From here a visitor call is starting, before its screen is up: a
        // colleague's ring meanwhile is not rung here (`VisitorCallScreens`).
        // The mark is handed to the invitation, which the screen takes over.
        let mark = "request-\(UUID().uuidString)"
        VisitorCallScreens.shared.requesting(mark)
        do {
            let invitation = try await api.inviteToCall(
                conversationID: conversationID,
                workspaceID: workspaceID,
                channel: channel
            )
            VisitorCallScreens.shared.handOver(mark, to: invitation)
            pendingInvitation = invitation
        } catch APIError.unauthorized {
            VisitorCallScreens.shared.dropped(mark)
            await appState.handleUnauthorized()
        } catch {
            VisitorCallScreens.shared.dropped(mark)
            inviteFailed = true
        }
    }

    /// Take the thread off the AI and onto this operator.
    ///
    /// The console's "Take over": the AI stops answering and the conversation
    /// is assigned to whoever pressed it. Worth a menu row on the phone too —
    /// an operator reading a thread the AI is mishandling wants to be in it
    /// now, not after finding the right status to set.
    ///
    /// Unlike the status and priority rows this is not optimistic. Those
    /// change a value the operator can see and put back; this changes who is
    /// answering a live visitor, and showing it as done before the server
    /// agreed would have the operator typing into a conversation the AI is
    /// still holding.
    func takeOver(appState: AppState) async {
        guard !isSaving else { return }
        beganSaving()
        defer { endedSaving() }
        do {
            try await api.takeOverConversation(
                conversationID: conversationID,
                workspaceID: workspaceID
            )
            aiState = .humanActive
            takeOverConfirmed = true
        } catch APIError.unauthorized {
            await appState.handleUnauthorized()
        } catch {
            takeOverFailed = true
        }
    }

    // MARK: - Spam

    /// Marks the conversation as spam, or takes it back out of the Spam box.
    ///
    /// The way an operator reports a sender from the phone, as from the web
    /// inbox: the conversation and the contact's others move to Spam, the AI
    /// stops answering them, and nothing is deleted.
    func setSpam(_ spam: Bool, appState: AppState) async {
        guard !isSaving, spam != isSpam else { return }
        beganSaving()
        defer { endedSaving() }
        do {
            try await api.setSpam(spam, conversationID: conversationID, workspaceID: workspaceID)
            isSpam = spam
            spamChanged = true
        } catch APIError.unauthorized {
            await appState.handleUnauthorized()
        } catch {
            saveFailed = true
        }
    }

    // MARK: - Blocking and reporting

    /// Blocks the visitor, or lets them back in. Their conversations go to
    /// Spam with the block and come back with it.
    func setBlocked(_ blocked: Bool, withIP: Bool = false, appState: AppState) async {
        guard !isSaving, blocked != isBlocked else { return }
        let language = appState.language
        beganSaving()
        defer { endedSaving() }
        do {
            if blocked {
                try await api.blockVisitor(conversationID: conversationID, workspaceID: workspaceID, withIP: withIP)
            } else {
                try await api.unblockVisitor(conversationID: conversationID, workspaceID: workspaceID)
            }
            isBlocked = blocked
            isSpam = blocked
            safetyNotice = blocked ? Str.visitorBlocked(language) : Str.visitorUnblocked(language)
        } catch APIError.unauthorized {
            await appState.handleUnauthorized()
        } catch {
            safetyNotice = (error as? APIError)?.text(language) ?? Str.offlineBody(language)
        }
    }

    /// Reports the visitor to the platform's support; nil when it was sent,
    /// else what to say where it was written, so the words are not lost.
    func report(_ reason: ReportReason, note: String, appState: AppState) async -> String? {
        let language = appState.language
        do {
            try await api.reportVisitor(
                conversationID: conversationID, workspaceID: workspaceID, reason: reason, note: note, locale: language.rawValue
            )
            return nil
        } catch APIError.unauthorized {
            await appState.handleUnauthorized()
            return Str.sessionExpired(language)
        } catch {
            return (error as? APIError)?.text(language) ?? Str.offlineBody(language)
        }
    }

    // MARK: - Plumbing

    /// Whether the server took it.
    @discardableResult
    private func save(
        appState: AppState,
        revert: @escaping @MainActor () -> Void,
        _ work: @escaping () async throws -> Void
    ) async -> Bool {
        beganSaving()
        defer { endedSaving() }
        do {
            try await work()
            return true
        } catch APIError.unauthorized {
            revert()
            await appState.handleUnauthorized()
        } catch {
            // The optimistic value goes back rather than staying on screen: a
            // status the server never accepted is a lie the operator would act
            // on.
            revert()
            saveFailed = true
        }
        return false
    }
}
