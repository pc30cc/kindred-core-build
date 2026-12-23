import Foundation
import XCTest
@testable import Webyar

/// One conversation on a scripted server: what a read answers, what a change
/// asked for, and a change that takes a moment or is refused.
private actor ConversationAPI: TestAPIBase {
    private(set) var row: Conversation
    private(set) var reads = 0
    private(set) var sentTags: [[String]] = []
    private var readFails = false
    private var readDelay: UInt64 = 0
    private var saveDelay: UInt64 = 0
    private var saveError: APIError?
    private var sayNowError: APIError?
    private(set) var savedNotes: [String] = []
    private var noteError: APIError?
    private var notesFail = false

    init(_ row: Conversation) { self.row = row }

    func setRow(_ row: Conversation) { self.row = row }
    func setReadFails(_ fails: Bool) { readFails = fails }
    func setReadDelay(_ nanoseconds: UInt64) { readDelay = nanoseconds }
    func setSaveDelay(_ nanoseconds: UInt64) { saveDelay = nanoseconds }
    func setSaveError(_ error: APIError?) { saveError = error }
    func setNoteError(_ error: APIError?) { noteError = error }
    func setNotesFail(_ fail: Bool) { notesFail = fail }
    func setSayNowError(_ error: APIError?) { sayNowError = error }

    /// The answer is the row as it stood when the read arrived.
    func conversation(id: String, workspaceID: String) async throws -> Conversation? {
        reads += 1
        if readFails { throw APIError.transport }
        let answer = row
        if readDelay > 0 { try? await Task.sleep(nanoseconds: readDelay) }
        return answer
    }

    func updateConversation(
        conversationID: String, workspaceID: String, status: ConversationStatus?,
        priority: ConversationPriority?, assignedTo: String??, tags: [String]?
    ) async throws {
        if saveDelay > 0 { try? await Task.sleep(nanoseconds: saveDelay) }
        if let saveError { throw saveError }
        if let tags {
            sentTags.append(tags)
            row = try openRow(ai: row.aiState, status: row.status.rawValue, tags: tags)
        }
        if let status { row = try openRow(ai: row.aiState, status: status.rawValue, tags: row.tags ?? []) }
    }

    func takeOverConversation(conversationID: String, workspaceID: String) async throws {
        row = try openRow(ai: "human_active", tags: row.tags ?? [])
    }

    func addNote(conversationID: String, workspaceID: String, body: String) async throws {
        if let noteError { throw noteError }
        savedNotes.append(body)
    }

    func notes(conversationID: String, workspaceID: String) async throws -> [ConversationNote] {
        if notesFail { throw APIError.transport }
        return []
    }

    func aiSayNow(conversationID: String, body: String, voice: SayNowVoice, clientMessageID: String) async throws {
        if let sayNowError { throw sayNowError }
    }
}

private func openRow(ai: String?, status: String = "open", tags: [String] = [], assignee: String? = nil) throws -> Conversation {
    var fields: [String: Any] = ["id": "c1", "workspace_id": "w1", "status": status, "tags": tags]
    if let ai { fields["ai_state"] = ai }
    if let assignee { fields["assigned_to"] = assignee }
    return try StoreCoding.decoder().decode(Conversation.self, from: JSONSerialization.data(withJSONObject: fields))
}

/// An open chat follows its conversation: who answers it, its status, its
/// assignee and its tags are the server's now, not those of the row the
/// screen was opened with.
@MainActor
final class OpenConversationTests: XCTestCase {
    private var root: URL!
    private var sync: SyncCoordinator!
    private var appState: AppState!

