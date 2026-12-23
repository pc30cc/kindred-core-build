import XCTest
@testable import Webyar

/// Answers by path; a path not listed is a 404, as on a server that does not know it.
private final class MailboxStub: URLProtocol {
    nonisolated(unsafe) static var answers: [String: (Int, String)] = [:]

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let url = request.url else { return }
        let (status, body) = Self.answers[url.path] ?? (404, "{}")
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

/// Which mailbox the app reads and sends from, whichever provider it is with.
@MainActor
final class MailboxConnectionTests: XCTestCase {
    private let mailboxes = "/api/email-inbox/w1/mailboxes"
    private let gmail = "/api/plugins/gmail/connection"

    private func connection() async -> MailboxConnection? {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [MailboxStub.self]
        let client = ApiClient(store: MemorySessionStore("token"), session: URLSession(configuration: config))
        return await WebyarAPI(client: client).mailboxConnection(workspaceId: "w1")
    }

    override func setUp() async throws { MailboxStub.answers = [:] }

    func testAYahooMailboxIsConnectedUnderItsOwnAddress() async {
        MailboxStub.answers = [
            mailboxes: (200, #"{"mailboxes":[{"provider":"yahoo","address":"team@yahoo.example","status":"connected","unread":0}]}"#),
            gmail: (200, #"{"connection":{"connected":false,"emailAddress":null}}"#),
        ]
        let c = await connection()
        XCTAssertEqual(c?.connected, true)
        XCTAssertEqual(c?.emailAddress, "team@yahoo.example")
    }

    func testNoMailboxIsNotConnected() async {
        MailboxStub.answers = [mailboxes: (200, #"{"mailboxes":[]}"#)]
        let c = await connection()
        XCTAssertEqual(c?.connected, false)
        XCTAssertNil(c?.emailAddress)
    }

    func testAnOlderServerIsAskedForItsGmail() async {
        MailboxStub.answers = [gmail: (200, #"{"connection":{"connected":true,"emailAddress":"team@gmail.example","status":"connected"}}"#)]
        let c = await connection()
        XCTAssertEqual(c?.connected, true)
        XCTAssertEqual(c?.emailAddress, "team@gmail.example")
    }

    func testAFailedCheckSaysNothing() async {
        MailboxStub.answers = [
            mailboxes: (500, #"{"error":"email_inbox_unexpected_error"}"#),
            gmail: (200, #"{"connection":{"connected":false}}"#),
        ]
        let c = await connection()
        XCTAssertNil(c)
    }
}
