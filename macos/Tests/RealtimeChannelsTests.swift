import XCTest
@testable import Webyar

/// The realtime routes: a token for every channel but the ones refused.
private final class ChannelsStub: URLProtocol {
    nonisolated(unsafe) static var refused: Set<String> = []
    nonisolated(unsafe) static var failing: Set<String> = []
    nonisolated(unsafe) static var expiresAt: Int64 = 0
    nonisolated(unsafe) static var asked: [String] = []

    static func count(_ route: String) -> Int { asked.filter { $0 == route }.count }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let url = request.url else { return }
        let route = url.lastPathComponent
        Self.asked.append(route)
        let status = Self.refused.contains(route) ? 403 : Self.failing.contains(route) ? 500 : 200
        let body = status != 200 ? #"{"error":"inbox_not_allowed"}"#
            : #"{"vendor":"centrifugo","ws_url":"wss://rt.example/connection/websocket","channel":"\#(route)","token":"t","expires_at":\#(Self.expiresAt)}"#
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

/// A server that accepts every command until `drop()`, and then closes.
@MainActor
private final class SocketStub: RealtimeSocket {
    private(set) var channels: [String] = []
    private var answers: [String] = []
    private var waiting: CheckedContinuation<URLSessionWebSocketTask.Message, Error>?
    private var closed = false

    nonisolated init() {}

    nonisolated func resume() {}

    nonisolated func send(_ message: URLSessionWebSocketTask.Message) async throws {
        guard case .string(let text) = message else { return }
        await take(text)
    }

    nonisolated func receive() async throws -> URLSessionWebSocketTask.Message { try await next() }

    nonisolated func cancel(with closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) { Task { await self.drop() } }

    func drop() {
        closed = true
        waiting?.resume(throwing: URLError(.networkConnectionLost))
        waiting = nil
    }

    private func take(_ text: String) {
        guard let command = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any], let id = command["id"] as? Int else { return }
        if let channel = (command["subscribe"] as? [String: Any])?["channel"] as? String { channels.append(channel) }
        let answer = #"{"id":\#(id)}"#
        if let waiting {
            self.waiting = nil
            waiting.resume(returning: .string(answer))
        } else {
            answers.append(answer)
        }
    }

    private func next() async throws -> URLSessionWebSocketTask.Message {
        if !answers.isEmpty { return .string(answers.removeFirst()) }
        if closed { throw URLError(.networkConnectionLost) }
        return try await withCheckedThrowingContinuation { waiting = $0 }
    }
}

/// Which channels a member joins, and how a lost connection is tried again.
@MainActor
final class RealtimeChannelsTests: XCTestCase {
    private var sockets: [SocketStub] = []
    private var dropsAtOnce = false

    private func realtime() -> InboxRealtime {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [ChannelsStub.self]
        let api = WebyarAPI(client: ApiClient(store: MemorySessionStore("token"), session: URLSession(configuration: config)))
        return InboxRealtime(api: api, workspaceId: "w1", allowed: { true }, openSocket: { _ in
            let socket = SocketStub()
            MainActor.assumeIsolated {
                self.sockets.append(socket)
                if self.dropsAtOnce { socket.drop() }
            }
            return socket
        })
    }

    private func wait(_ seconds: Double = 5, until done: () -> Bool) async {
        let end = Date().addingTimeInterval(seconds)
        while !done(), Date() < end { try? await Task.sleep(nanoseconds: 20_000_000) }
    }

    override func setUp() async throws {
        ChannelsStub.refused = []
        ChannelsStub.failing = []
        ChannelsStub.expiresAt = Int64(Date().addingTimeInterval(1_800).timeIntervalSince1970 * 1000)
        ChannelsStub.asked = []
        sockets = []
        dropsAtOnce = false
    }

    func testAMemberWithAnInboxJoinsEveryChannel() async {
        let rt = realtime()
        rt.start()
        await wait { rt.teamChannelJoined }
        XCTAssertTrue(rt.isConnected)
        XCTAssertEqual(sockets.first?.channels, ["operator-inbox-subscribe", "operator-presence-subscribe", "operator-user-subscribe"])
        rt.stop()
    }

    func testAMemberWithoutAnInboxStillGetsTeamChatAndPresence() async {
        ChannelsStub.refused = ["operator-inbox-subscribe"]
        let rt = realtime()
        var present = false
        rt.onPresenceJoined = { present = true }
        rt.wantsVisitors = true
        rt.start()
        await wait { rt.teamChannelJoined && (sockets.first?.channels.count ?? 0) == 3 }
        XCTAssertTrue(present)
        XCTAssertTrue(rt.teamChannelJoined)
        // The inbox is not live for them: its pollers keep their own pace.
        XCTAssertFalse(rt.isConnected)
        XCTAssertEqual(sockets.first?.channels, ["operator-presence-subscribe", "operator-user-subscribe", "operator-visitors-subscribe"])
        rt.stop()
    }

    func testARefusedInboxIsNotAskedForOnEveryConnection() async {
        ChannelsStub.refused = ["operator-inbox-subscribe"]
        let rt = realtime()
        rt.start()
        await wait { rt.teamChannelJoined }
        sockets.first?.drop()
        await wait { sockets.count == 2 && rt.teamChannelJoined }
        XCTAssertTrue(rt.teamChannelJoined)
        XCTAssertEqual(ChannelsStub.count("operator-connect"), 2)
        XCTAssertEqual(ChannelsStub.count("operator-inbox-subscribe"), 1)
        rt.stop()
    }

    func testNoChannelAtAllOpensNoSocket() async {
        ChannelsStub.refused = ["operator-inbox-subscribe", "operator-presence-subscribe", "operator-user-subscribe"]
        let rt = realtime()
        rt.start()
        await wait(1.5) { !sockets.isEmpty || ChannelsStub.count("operator-connect") > 1 }
        XCTAssertTrue(sockets.isEmpty)
        XCTAssertEqual(ChannelsStub.count("operator-connect"), 1)
        rt.stop()
    }

    func testChannelsThatCouldNotBeAskedForAreAskedForAgainSoon() async {
        ChannelsStub.refused = ["operator-inbox-subscribe"]
        ChannelsStub.failing = ["operator-presence-subscribe", "operator-user-subscribe"]
        let rt = realtime()
        rt.start()
        await wait { ChannelsStub.count("operator-user-subscribe") == 1 }
        ChannelsStub.failing = []
        await wait { rt.teamChannelJoined }
        XCTAssertTrue(rt.teamChannelJoined)
        XCTAssertEqual(ChannelsStub.count("operator-inbox-subscribe"), 1)
        rt.stop()
    }

    /// The Mac's clock past the tokens' end: a socket that fails is a failure, not a token renewal.
    func testAFailingSocketIsRetriedWithAPauseWhateverTheClockSays() async {
        ChannelsStub.expiresAt = Int64(Date().addingTimeInterval(-600).timeIntervalSince1970 * 1000)
        dropsAtOnce = true
        let rt = realtime()
        rt.start()
        await wait(0.6) { false }
        XCTAssertEqual(ChannelsStub.count("operator-connect"), 1)
        rt.stop()
    }
}