    override func setUp() async throws {
        root = try temporaryFolder()
        sync = SyncCoordinator(api: TestAPI(), persistent: true, storeRoot: root, startsRealtime: false)
        sync.sessionChanged(userID: "u1", workspaceID: "w1")
        appState = AppState(api: TestAPI())
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: root)
    }

    private func model(_ row: Conversation, _ api: ConversationAPI) -> ConversationActionsModel {
        ConversationActionsModel(conversation: row, api: api, sync: sync)
    }

    // MARK: - Who is answering

    func testTheComposerFollowsAHandoffWhileTheChatIsOpen() async throws {
        let row = try openRow(ai: "ai_managed")
        let api = ConversationAPI(row)
        let actions = model(row, api)
        let listening = Task { await actions.listen() }
        defer { listening.cancel() }
        _ = await eventually { await api.reads == 1 }
        XCTAssertTrue(ComposerCapabilities.resolve(aiState: actions.aiState).isAIManaged)

        await api.setRow(try openRow(ai: "needs_human", status: "pending", tags: ["vip"], assignee: "u2"))
        sync.emit(.conversationChanged(conversationID: "c1"))

        let followed = await eventually { actions.aiState == .needsHuman }
        XCTAssertTrue(followed, "the composer is the ordinary one again")
        XCTAssertFalse(ComposerCapabilities.resolve(aiState: actions.aiState).isAIManaged)
        XCTAssertEqual(actions.status, .pending)
        XCTAssertEqual(actions.assignedTo, "u2")
        XCTAssertEqual(actions.tags, ["vip"])
    }

    func testARowOpenedFromASavedCopyIsReadOnTheWayIn() async throws {
        let api = ConversationAPI(try openRow(ai: "human_active"))
        let actions = model(try openRow(ai: "ai_managed"), api)
        let listening = Task { await actions.listen() }
        defer { listening.cancel() }
        let current = await eventually { actions.aiState == .humanActive }
        XCTAssertTrue(current)
    }

    func testAnotherConversationsChangeReadsNothing() async throws {
        let row = try openRow(ai: "ai_managed")
        let api = ConversationAPI(row)
        let actions = model(row, api)
        let listening = Task { await actions.listen() }
        defer { listening.cancel() }
        _ = await eventually { await api.reads == 1 }
        sync.emit(.conversationChanged(conversationID: "c2"))
        sync.emit(.push(conversationID: "c2", messageID: nil))
        try await Task.sleep(nanoseconds: 700_000_000)
        let reads = await api.reads
        XCTAssertEqual(reads, 1)
    }

    func testABurstOfChangesIsOneRead() async throws {
        let row = try openRow(ai: "ai_managed")
        let api = ConversationAPI(row)
        let actions = model(row, api)
        let listening = Task { await actions.listen() }
        defer { listening.cancel() }
        _ = await eventually { await api.reads == 1 }
        for _ in 0..<5 { sync.emit(.conversationChanged(conversationID: "c1")) }
        try await Task.sleep(nanoseconds: 900_000_000)
        let reads = await api.reads
        XCTAssertEqual(reads, 2)
    }

    /// Taken over here, then given back to the AI from the web.
    func testATakeOverShowsAtOnceAndTheServerStillHasTheLastWord() async throws {
        let row = try openRow(ai: "ai_managed")
        let api = ConversationAPI(row)
        let actions = model(row, api)
        await actions.takeOver(appState: appState)
        XCTAssertEqual(actions.aiState, .humanActive)
        XCTAssertTrue(actions.takeOverConfirmed)

        await api.setRow(try openRow(ai: "ai_managed"))
        await actions.refresh()
        XCTAssertEqual(actions.aiState, .aiManaged)
    }

    func testAFailedReadChangesNothing() async throws {
        let row = try openRow(ai: "ai_managed", tags: ["a"])
        let api = ConversationAPI(row)
        await api.setReadFails(true)
        let actions = model(row, api)
        await actions.refresh()
        XCTAssertEqual(actions.aiState, .aiManaged)
        XCTAssertEqual(actions.tags, ["a"])
    }

    /// A row read before a change was saved must not undo it on screen.
    func testARowFromBeforeAChangeDoesNotUndoIt() async throws {
        let row = try openRow(ai: nil)
        let api = ConversationAPI(row)
        await api.setReadDelay(150_000_000)
        let actions = model(row, api)

        let reading = Task { await actions.refresh() }
        _ = await eventually { await api.reads == 1 }
        await actions.setStatus(.resolved, appState: appState)
        await reading.value
        XCTAssertEqual(actions.status, .resolved)

        // The other way round: the read is over while the change is on its way.
        await api.setReadDelay(0)
        await api.setSaveDelay(200_000_000)
        let saving = Task { await actions.setStatus(.closed, appState: appState) }
        _ = await eventually { actions.isSaving }
        await actions.refresh()
        XCTAssertEqual(actions.status, .closed)
        await saving.value
        XCTAssertEqual(actions.status, .closed)
        let readAgain = await eventually { await api.reads >= 4 }
        XCTAssertTrue(readAgain, "read once more when the change has its answer")
    }

    // MARK: - Tags

    /// A tag is added to the list the server has now, not to the one the chat
    /// was opened with: a colleague, or the AI, may have added others since.
    func testAddingATagKeepsTheOnesAddedElsewhere() async throws {
        let api = ConversationAPI(try openRow(ai: nil, tags: ["old", "vip"]))
        let actions = model(try openRow(ai: nil, tags: ["old"]), api)
        await actions.addTag("Refund", appState: appState)
        let sent = await api.sentTags
        XCTAssertEqual(sent, [["old", "vip", "refund"]])
        XCTAssertEqual(actions.tags, ["old", "vip", "refund"])
        XCTAssertFalse(actions.saveFailed)
    }

    func testRemovingATagKeepsTheOnesAddedElsewhere() async throws {
        let api = ConversationAPI(try openRow(ai: nil, tags: ["old", "vip"]))
        let actions = model(try openRow(ai: nil, tags: ["old"]), api)
        await actions.removeTag("old", appState: appState)
        let sent = await api.sentTags
        XCTAssertEqual(sent, [["vip"]])
        XCTAssertEqual(actions.tags, ["vip"])
    }

    func testATagAlreadyThereOnTheServerIsNotSentAgain() async throws {
        let api = ConversationAPI(try openRow(ai: nil, tags: ["vip"]))
        let actions = model(try openRow(ai: nil), api)
        await actions.addTag("vip", appState: appState)
        let sent = await api.sentTags
        XCTAssertTrue(sent.isEmpty)
        XCTAssertEqual(actions.tags, ["vip"])
    }

    func testTwoQuickTagsAreBothKept() async throws {
        let api = ConversationAPI(try openRow(ai: nil))
        await api.setSaveDelay(100_000_000)
        let actions = model(try openRow(ai: nil), api)
        let first = Task { await actions.addTag("a", appState: appState) }
        _ = await eventually { actions.tags == ["a"] }
        let second = Task { await actions.addTag("b", appState: appState) }
        _ = await eventually { actions.tags == ["a", "b"] }
        await first.value
        XCTAssertEqual(actions.tags, ["a", "b"], "the second stays on screen while it is on its way")
        await second.value
        let kept = await api.row.tags
        XCTAssertEqual(kept, ["a", "b"])
        XCTAssertEqual(actions.tags, ["a", "b"])
    }

    /// Without the server's list there is nothing safe to add to.
    func testATagWhoseConversationCannotBeReadIsNotSaved() async throws {
        let row = try openRow(ai: nil, tags: ["old"])
        let api = ConversationAPI(row)
        await api.setReadFails(true)
        let actions = model(row, api)
        await actions.addTag("new", appState: appState)
        let sent = await api.sentTags
        XCTAssertTrue(sent.isEmpty)
        XCTAssertEqual(actions.tags, ["old"])
        XCTAssertTrue(actions.saveFailed)
    }

    func testARefusedTagLeavesTheList() async throws {
        let row = try openRow(ai: nil, tags: ["old"])
        let api = ConversationAPI(row)
        await api.setSaveError(.server(status: 500, message: nil))
        let actions = model(row, api)
        await actions.addTag("new", appState: appState)
        XCTAssertEqual(actions.tags, ["old"])
        XCTAssertTrue(actions.saveFailed)
    }

    func testAFullListTakesNoMore() async throws {
        let full = (1...20).map { "t\($0)" }
        let api = ConversationAPI(try openRow(ai: nil, tags: full))
        let actions = model(try openRow(ai: nil), api)
        await actions.addTag("one-more", appState: appState)
        let sent = await api.sentTags
        XCTAssertTrue(sent.isEmpty)
        XCTAssertEqual(actions.tags, full, "what the server has, once read")
        XCTAssertTrue(actions.saveFailed)
    }

    // MARK: - Notes

    func testANoteThatIsNotSavedIsStillItsWriters() async throws {
        let api = ConversationAPI(try openRow(ai: nil))
        await api.setNoteError(.server(status: 403, message: nil))
        let actions = model(try openRow(ai: nil), api)
        actions.noteDraft = "call back on Monday"
        await actions.addNote(appState: appState)
        XCTAssertEqual(actions.noteDraft, "call back on Monday")
        XCTAssertTrue(actions.saveFailed)
        XCTAssertFalse(actions.isSaving)
    }

    /// Reported as failed, it would be written a second time.
    func testASavedNoteIsSavedEvenWhenTheListCannotBeReadAfter() async throws {
        let api = ConversationAPI(try openRow(ai: nil))
        await api.setNotesFail(true)
        let actions = model(try openRow(ai: nil), api)
        actions.noteDraft = " call back on Monday "
        await actions.addNote(appState: appState)
        XCTAssertEqual(actions.noteDraft, "")
        XCTAssertFalse(actions.saveFailed)
        let saved = await api.savedNotes
        XCTAssertEqual(saved, ["call back on Monday"])
    }

    // MARK: - Send with AI on a conversation the AI let go of

    func testSendWithAIKeepsTheTextAndReadsTheConversationAgain() async throws {
        let row = try openRow(ai: "ai_managed")
        let api = ConversationAPI(row)
        let actions = model(row, api)
        let sayNow = SayNowModel(conversationID: "c1", api: api)
        sayNow.onNotManaged = { await actions.refresh() }

        await api.setRow(try openRow(ai: "human_active", assignee: "u2"))
        await api.setSayNowError(.server(status: 409, message: nil))
        let sent = await sayNow.send("salam", language: .en)

        XCTAssertFalse(sent, "the composer keeps the draft")
        XCTAssertEqual(sayNow.notice, Str.sayNowNotManaged(.en))
        XCTAssertEqual(actions.aiState, .humanActive, "and is the ordinary composer now")
    }

    func testAnyOtherFailureOfSendWithAIReadsNothing() async throws {
        let row = try openRow(ai: "ai_managed")
        let api = ConversationAPI(row)
        await api.setSayNowError(.transport)
        let sayNow = SayNowModel(conversationID: "c1", api: api)
        var asked = false
        sayNow.onNotManaged = { asked = true }
        let sent = await sayNow.send("salam", language: .en)
        XCTAssertFalse(sent)
        XCTAssertFalse(asked)
        XCTAssertEqual(sayNow.notice, Str.sayNowFailed(.en))
    }
}
