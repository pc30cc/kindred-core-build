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

    // MARK: Who a conversation can be handed to

    func testConversationsAreHandedToTheTeamOnly() throws {
        let members = try decode([WorkspaceMember].self, #"""
        [{"id":"1","user_id":"owner","role":"owner","seat_locked":false},
         {"id":"2","user_id":"agent","role":"agent","seat_locked":false},
         {"id":"3","user_id":"lead","role":"team_lead"},
         {"id":"4","user_id":"support","role":"support_agent"},
         {"id":"5","user_id":"sales","role":"sales_agent"},
         {"id":"6","user_id":"admin","role":"admin"},
         {"id":"7","user_id":"billing","role":"billing"},
         {"id":"8","user_id":"viewer","role":"viewer"},
         {"id":"9","user_id":"paused","role":"agent","seat_locked":true},
         {"id":"10","user_id":"suspended","role":"agent","suspended_at":"2026-10-01T00:00:00Z"}]
        """#)
        let team = ["owner", "agent", "lead", "support", "sales"]
        XCTAssertEqual(members.filter { $0.takesConversations(me: "owner") }.map(\.userId), team)
        // An admin may take a chat themselves, and is offered to nobody else.
        XCTAssertEqual(members.filter { $0.takesConversations(me: "admin") }.map(\.userId), team + ["admin"])
        // A paused or suspended seat takes nothing, its own operator's choice included.
        XCTAssertFalse(members.contains { ["paused", "suspended"].contains($0.userId) && $0.takesConversations(me: $0.userId) })
    }

    // MARK: The message box's cursor

    func testTextGoesInWhereTheCursorIs() {
        let box = NSTextView()
        box.string = "Hello world"
        box.setSelectedRange(NSRange(location: 5, length: 0))
        XCTAssertTrue(DraftCaret.insert("\n", into: "Hello world", of: [box]))
        XCTAssertEqual(box.string, "Hello\n world")
        XCTAssertEqual(box.selectedRange(), NSRange(location: 6, length: 0))
        // Over the text selected.
        box.setSelectedRange(NSRange(location: 0, length: 6))
        XCTAssertTrue(DraftCaret.insert("👋", into: "Hello\n world", of: [box]))
        XCTAssertEqual(box.string, "👋 world")
    }

    func testAnotherFieldIsLeftAlone() {
        let search = NSTextView()
        search.string = "sara"
        XCTAssertFalse(DraftCaret.insert("👋", into: "Hello", of: [search]))
        XCTAssertEqual(search.string, "sara")
        // An empty box looks like any other empty field: the caller adds to the draft itself.
        search.string = ""
        XCTAssertFalse(DraftCaret.insert("👋", into: "", of: [search]))
        XCTAssertFalse(DraftCaret.insert("👋", into: "Hello", of: []))
        XCTAssertEqual(search.string, "")
    }

    // MARK: Roles in the colleagues list

    func testRolesAreNeverShownAsTheServersCodes() throws {
        for language in [Language.en, .fa, .tr] {
            let s = Strings(language)
            XCTAssertEqual(ColleaguesModel.roleLabel("owner", s), s["roleOwner"])
            XCTAssertEqual(ColleaguesModel.roleLabel("admin", s), s["roleAdmin"])
            for role in ["agent", "team_lead", "support_agent", "sales_agent"] {
                XCTAssertEqual(ColleaguesModel.roleLabel(role, s), s["roleAgent"], role)
            }
            for role in ["marketing_manager", "seo_manager", "analyst", "developer", "billing", "viewer", ""] {
                XCTAssertEqual(ColleaguesModel.roleLabel(role, s), "", role)
            }
        }
        // Under the name of a colleague nobody has written to yet.
        let list = try decode([Colleague].self, #"""
        [{"user_id":"a","role":"agent","email":"a@example.com"},
         {"user_id":"b","role":"billing","email":"b@example.com"},
         {"user_id":"c","role":"viewer"}]
        """#)
        let fa = Strings(.fa)
        XCTAssertEqual(list.map { ColleaguesModel.preview($0, fa) }, [fa["roleAgent"], "b@example.com", ""])
    }
}
