import Foundation
import XCTest
@testable import Webyar

/// A colleague's thread on a scripted server that knows a message by its key,
/// as the real one does.
private actor TeamAPI: TestAPIBase {
    enum Failure: Sendable { case beforeInsert, afterInsert }
    private(set) var sent: [(body: String, key: String, attachmentID: String?)] = []
    private(set) var rows: [TeamMessage] = []
    private var failures: [Failure] = []
    private var delay: UInt64 = 0

    func setFailures(_ failures: [Failure]) { self.failures = failures }
    func setDelay(_ nanoseconds: UInt64) { delay = nanoseconds }

    func teamThread(workspaceID: String, peerID: String) async throws -> TeamThreadResponse {
        do { try await Task.sleep(nanoseconds: delay) } catch { throw APIError.transport }
        return TeamThreadResponse(messages: rows, me: "u1")
    }

    func markTeamThreadRead(workspaceID: String, peerID: String) async throws {}

    func receive(_ body: String) {
        rows.append(TeamMessage(
            id: body, senderId: "u2", recipientId: "u1", body: body, attachment: nil, readAt: nil, createdAt: Date()
        ))
    }

    func uploadAttachment(
        conversationID: String?, workspaceID: String, fileName: String, mimeType: String,
        data: Data, onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> String { "att-1" }

    func sendTeamMessage(
        workspaceID: String, recipientID: String, body: String, clientMessageID: String, attachmentID: String?
    ) async throws {
        sent.append((body, clientMessageID, attachmentID))
        if delay > 0 { try? await Task.sleep(nanoseconds: delay) }
        let failure = failures.isEmpty ? nil : failures.removeFirst()
        if failure == .beforeInsert { throw APIError.transport }
        if !rows.contains(where: { $0.id == clientMessageID }) {
            rows.append(TeamMessage(
                id: clientMessageID, senderId: "u1", recipientId: recipientID, body: body,
                attachment: nil, readAt: nil, createdAt: Date()
            ))
        }
        if failure == .afterInsert { throw APIError.transport }
    }
}

/// The colleague chat: what is typed stays the operator's, and one message is
/// one message however many times it had to be tried.
@MainActor
final class TeamThreadTests: XCTestCase {
    private var api: TeamAPI!
    private var appState: AppState!
    private var vm: TeamThreadViewModel!

    override func setUp() async throws {
        api = TeamAPI()
        appState = AppState(api: api)
        vm = TeamThreadViewModel(api: api)
    }

    private func send() async { await vm.send(workspaceID: "w1", peerID: "u2", appState: appState) }

    // MARK: - The composer

    func testWordsTypedDuringASendStay() async throws {
        await api.setDelay(200_000_000)
        vm.draft = "one"
        let sending = Task { await send() }
        let cleared = await eventually(timeout: 0.15) { vm.draft.isEmpty }
        XCTAssertTrue(cleared, "the field is the next message's as soon as this one is on its way")
        vm.draft = "two"
        await sending.value
        XCTAssertEqual(vm.draft, "two")
        let bodies = await api.sent.map(\.body)
        XCTAssertEqual(bodies, ["one"])
    }

    func testAFailedMessageComesBackAboveWhatWasTypedMeanwhile() async throws {
        await api.setDelay(200_000_000)
        await api.setFailures([.beforeInsert])
        vm.draft = "one"
        let sending = Task { await send() }
        _ = await eventually(timeout: 0.15) { vm.draft.isEmpty }
        vm.draft = "two"
        await sending.value
        XCTAssertEqual(vm.draft, "one\ntwo")
        XCTAssertTrue(vm.sendFailed)
    }

    /// An upload can take minutes: what the colleague writes meanwhile is read
    /// as it arrives, and what is on its way still ends up there, once.
    func testTheThreadIsReadWhileASendIsOnItsWay() async throws {
        await api.setDelay(300_000_000)
        vm.draft = "one"
        let sending = Task { await send() }
        _ = await eventually(timeout: 0.15) { vm.isSending }
        await api.receive("are you there?")
        await api.setDelay(0)
        await vm.poll(workspaceID: "w1", peerID: "u2")
        XCTAssertTrue(vm.isSending)
        XCTAssertEqual(vm.state.value?.map(\.body), ["are you there?"])
        await sending.value
        XCTAssertEqual(vm.state.value?.map(\.body), ["are you there?", "one"])
    }

    // MARK: - One message, one key

    func testAMessageWhoseAnswerWasLostIsSentAgainAsTheSameMessage() async throws {
        await api.setFailures([.afterInsert])
        vm.draft = "hello"
        await send()
        XCTAssertEqual(vm.draft, "hello")
        await send()
        let keys = await api.sent.map(\.key)
        XCTAssertEqual(keys.count, 2)
        XCTAssertEqual(keys.first, keys.last)
        XCTAssertEqual(vm.state.value?.map(\.body), ["hello"])
        XCTAssertEqual(vm.draft, "")
    }

    /// A reply typed on the banner may have arrived although its answer was
    /// lost: sent again from the thread, it is still that message.
    func testABannerReplySentAgainFromTheThreadIsTheSameMessage() async throws {
        vm.takeBack(UnsentReply(
            target: .colleague(workspaceID: "w1", peerID: "u2"), body: "on my way", clientID: "banner-key", error: .transport
        ))
        await send()
        let keys = await api.sent.map(\.key)
        XCTAssertEqual(keys, ["banner-key"])
        XCTAssertEqual(vm.draft, "")
    }

    func testTheSameWordsAfterASuccessAreAnotherMessage() async throws {
        for _ in 0..<2 {
            vm.draft = "ok"
            await send()
        }
        let keys = await api.sent.map(\.key)
        XCTAssertEqual(Set(keys).count, 2)
    }

    func testEditedWordsAfterAFailureAreAnotherMessage() async throws {
        await api.setFailures([.beforeInsert])
        vm.draft = "hello"
        await send()
        vm.draft = "hello there"
        await send()
        let keys = await api.sent.map(\.key)
        XCTAssertEqual(Set(keys).count, 2)
    }

    func testAFileIsTriedAgainUnderItsKey() async throws {
        await api.setFailures([.afterInsert])
        await vm.sendAttachment(
            data: Data("note".utf8), fileName: "a.m4a", mimeType: "audio/mp4",
            workspaceID: "w1", peerID: "u2", appState: appState
        )
        XCTAssertNotNil(vm.failedAttachment)
        vm.retryFailedAttachment(appState: appState)
        let again = await eventually { await self.api.sent.count == 2 }
        XCTAssertTrue(again)
        let sent = await api.sent
        XCTAssertEqual(sent.first?.key, sent.last?.key)
        XCTAssertEqual(sent.map(\.attachmentID), ["att-1", "att-1"])
        let rows = await api.rows
        XCTAssertEqual(rows.count, 1)
    }

    // MARK: - Opening

    func testAReadThatLeavesWithItsScreenIsNotAnError() async throws {
        await api.setDelay(5_000_000_000)
        let loading = Task { await vm.load(workspaceID: "w1", peerID: "u2", appState: appState) }
        try await Task.sleep(nanoseconds: 50_000_000)
        loading.cancel()
        await loading.value
        guard case .loading = vm.state else { return XCTFail("no error screen waits for the next visit") }
    }
}
