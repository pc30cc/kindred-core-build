import XCTest
@testable import Webyar

/// Who has an inbox (docs/operations/CHAT_ROUTING.md, "Who receives chats"), and where the app opens for who has none.
@MainActor
final class InboxAccessTests: XCTestCase {
    private func plan(_ role: String?, _ json: String = "{}") throws -> WorkspacePlan {
        let root = try JSONDecoder().decode(JSONValue.self, from: Data(json.utf8))
        return WorkspacePlan.parse(root).with(role: role, aiAgent: nil, aiAuto: nil, callCenter: nil)
    }

    func testTheInboxIsForTheOwnerAdminsAndTheChatTeam() throws {
        for role in ["owner", "admin", "agent", "team_lead", "support_agent", "sales_agent"] {
            XCTAssertTrue(try plan(role).canUseInbox, role)
        }
        for role in ["marketing_manager", "seo_manager", "analyst", "developer", "billing", "viewer"] {
            XCTAssertFalse(try plan(role).canUseInbox, role)
        }
    }

    func testTheInboxStaysWhileTheRoleIsUnknown() throws {
        XCTAssertTrue(WorkspacePlan.loading.canUseInbox)
        XCTAssertTrue(WorkspacePlan.failed.canUseInbox)
        XCTAssertTrue(try plan(nil).canUseInbox)
    }

    func testARoleWithoutAnInboxOpensOnTheFirstSectionItHas() throws {
        let all = #"{"features":{"inbox_team_chat":true},"modules":{"contacts":true,"visitor_tracking":true}}"#
        XCTAssertEqual(Route.home(try plan("agent", all)), .inbox(.open))
        XCTAssertEqual(Route.home(try plan("viewer", all)), .colleagues)
        XCTAssertEqual(Route.home(try plan("viewer", #"{"modules":{"contacts":true,"visitor_tracking":true}}"#)), .contacts)
        XCTAssertEqual(Route.home(try plan("viewer", #"{"modules":{"visitor_tracking":true}}"#)), .visitors)
        let desk = try plan("viewer", #"{"modules":{"call_center":true}}"#).with(role: nil, aiAgent: nil, aiAuto: nil, callCenter: true)
        XCTAssertEqual(Route.home(desk), .calls)
        // Nothing else to open: the inbox's page, which says why it is empty.
        XCTAssertEqual(Route.home(try plan("viewer")), .inbox(.open))
    }
}
