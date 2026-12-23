import AppKit
import XCTest
@testable import Webyar

/// The call desk, who a conversation can be handed to, the message box's
/// cursor, and the colleagues list's words.
@MainActor
final class DeskAndComposerTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ text: String) throws -> T {
        try JSON.decoder().decode(type, from: Data(text.utf8))
    }

    // MARK: Ending a call

    func testAHandedOnCallIsNeverEndedForTheColleague() {
        let all: [CallOutcome] = [.hungUp, .visitorLeft, .declined, .expired, .failed, .transferred]
        // Whatever ended this page: the connection lost, the visitor gone, nobody there.
        for outcome in all { XCTAssertFalse(outcome.endsCall(handedOn: true), "\(outcome)") }
        // Still this operator's call: every end reaches the server.
        for outcome in all where outcome != .transferred { XCTAssertTrue(outcome.endsCall(handedOn: false), "\(outcome)") }
        XCTAssertFalse(CallOutcome.transferred.endsCall(handedOn: false))
    }

    // MARK: Earlier calls from the same visitor

    func testEarlierCallsAreTheVisitorsOtherCalls() throws {
        let log = try decode([CallSession].self, #"""
        [{"id":"now","visitor_session_id":"v1","visitor_email":"a@example.com"},
         {"id":"same-session","visitor_session_id":"v1"},
         {"id":"same-email","visitor_session_id":"v2","visitor_email":"A@Example.com"},
         {"id":"same-phone","visitor_session_id":"v3","visitor_phone":"+100"},
         {"id":"someone-else","visitor_session_id":"v4","visitor_email":"b@example.com","visitor_phone":""}]
        """#)
        var call = log[0]
        XCTAssertEqual(CallCenterModel.earlierCalls(than: call, in: log).map(\.id), ["same-session", "same-email"])
        call.visitorPhone = "+100"
        XCTAssertEqual(CallCenterModel.earlierCalls(than: call, in: log).map(\.id), ["same-session", "same-email", "same-phone"])
        call.visitorPhone = ""
        XCTAssertEqual(CallCenterModel.earlierCalls(than: call, in: log).map(\.id), ["same-session", "same-email"])
    }
}
