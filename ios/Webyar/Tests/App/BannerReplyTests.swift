import Foundation
import XCTest
@testable import Webyar

/// A reply typed on a banner exists nowhere but there. When it does not go, its
/// words are kept for the thread they were typed for, and the thread puts them
/// back in its composer and says so.
@MainActor
final class BannerReplyTests: XCTestCase {
    private var api: TestAPI!
    private var push: PushController!
    private let chat = PushTarget.conversation(workspaceID: "w1", conversationID: "c1")

    override func setUp() async throws {
        api = TestAPI()
        push = PushController(api: api)
    }

    private func reply(_ text: String, to userInfo: [AnyHashable: Any], notification: String = "n1") async {
        await push.handle(PushResponse(
            arrival: PushArrival(userInfo: userInfo), actionIdentifier: "REPLY",
            typedText: text, notificationID: notification
        ))
    }

    private let toTheVisitor: [AnyHashable: Any] = ["workspaceId": "w1", "conversationId": "c1"]
    private let toTheColleague: [AnyHashable: Any] = ["type": "team_message", "workspaceId": "w1", "peerId": "u2"]

    private func thread() throws -> (ChatViewModel, AppState) {
        let sync = SyncCoordinator(api: api, persistent: false, startsRealtime: false)
        sync.sessionChanged(userID: "u1", workspaceID: "w1")
        return (ChatViewModel(conversation: try conversation("c1"), api: api, sync: sync), AppState(api: api))
    }

    func testAReplyThatWentLeavesNothingBehind() async {
        await reply("hello", to: toTheVisitor)
        XCTAssertEqual(push.unsentReplies, [])
        XCTAssertNil(push.pendingOpen)
    }

    func testAReplyThatDidNotGoIsHandedToItsOwnThreadOnce() async {
        await api.setSendFailures([.beforeInsert])
        await reply("  hello ", to: toTheVisitor)
        XCTAssertEqual(push.pendingOpen, chat)
        XCTAssertEqual(push.takeUnsentReplies(for: .conversation(workspaceID: "w1", conversationID: "c2")), [])

        let mine = push.takeUnsentReplies(for: chat)
        XCTAssertEqual(mine.map(\.body), ["hello"])
        XCTAssertEqual(mine.first?.error, .transport)
        XCTAssertEqual(push.takeUnsentReplies(for: chat), [])
    }

    /// The first try may have arrived: sent again unchanged, it is the same
    /// message, under the same key.
    func testTheThreadSendsItAgainUnderTheSameKey() async throws {
        await api.setSendFailures([.beforeInsert])
        await reply("hello", to: toTheVisitor)
        let (vm, appState) = try thread()
        push.takeUnsentReplies(for: chat).forEach(vm.takeBack)
        XCTAssertEqual(vm.draft, "hello")
        XCTAssertEqual(vm.unsentReplyFailure, .transport)

        await vm.send(appState: appState)
        XCTAssertEqual(vm.draft, "")
        let keys = await api.sentKeys
        XCTAssertEqual(keys, [PushController.replyKey(notification: "n1", body: "hello"), keys[0]])
    }

    /// Only the answer was lost: the message is in the thread, so its words do
    /// not stay in the composer to be sent twice.
    func testAReplyThatArrivedAfterAllLeavesTheComposer() async throws {
        await api.setSendFailures([.afterInsert])
        await reply("hello", to: toTheVisitor)
        let (vm, appState) = try thread()
        push.takeUnsentReplies(for: chat).forEach(vm.takeBack)
        await vm.load(appState: appState)
        XCTAssertEqual(vm.state.value?.map(\.body), ["hello"])
        XCTAssertEqual(vm.draft, "")
        XCTAssertNil(vm.unsentReplyFailure)
    }

    func testWhatWasBeingWrittenStaysUnderIt() async throws {
        await api.setSendFailures([.beforeInsert])
        await reply("hello", to: toTheVisitor)
        let (vm, _) = try thread()
        vm.draft = "one more thing"
        push.takeUnsentReplies(for: chat).forEach(vm.takeBack)
        XCTAssertEqual(vm.draft, "hello\none more thing")
    }

    /// `TestAPI` answers no team message: the send fails.
    func testAColleaguesReplyGoesBackToTheColleaguesThread() async {
        await reply("on my way", to: toTheColleague)
        let vm = TeamThreadViewModel(api: api)
        push.takeUnsentReplies(for: .colleague(workspaceID: "w1", peerID: "u2")).forEach(vm.takeBack)
        XCTAssertEqual(vm.draft, "on my way")
        XCTAssertEqual(vm.unsentReplyFailure, .transport)
    }

    /// Without a network the thread may not be found either: then nothing on
    /// screen would say that the reply did not go.
    func testAReplyIsSaidWhenItsThreadCannotBeOpened() async {
        let colleague = PushTarget.colleague(workspaceID: "w1", peerID: "u2")
        push.couldNotOpen(colleague)
        XCTAssertNil(push.unopenedReply, "a plain tap has nothing to say")

        await reply("on my way", to: toTheColleague)
        XCTAssertNil(push.unopenedReply, "its thread is about to open and says it itself")
        push.couldNotOpen(colleague)
        XCTAssertEqual(push.unopenedReply?.body, "on my way")

        // Read, and the words still wait for their thread.
        push.dismissUnopenedReply()
        XCTAssertNil(push.unopenedReply)
        XCTAssertEqual(push.unsentReplies.count, 1)

        // Its thread has it now.
        push.couldNotOpen(colleague)
        _ = push.takeUnsentReplies(for: colleague)
        XCTAssertNil(push.unopenedReply)
    }

    func testTheWordsNeverOutliveTheSessionOrALock() async {
        await reply("on my way", to: toTheColleague)
        push.appLocked = true
        XCTAssertEqual(push.unsentReplies, [])

        push.appLocked = false
        await reply("on my way", to: toTheColleague)
        XCTAssertEqual(push.unsentReplies.count, 1)
        push.sessionEnded()
        XCTAssertEqual(push.unsentReplies, [])
    }
}
