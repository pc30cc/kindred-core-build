import Foundation
import XCTest
@testable import Webyar

/// A contact over the plan's limit arrives without its details and with
/// `locked: true` (server/services/billing/locks/redact.ts).
@MainActor
final class ContactsViewModelTests: XCTestCase {
    private actor ContactsAPI: TestAPIBase {
        private(set) var asked: [[String]] = []

        func contacts(workspaceID: String) async throws -> [Contact] {
            try JSONDecoder().decode([Contact].self, from: Data("""
            [{"id":"p-1","workspace_id":"w1","name":"Sara","email":"sara@example.com","locked":false},
             {"id":"p-2","workspace_id":"w1","name":null,"email":null,"phone":null,"visitor_code":"V8••••","locked":true},
             {"id":"p-3","workspace_id":"w1","name":"Deniz"}]
            """.utf8))
        }

        func visitorIntel(workspaceID: String, contactIDs: [String]) async throws -> [String: VisitorProfile] {
            asked.append(contactIDs)
            return [:]
        }
    }

    func testALockedContactIsKnownAsLockedAndNotAskedAbout() async throws {
        let api = ContactsAPI()
        let model = ContactsViewModel(api: api)
        await model.load(workspaceID: "w1", appState: AppState(api: api))

        // An answer without the field (an older server) locks nobody.
        XCTAssertEqual(model.visible.map(\.isLocked), [false, true, false])
        let asked = await api.asked
        XCTAssertEqual(asked, [["p-1", "p-3"]])
    }
}
