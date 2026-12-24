import Foundation
import XCTest
@testable import Webyar

/// The realtime routes, as they answer a member whose role has no Inbox.
private actor ChannelsAPI: TestAPIBase {
    private(set) var connects = 0
    private(set) var inboxAsks = 0
    private(set) var ownAsks = 0
    /// The member's own channel fails this many times before it answers.
    private var ownFailures: Int

    init(ownFailures: Int = 0) { self.ownFailures = ownFailures }

    func realtimeConnect(workspaceID: String, intent: String) async throws -> RealtimeConnect {
        connects += 1
        return RealtimeConnect(vendor: "centrifugo", wsURL: "wss://rt.example/connection/websocket", token: "t", expiresAt: nil)
    }

    func realtimeInboxSubscribe(workspaceID: String) async throws -> RealtimeSubscribe {
        inboxAsks += 1
        throw APIError.server(status: 403, message: "inbox_not_allowed")
    }

    func realtimeUserSubscribe(workspaceID: String) async throws -> RealtimeSubscribe {
        ownAsks += 1
        if ownFailures > 0 {
            ownFailures -= 1
            throw APIError.transport
        }
        // None to give, so that no test opens a socket.
        return RealtimeSubscribe(vendor: "disabled", channel: nil, token: nil, expiresAt: nil)
    }
}

/// Which channels are asked for when the inbox one is refused, and how often.
@MainActor
final class RealtimeChannelsTests: XCTestCase {
    func testAMemberWithoutAnInboxIsAskedForTheirOwnChannelAndThenLeftAlone() async throws {
        let api = ChannelsAPI()
        let realtime = InboxRealtime(api: api, workspaceID: "w1")
        realtime.start()
        // Past the first steps of the short backoff (1 s, then 2 s).
        try await Task.sleep(nanoseconds: 2_500_000_000)
        realtime.stop()

        let counts = await [api.connects, api.inboxAsks, api.ownAsks]
        XCTAssertEqual(counts, [1, 1, 1], "nothing granted waits for the long retry")
    }

    func testAFailedRequestForTheOwnChannelIsTriedAgainSoonWithoutAskingForTheInbox() async throws {
        let api = ChannelsAPI(ownFailures: 1)
        let realtime = InboxRealtime(api: api, workspaceID: "w1")
        realtime.start()
        try await Task.sleep(nanoseconds: 2_500_000_000)
        realtime.stop()

        let counts = await [api.connects, api.inboxAsks, api.ownAsks]
        XCTAssertEqual(counts, [2, 1, 2])
    }
}
