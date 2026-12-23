import XCTest
@testable import Webyar

/// Who a conversation can be handed to, as the server decides it
/// (`checkAssignmentTarget` in server/services/conversationAssignment.ts). The
/// Android, Mac and Windows apps have the same cases.
final class WorkspaceMemberTests: XCTestCase {
    func testConversationsAreHandedToTheTeamOnly() throws {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        let members = try decoder.decode([WorkspaceMember].self, from: Data(#"""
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
        """#.utf8))
        let team = ["owner", "agent", "lead", "support", "sales"]
        XCTAssertEqual(members.filter { $0.takesConversations(me: "owner") }.map(\.userId), team)
        // An admin may take a chat themselves, and is offered to nobody else.
        XCTAssertEqual(members.filter { $0.takesConversations(me: "admin") }.map(\.userId), team + ["admin"])
        // A paused or suspended seat takes nothing, its own operator's choice included.
        XCTAssertFalse(members.contains { ["paused", "suspended"].contains($0.userId) && $0.takesConversations(me: $0.userId) })
    }
}
