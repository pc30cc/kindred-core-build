import SwiftUI
import Observation
import AVFoundation

/// Everything the chat screen's menu can change about a conversation.
///
/// One model rather than one per sheet, because the server takes them
/// together: `PATCH /api/conversations/:id` records a single diff across
/// status, priority, assignee and tags, and splitting that up on the client
/// would only invent orderings the server never sees.
@MainActor
@Observable
final class ConversationActionsModel {

    private(set) var status: ConversationStatus
    private(set) var priority: ConversationPriority
    private(set) var assignedTo: String?
    private(set) var tags: [String]

    private(set) var members: [WorkspaceMember] = []
    private(set) var notes: LoadState<[ConversationNote]> = .loading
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
    /// Set once the server has actually handed the thread over, so the menu
    /// stops offering a row with nothing left to do.
    ///
    /// Separate from the confirmation below on purpose: an alert's
    /// `isPresented` binding is written back to `false` when it is dismissed,
    /// so using one flag for both would put the row back the moment the
    /// operator tapped OK.
    private(set) var didTakeOver = false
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

    /// `tags` in the conversation update schema: `z.string().max(50)`.
    static let maxTagLength = 50

    private let conversationID: String
    private let workspaceID: String
    private let api: any WebyarAPI

    init(conversation: Conversation, api: any WebyarAPI = Backend.current) {
        self.conversationID = conversation.id
        self.workspaceID = conversation.workspaceId
        self.status = conversation.status
        self.priority = conversation.priority ?? .normal
        self.assignedTo = conversation.assignedTo
        self.tags = conversation.tags ?? []
        self.isSpam = conversation.isSpam ?? false
        self.api = api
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

    // MARK: - Edits

    func setStatus(_ new: ConversationStatus, appState: AppState) async {
        let previous = status
        status = new
        await save(appState: appState, revert: { self.status = previous }) {
            try await self.api.updateConversation(
                conversationID: self.conversationID,
                workspaceID: self.workspaceID,
                status: new, priority: nil, assignedTo: nil, tags: nil
            )
        }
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
        guard !tag.isEmpty, !tags.contains(tag), tags.count < 20 else { return }
        // The server takes at most fifty characters a tag, and refuses the
        // whole update over one that is longer — every other tag with it.
        // Counted in UTF-16 because that is what a JavaScript string's
        // length is. Said here rather than sent and reverted.
        guard tag.utf16.count <= Self.maxTagLength else {
            saveFailed = true
            return
        }
        await setTags(tags + [tag], appState: appState)
    }

    func removeTag(_ tag: String, appState: AppState) async {
        await setTags(tags.filter { $0 != tag }, appState: appState)
    }

    private func setTags(_ new: [String], appState: AppState) async {
        let previous = tags
        tags = new
        await save(appState: appState, revert: { self.tags = previous }) {
            try await self.api.updateConversation(
                conversationID: self.conversationID,
                workspaceID: self.workspaceID,
                status: nil, priority: nil, assignedTo: nil, tags: new
            )
        }
    }

    // MARK: - Notes

    func addNote(_ body: String, appState: AppState) async {
        let text = body.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        isSaving = true
        defer { isSaving = false }
        do {
            try await api.addNote(
                conversationID: conversationID,
                workspaceID: workspaceID,
                body: text
            )
            // Re-reading is cheap and gives the note its server id, author and
            // timestamp — all three of which a local guess would get wrong.
            notes = .loaded(try await api.notes(conversationID: conversationID, workspaceID: workspaceID))
        } catch APIError.unauthorized {
            await appState.handleUnauthorized()
        } catch {
            saveFailed = true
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
        isSaving = true
        defer { isSaving = false }
        do {
            try await api.takeOverConversation(
                conversationID: conversationID,
                workspaceID: workspaceID
            )
            didTakeOver = true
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
        isSaving = true
        defer { isSaving = false }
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

    // MARK: - Plumbing

    private func save(
        appState: AppState,
        revert: @escaping @MainActor () -> Void,
        _ work: @escaping () async throws -> Void
    ) async {
        isSaving = true
        defer { isSaving = false }
        do {
            try await work()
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
    }
}
