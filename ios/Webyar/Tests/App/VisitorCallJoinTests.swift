import XCTest
@testable import Webyar

/// A visitor call is never joined beside a colleague call
/// (docs/operations/TEAM_CALLS.md, "iOS"). Three moments it is caught at:
/// - the offer is still out: withdrawn (`cancelInvitation`) before the
///   visitor can answer it;
/// - the visitor answered while the app slept, and a colleague's ring then
///   took the audio: the joined call ends, failed, the server told, no token
///   asked for;
/// - the colleague call began while the token was on its way: the same,
///   after the token, before any room.
private actor ScriptedAPI: TestAPIBase {
    let joined: Bool
    /// The visitor accepts after the last read and before the cancel lands.
    let joinedByTheCancel: Bool
    let cancelTakes: Duration
    let colleague: ColleagueSwitch
    private(set) var tokenAsks = 0
    private(set) var hungUp: [String] = []
    private(set) var cancelled: [String] = []

    init(joined: Bool, joinedByTheCancel: Bool = false, cancelTakes: Duration = .zero, colleague: ColleagueSwitch) {
        self.joined = joined
        self.joinedByTheCancel = joinedByTheCancel
        self.cancelTakes = cancelTakes
        self.colleague = colleague
    }

    func invitation(id: String) async throws -> CallInvitation {
        Self.invitation(id, joined: joined, otherwise: "pending")
    }

    private static func invitation(_ id: String, joined: Bool, otherwise: String) -> CallInvitation {
        CallInvitation(
            id: id, status: joined ? "joined" : otherwise, channel: "audio", conversationId: "c1",
            callSessionId: joined ? "session-1" : nil, expiresAt: Date().addingTimeInterval(-10)
        )
    }

    func callToken(callSessionID: String, displayName: String?) async throws -> CallToken {
        tokenAsks += 1
        colleague.onAfterToken()
        return CallToken(
            token: "t", provider: "livekit", wsURL: nil, rtcURL: nil,
            turn: nil, icePolicy: nil, warnings: nil
        )
    }

    func hangUp(callSessionID: String) async throws { hungUp.append(callSessionID) }
    func cancelInvitation(id: String) async throws -> CallInvitation {
        cancelled.append(id)
        try await Task.sleep(for: cancelTakes)
        return Self.invitation(id, joined: joined || joinedByTheCancel, otherwise: "cancelled")
    }
}

/// When the colleague call is on, as the session reads it.
private final class ColleagueSwitch: @unchecked Sendable {
    enum Mode { case always, never, fromSecondRead, afterToken }

    private let lock = NSLock()
    private let mode: Mode
    private var reads = 0
    private var tokenGiven = false

    init(_ mode: Mode) { self.mode = mode }

    func read() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        reads += 1
        switch mode {
        case .always: return true
        case .never: return false
        case .fromSecondRead: return reads > 1
        case .afterToken: return tokenGiven
        }
    }

    func onAfterToken() {
        lock.lock()
        tokenGiven = true
        lock.unlock()
    }
}

@MainActor
final class VisitorCallJoinTests: XCTestCase {
    private func run(joined: Bool, _ mode: ColleagueSwitch.Mode) async -> (CallSession, ScriptedAPI) {
        let colleague = ColleagueSwitch(mode)
        let api = ScriptedAPI(joined: joined, colleague: colleague)
        let call = session(api, colleague)
        call.start()
        for _ in 0..<300 where call.phase.isLive {
            if case .connecting = call.phase, mode == .never { break }
            try? await Task.sleep(for: .milliseconds(10))
        }
        return (call, api)
    }

    private func session(_ api: ScriptedAPI, _ colleague: ColleagueSwitch) -> CallSession {
        CallSession(
            invitation: CallInvitation(
                id: "inv-1", status: "pending", channel: "audio", conversationId: "c1",
                callSessionId: nil, expiresAt: Date().addingTimeInterval(-10)
            ),
            contactName: "Visitor",
            contactAvatarURL: nil,
            api: api,
            colleagueCallOn: { colleague.read() }
        )
    }

    /// A call whose invitation the last read said is still out.
    private func waiting(_ api: ScriptedAPI) async -> CallSession {
        let call = session(api, api.colleague)
        call.start()
        try? await Task.sleep(for: .milliseconds(50))
        return call
    }

    private func ended(_ call: CallSession) async {
        for _ in 0..<300 where call.phase.isLive {
            try? await Task.sleep(for: .milliseconds(10))
        }
    }

    func testEndOnAnInvitationNobodyAnsweredWithdrawsIt() async {
        let api = ScriptedAPI(joined: false, colleague: ColleagueSwitch(.never))
        let call = await waiting(api)
        await call.hangUp()
        await ended(call)
        XCTAssertEqual(call.phase, .ended(.hungUp))
        let cancelled = await api.cancelled
        XCTAssertEqual(cancelled, ["inv-1"])
        let hungUp = await api.hungUp
        XCTAssertEqual(hungUp, [])
    }

