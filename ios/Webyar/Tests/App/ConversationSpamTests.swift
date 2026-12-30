import Foundation
import XCTest
@testable import Webyar

/// A spam endpoint that records what it was asked and can refuse.
private actor SpamAPI: TestAPIBase {
    private(set) var calls: [(spam: Bool, conversation: String, workspace: String)] = []
    private var failing = false

    func setFailing(_ value: Bool) { failing = value }

    func setSpam(_ spam: Bool, conversationID: String, workspaceID: String) async throws {
        calls.append((spam, conversationID, workspaceID))
        if failing { throw APIError.transport }
    }

    private(set) var blocks: [String] = []

    func blockVisitor(conversationID: String, workspaceID: String, withIP: Bool) async throws {
        if failing { throw APIError.server(status: 409, message: "visitor_not_blockable") }
        blocks.append("block \(conversationID) \(withIP)")
    }

    func unblockVisitor(conversationID: String, workspaceID: String) async throws {
        blocks.append("unblock \(conversationID)")
    }

    func reportVisitor(
        conversationID: String, workspaceID: String, reason: ReportReason, note: String, locale: String
    ) async throws {
        if failing { throw APIError.server(status: 404, message: "support_disabled") }
        blocks.append("report \(conversationID) \(reason.rawValue)")
    }
}

/// The conversation menu's "Mark as spam" and "Not spam": the operator's way
/// to report a sender from the phone (App Store Review Guideline 1.2).
@MainActor
final class ConversationSpamTests: XCTestCase {
    private var api: SpamAPI!
    private var appState: AppState!

    override func setUp() async throws {
        api = SpamAPI()
        appState = AppState(api: api)
    }

    private func spamConversation(_ id: String) throws -> Conversation {
        let json = #"{"id":"\#(id)","workspace_id":"w1","status":"open","is_spam":true}"#
        return try StoreCoding.decoder().decode(Conversation.self, from: Data(json.utf8))
    }

    func testTheFlagIsReadFromTheServerRow() throws {
        XCTAssertEqual(try spamConversation("c1").isSpam, true)
        XCTAssertNil(try conversation("c2").isSpam, "a row without the column is not spam")
        XCTAssertFalse(ConversationActionsModel(conversation: try conversation("c2"), api: api).isSpam)
    }

    func testABlockTakesTheConversationToSpamAndBack() async throws {
        let model = ConversationActionsModel(conversation: try conversation("c1"), api: api)
        XCTAssertFalse(model.isBlocked)
        await model.setBlocked(true, appState: appState)
        XCTAssertTrue(model.isBlocked && model.isSpam)
        XCTAssertEqual(model.safetyNotice, Str.visitorBlocked(appState.language))
        await model.setBlocked(false, appState: appState)
        XCTAssertFalse(model.isBlocked || model.isSpam)
        let failure = await model.report(.threat, note: "", appState: appState)
        XCTAssertNil(failure)
        let blocks = await api.blocks
        XCTAssertEqual(blocks, ["block c1 false", "unblock c1", "report c1 threat"])
    }

    func testARefusedBlockSaysWhyAndClaimsNothing() async throws {
        await api.setFailing(true)
        let model = ConversationActionsModel(conversation: try conversation("c1"), api: api)
        await model.setBlocked(true, withIP: true, appState: appState)
        XCTAssertFalse(model.isBlocked)
        XCTAssertEqual(model.safetyNotice, Str.visitorNotBlockable(appState.language))
        let failure = await model.report(.spam, note: "x", appState: appState)
        XCTAssertEqual(failure, Str.reportUnavailable(appState.language))
    }

    func testTheBlockIsReadFromTheServerRow() throws {
        let json = #"{"id":"c1","workspace_id":"w1","status":"open","is_spam":true,"visitor_blocked_at":"2026-12-30T10:00:00Z"}"#
        let row = try StoreCoding.decoder().decode(Conversation.self, from: Data(json.utf8))
        XCTAssertTrue(ConversationActionsModel(conversation: row, api: api).isBlocked)
    }

    func testMarkingCallsTheServerAndSaysSo() async throws {
        let model = ConversationActionsModel(conversation: try conversation("c1"), api: api)
        await model.setSpam(true, appState: appState)

        let calls = await api.calls
        XCTAssertEqual(calls.count, 1)
        XCTAssertEqual(calls.first?.spam, true)
        XCTAssertEqual(calls.first?.conversation, "c1")
        XCTAssertEqual(calls.first?.workspace, "w1")
        XCTAssertTrue(model.isSpam)
        XCTAssertTrue(model.spamChanged)
        XCTAssertFalse(model.saveFailed)
    }

    func testTakingItBackOut() async throws {
        let model = ConversationActionsModel(conversation: try spamConversation("c1"), api: api)
        XCTAssertTrue(model.isSpam)
        await model.setSpam(false, appState: appState)

        let calls = await api.calls
        XCTAssertEqual(calls.first?.spam, false)
        XCTAssertFalse(model.isSpam)
        XCTAssertTrue(model.spamChanged)
    }

    /// The flag moves only once the server has taken it.
    func testARefusalLeavesItAsItWas() async throws {
        await api.setFailing(true)
        let model = ConversationActionsModel(conversation: try conversation("c1"), api: api)
        await model.setSpam(true, appState: appState)

        XCTAssertFalse(model.isSpam)
        XCTAssertFalse(model.spamChanged)
        XCTAssertTrue(model.saveFailed)
    }

    func testAskingForWhatItAlreadyIsSendsNothing() async throws {
        let model = ConversationActionsModel(conversation: try spamConversation("c1"), api: api)
        await model.setSpam(true, appState: appState)
        let calls = await api.calls
        XCTAssertTrue(calls.isEmpty)
        XCTAssertFalse(model.spamChanged)
    }
}
