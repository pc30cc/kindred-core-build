import Foundation
import XCTest
@testable import Webyar

/// A server that answers every send and upload with one failure.
private actor RefusingAPI: TestAPIBase {
    private let error: APIError
    init(_ error: APIError) { self.error = error }

    func messagePage(conversationID: String, request: ThreadSync.Request) async throws -> ThreadPage {
        ThreadPage(messages: [], delta: false, cursor: nil)
    }

    func send(body: String, conversationID: String, workspaceID: String, clientMessageID: String, attachmentID: String?) async throws {
        throw error
    }

    func sendTeamMessage(workspaceID: String, recipientID: String, body: String, clientMessageID: String, attachmentID: String?) async throws {
        throw error
    }

    func uploadAttachment(
        conversationID: String?, workspaceID: String, fileName: String, mimeType: String,
        data: Data, onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> String {
        throw error
    }
}

/// What the alert says when something did not go: the connection only when it
/// was the connection (`SendFailure`).
@MainActor
final class SendFailureTests: XCTestCase {

    private func chat(_ api: RefusingAPI) throws -> ChatViewModel {
        ChatViewModel(
            conversation: try conversation("c1"), api: api,
            sync: SyncCoordinator(api: api, persistent: false, startsRealtime: false)
        )
    }

    func testARefusedMessageIsNotCalledALostConnection() async throws {
        let api = RefusingAPI(.server(status: 403, message: nil))
        let appState = AppState(api: api)
        let vm = try chat(api)
        vm.draft = "hello"
        await vm.send(appState: appState)
        XCTAssertTrue(vm.sendFailed)
        XCTAssertEqual(vm.sendFailure?.title(.fa), Str.sayNowFailed(.fa))
        XCTAssertEqual(vm.sendFailure?.message(.fa), Str.errorNotAllowed(.fa))

        vm.dismissSendError()
        XCTAssertFalse(vm.sendFailed)
    }

    func testALostConnectionStillIs() async throws {
        let api = RefusingAPI(.transport)
        let appState = AppState(api: api)
        let vm = try chat(api)
        vm.draft = "hello"
        await vm.send(appState: appState)
        XCTAssertEqual(vm.sendFailure?.title(.en), Str.offlineTitle(.en))
        XCTAssertEqual(vm.sendFailure?.message(.en), Str.offlineBody(.en))
    }

    func testARefusedFileSaysWhatIsWrongWithIt() async throws {
        let api = RefusingAPI(.server(status: 415, message: "File type not allowed"))
        let appState = AppState(api: api)
        let vm = try chat(api)
        await vm.sendAttachment(data: Data("x".utf8), fileName: "a.bin", mimeType: "application/pdf", appState: appState)
        XCTAssertEqual(vm.sendFailure?.message(.en), Str.fileTypeNotAllowed(.en))
        XCTAssertNotNil(vm.failedAttachment)
    }

    func testAPhotoThatIsNotAPictureIsNotAConnectionProblem() async throws {
        let api = RefusingAPI(.transport)
        let appState = AppState(api: api)
        let vm = try chat(api)
        await vm.stagePhoto(data: Data("no".utf8), fileName: "a.jpg", mimeType: "image/jpeg", appState: appState)
        XCTAssertEqual(vm.sendFailure, .unreadablePhoto)
        XCTAssertEqual(vm.sendFailure?.title(.tr), Str.attachmentFailed(.tr))
        XCTAssertNil(vm.sendFailure?.message(.tr))
    }

    func testTheColleagueChatSaysTheSame() async throws {
        let api = RefusingAPI(.server(status: 404, message: "Recipient is not a member"))
        let appState = AppState(api: api)
        let vm = TeamThreadViewModel(api: api)
        vm.draft = "hello"
        await vm.send(workspaceID: "w1", peerID: "u2", appState: appState)
        XCTAssertEqual(vm.draft, "hello")
        XCTAssertEqual(vm.sendFailure?.title(.en), Str.sayNowFailed(.en))
        XCTAssertEqual(vm.sendFailure?.message(.en), Str.errorNotFound(.en))
    }

    /// The server's own sentence is not shown here, in English either.
    func testTheServersWordsAreNotShown() {
        let failure = SendFailure(APIError.server(status: 403, message: "Upgrade your plan"))
        XCTAssertEqual(failure.message(.en), Str.errorNotAllowed(.en))
    }
}