    /// The server says joined: the call is on, and goes on. (`ScriptedAPI`'s
    /// token names no server, which ends it a moment later.)
    func testEndPressedJustAfterTheVisitorAcceptedJoinsThem() async {
        let api = ScriptedAPI(joined: false, joinedByTheCancel: true, colleague: ColleagueSwitch(.never))
        let call = await waiting(api)
        await call.hangUp()
        await ended(call)
        let asks = await api.tokenAsks
        XCTAssertEqual(asks, 1, "the visitor's call is joined")
        XCTAssertEqual(call.phase, .ended(.failed("no_server_url")))
    }

    func testEndPressedTwiceEndsAtOnceAndLeavesNoVisitorWaiting() async {
        let api = ScriptedAPI(
            joined: false, joinedByTheCancel: true, cancelTakes: .milliseconds(200), colleague: ColleagueSwitch(.never)
        )
        let call = await waiting(api)
        await call.hangUp()
        await call.hangUp()
        XCTAssertEqual(call.phase, .ended(.hungUp))
        var hungUp = await api.hungUp
        for _ in 0..<300 where hungUp.isEmpty {
            try? await Task.sleep(for: .milliseconds(10))
            hungUp = await api.hungUp
        }
        XCTAssertEqual(hungUp, ["session-1"])
        let cancelled = await api.cancelled
        XCTAssertEqual(cancelled, ["inv-1"], "asked once")
        let asks = await api.tokenAsks
        XCTAssertEqual(asks, 0)
    }

    /// The screen went with the conversation it was over: nothing is joined
    /// with nobody to see it, and a visitor who got in is not left there.
    func testAScreenThatGoesWhileTheOfferIsOutJoinsNothing() async {
        let api = ScriptedAPI(joined: false, joinedByTheCancel: true, colleague: ColleagueSwitch(.never))
        let call = await waiting(api)
        await call.leave()
        XCTAssertEqual(call.phase, .ended(.hungUp))
        let hungUp = await api.hungUp
        XCTAssertEqual(hungUp, ["session-1"])
        let asks = await api.tokenAsks
        XCTAssertEqual(asks, 0)
    }

    func testAnOfferStillOutIsWithdrawnDuringAColleagueCall() async {
        let (call, api) = await run(joined: false, .always)
        XCTAssertEqual(call.phase, .ended(.failed(CallSession.colleagueCallReason)))
        let cancelled = await api.cancelled
        XCTAssertEqual(cancelled, ["inv-1"], "the visitor is never asked")
        let asks = await api.tokenAsks
        XCTAssertEqual(asks, 0)
    }

    func testAVisitorWhoAnsweredWhileTheAppSleptIsNotJoined() async {
        let (call, api) = await run(joined: true, .fromSecondRead)
        XCTAssertEqual(call.phase, .ended(.failed(CallSession.colleagueCallReason)))
        let asks = await api.tokenAsks
        XCTAssertEqual(asks, 0, "no token, no room")
        let hungUp = await api.hungUp
        XCTAssertEqual(hungUp, ["session-1"], "the server is told")
    }

    func testAColleagueCallBegunWhileTheTokenCameStopsTheJoin() async {
        let (call, api) = await run(joined: true, .afterToken)
        XCTAssertEqual(call.phase, .ended(.failed(CallSession.colleagueCallReason)))
        let asks = await api.tokenAsks
        XCTAssertEqual(asks, 1)
        let hungUp = await api.hungUp
        XCTAssertEqual(hungUp, ["session-1"], "the server is told, before any room")
    }

    func testWithoutAColleagueCallTheJoinGoesAhead() async {
        let (_, api) = await run(joined: true, .never)
        let asks = await api.tokenAsks
        XCTAssertEqual(asks, 1, "the join asked for its token")
    }

    /// `ScriptedAPI`'s token names no server.
    func testACallWithNoServerAddressEndsForTheServerToo() async {
        let (call, api) = await run(joined: true, .never)
        for _ in 0..<300 where call.phase.isLive {
            try? await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertEqual(call.phase, .ended(.failed("no_server_url")))
        var hungUp = await api.hungUp
        for _ in 0..<300 where hungUp.isEmpty {
            try? await Task.sleep(for: .milliseconds(10))
            hungUp = await api.hungUp
        }
        XCTAssertEqual(hungUp, ["session-1"], "the visitor is not left waiting for this phone")
    }

    func testTheOperatorIsToldWhyInItsOwnWords() {
        let outcome = CallOutcome.failed(CallSession.colleagueCallReason)
        XCTAssertEqual(outcome.title(.en), Str.callEndedForColleagueCall(.en))
        XCTAssertNotEqual(CallOutcome.failed("x").title(.en), Str.callEndedForColleagueCall(.en))
    }
}
