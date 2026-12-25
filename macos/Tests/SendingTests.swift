import XCTest
@testable import Webyar

/// Answers every request and keeps what was asked.
private final class SendStub: URLProtocol {
    nonisolated(unsafe) static var answer: (Int, String) = (200, "{}")
    nonisolated(unsafe) static var bodies: [[String: Any]] = []
    nonisolated(unsafe) static var timeouts: [TimeInterval] = []

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let url = request.url else { return }
        Self.bodies.append(Self.body(of: request))
        Self.timeouts.append(request.timeoutInterval)
        let response = HTTPURLResponse(url: url, statusCode: Self.answer.0, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(Self.answer.1.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    /// A URLProtocol is handed the body as a stream.
    private static func body(of request: URLRequest) -> [String: Any] {
        var data = request.httpBody ?? Data()
        if data.isEmpty, let stream = request.httpBodyStream {
            stream.open()
            defer { stream.close() }
            var buffer = [UInt8](repeating: 0, count: 4096)
            while case let n = stream.read(&buffer, maxLength: buffer.count), n > 0 { data.append(contentsOf: buffer[0..<n]) }
        }
        return ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any]) ?? [:]
    }
}

/// What is composed goes out once, however often it is tried.
@MainActor
final class SendingTests: XCTestCase {
    private let start = Date(timeIntervalSince1970: 1_790_000_000)

    private var api: WebyarAPI {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [SendStub.self]
        return WebyarAPI(client: ApiClient(store: MemorySessionStore("token"), session: URLSession(configuration: config)))
    }

    override func setUp() async throws {
        SendStub.answer = (200, "{}")
        SendStub.bodies = []
        SendStub.timeouts = []
    }

    // MARK: Ids

    func testARetryKeepsItsId() {
        var ids = SendIds(keep: 3_600)
        let first = ids.id(for: ["thread", "Hello"], now: start)
        XCTAssertEqual(ids.id(for: ["thread", "Hello"], now: start.addingTimeInterval(60)), first)
        // Every try counts from the last one.
        XCTAssertEqual(ids.id(for: ["thread", "Hello"], now: start.addingTimeInterval(3_650)), first)
    }

    func testAnythingChangedIsANewSend() {
        var ids = SendIds(keep: 3_600)
        let first = ids.id(for: ["thread", "Hello"], now: start)
        XCTAssertNotEqual(ids.id(for: ["thread", "Hello!"], now: start), first)
        XCTAssertNotEqual(ids.id(for: ["other", "Hello"], now: start), first)
        XCTAssertNotEqual(ids.id(for: ["thread", "Hello", "file"], now: start), first)
        XCTAssertEqual(ids.id(for: ["thread", "Hello"], now: start), first)
    }

    func testAMailCorrectedWithItsFileStillOnItKeepsItsId() {
        var ids = SendIds(keep: 3_600)
        let first = ids.id(for: ["mail", "Hello", "a"], files: ["a"], now: start)
        XCTAssertEqual(ids.id(for: ["mail", "Hello!", "a"], files: ["a"], now: start), first)
        // A file added on the way belongs to the same mail from then on.
        XCTAssertEqual(ids.id(for: ["mail", "Hello!", "a", "b"], files: ["a", "b"], now: start), first)
        XCTAssertEqual(ids.id(for: ["mail", "Hello", "b"], files: ["b"], now: start), first)
        // Another file, or none, is another mail.
        XCTAssertNotEqual(ids.id(for: ["mail", "Hello!", "c"], files: ["c"], now: start), first)
        XCTAssertNotEqual(ids.id(for: ["mail", "Hello!"], now: start), first)
        XCTAssertNotEqual(ids.id(for: ["mail", "Hey", "a"], files: ["a"], now: start.addingTimeInterval(3_601)), first)
    }

    func testAMailSentAgainWithItsFileAfterItWentOutIsANewSend() {
        var ids = SendIds(keep: 3_600)
        _ = ids.id(for: ["mail", "Hello", "a"], files: ["a"], now: start)
        let corrected = ids.id(for: ["mail", "Hello!", "a"], files: ["a"], now: start)
        ids.sent(["mail", "Hello!", "a"])
        XCTAssertNotEqual(ids.id(for: ["mail", "Hello!", "a"], files: ["a"], now: start), corrected)
    }

    func testTheSameWordsAfterTheyWentOutAreANewSend() {
        var ids = SendIds(keep: 3_600)
        let first = ids.id(for: ["thread", "Hello"], now: start)
        ids.sent(["thread", "Hello"])
        XCTAssertNotEqual(ids.id(for: ["thread", "Hello"], now: start), first)
    }

    func testAnIdIsForgottenAfterItsTime() {
        var ids = SendIds(keep: 3_600)
        let first = ids.id(for: ["thread", "Hello"], now: start)
        XCTAssertNotEqual(ids.id(for: ["thread", "Hello"], now: start.addingTimeInterval(3_601)), first)
    }

    // MARK: Requests

    func testAnEmailCarriesItsRequestId() async throws {
        var ids = SendIds(keep: 3_600)
        let id = ids.id(for: ["mail"])
        try await api.sendEmail(workspaceId: "w1", threadId: "t1", to: ["a@example.com"], subject: "Re: x", body: "Hello", clientRequestId: id)
        XCTAssertEqual(SendStub.bodies.last?["client_request_id"] as? String, id)
        // What the server takes for one.
        XCTAssertTrue((8...100).contains(id.count) && id.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") })
    }

    func testADictationCarriesItsIdAndWaitsForTheAnswer() async throws {
        try await api.aiSayNow("c1", body: "Say hello", attribution: "assistant", clientMessageId: "dictation-1")
        XCTAssertEqual(SendStub.bodies.last?["client_message_id"] as? String, "dictation-1")
        XCTAssertEqual(SendStub.timeouts.last, 90)
    }

    // MARK: The AI no longer holds the conversation

    func testAReleasedConversationIsSaidInWords() async {
        SendStub.answer = (409, #"{"error":"not_ai_managed"}"#)
        do {
            try await api.aiSayNow("c1", body: "Say hello", attribution: "assistant", clientMessageId: "dictation-1")
            XCTFail("a refusal must be thrown")
        } catch {
            XCTAssertEqual(error.apiError?.isNotAiManaged, true)
            for language in Language.allCases {
                let s = Strings(language)
                XCTAssertEqual(ErrorText.of(error, s), s["sayNowNotAiManaged"])
                XCTAssertNotEqual(s["sayNowNotAiManaged"], "sayNowNotAiManaged")
            }
        }
        XCTAssertFalse(ApiError(failure: .server, status: 409, serverMessage: "conflict").isNotAiManaged)
    }

    func testAnotherAiStateKeepsTheChannel() throws {
        let json = #"{"id":"c1","workspace_id":"w1","status":"open","ai_state":"ai_managed","metadata":{"ai_state":"ai_managed","channel":"telegram"}}"#
        var c = try JSON.decoder().decode(Conversation.self, from: Data(json.utf8))
        XCTAssertTrue(c.isAiManaged)
        c.setAiState("human_active")
        XCTAssertEqual(c.aiStateValue, "human_active")
        XCTAssertEqual(c.channelKey, "telegram")
        c.setAiState(nil)
        XCTAssertFalse(c.isAiManaged)
    }
}
