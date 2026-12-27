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

    func testTheShelvesPartTheKnownFromTheAnonymousAndLeaveTheLockedUnderAll() throws {
        let all = try JSONDecoder().decode([Contact].self, from: Data("""
        [{"id":"1","name":"Sara"},{"id":"2","phone":"0912"},{"id":"3","name":"  ","visitor_code":"8F2C"},
         {"id":"4","visitor_code":"V8••••","locked":true}]
        """.utf8))
        XCTAssertEqual(all.filter(ContactsShelf.all.holds).map(\.id), ["1", "2", "3", "4"])
        XCTAssertEqual(all.filter(ContactsShelf.known.holds).map(\.id), ["1", "2"])
        XCTAssertEqual(all.filter(ContactsShelf.anonymous.holds).map(\.id), ["3"])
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

    // MARK: - Pages

    private actor PagedAPI: TestAPIBase {
        private(set) var calls: [String] = []
        private(set) var asked: [[String]] = []
        var fails = false

        func fail(_ on: Bool) { fails = on }

        func contactsPage(
            workspaceID: String, shelf: ContactsShelf, words: String, after: ContactsCursor?, limit: Int
        ) async throws -> ContactsPage {
            calls.append("\(shelf.rawValue)|\(words)|\(after?.beforeID ?? "-")")
            if fails { throw APIError.transport }
            let all = (1...120).map { number in
                Contact(id: "\(number)", workspaceId: workspaceID, name: number % 2 == 0 ? "N\(number)" : nil, email: nil,
                        phone: nil, avatarURL: nil, visitorCode: "V\(number)", createdAt: nil)
            }
            let found = all.filter { contact in
                shelf.holds(contact) && (words.isEmpty || contact.visitorCode == words)
            }
            let start = after.flatMap { cursor in found.firstIndex { $0.id == cursor.beforeID }.map { $0 + 1 } } ?? 0
            let page = Array(found[start..<min(start + limit, found.count)])
            return ContactsPage(
                contacts: page,
                next: start + limit < found.count ? ContactsCursor(before: "t", beforeID: page.last!.id) : nil,
                counts: after == nil ? ContactsCounts(all: 120, known: 60, anonymous: 60) : nil
            )
        }

        func visitorIntel(workspaceID: String, contactIDs: [String]) async throws -> [String: VisitorProfile] {
            asked.append(contactIDs)
            return [:]
        }
    }

    func testThePagesComeOneAtATimeUntilThereAreNoMore() async {
        let api = PagedAPI()
        let model = ContactsViewModel(api: api, pause: .zero)
        let app = AppState(api: api)
        await model.load(workspaceID: "w1", appState: app)
        XCTAssertEqual(model.visible.count, 50)
        XCTAssertEqual(model.counts?.all, 120)
        await model.more(workspaceID: "w1", appState: app)
        await model.more(workspaceID: "w1", appState: app)
        XCTAssertEqual(model.visible.map(\.id), (1...120).map(String.init))
        XCTAssertFalse(model.hasMore)
        await model.more(workspaceID: "w1", appState: app)
        let calls = await api.calls
        XCTAssertEqual(calls, ["all||-", "all||50", "all||100"])
        // Each page's devices are asked about once.
        let asked = await api.asked
        XCTAssertEqual(asked.map(\.count), [50, 50, 20])
    }

    func testAShelfIsReadOnceAndWordsAreTheServersToFind() async {
        let api = PagedAPI()
        let model = ContactsViewModel(api: api, pause: .zero)
        let app = AppState(api: api)
        await model.load(workspaceID: "w1", appState: app)
        model.shelf = .known
        await model.answer(workspaceID: "w1", appState: app)
        XCTAssertEqual(model.visible.count, 50)
        XCTAssertTrue(model.visible.allSatisfy { $0.name != nil })
        model.shelf = .all
        await model.answer(workspaceID: "w1", appState: app)
        model.shelf = .known
        await model.answer(workspaceID: "w1", appState: app)

        // Beyond what was read so far, so only the server can find it.
        model.shelf = .all
        model.searchText = "V119"
        await model.answer(workspaceID: "w1", appState: app)
        XCTAssertEqual(model.visible.map(\.id), ["119"])
        // Cleared, the book is there without asking.
        model.searchText = ""
        await model.answer(workspaceID: "w1", appState: app)
        XCTAssertEqual(model.visible.count, 50)
        let calls = await api.calls
        XCTAssertEqual(calls, ["all||-", "known||-", "all|V119|-"])
    }

    func testAPageThatDoesNotComeKeepsTheListAndIsAskedForAgain() async {
        let api = PagedAPI()
        let model = ContactsViewModel(api: api, pause: .zero)
        let app = AppState(api: api)
        await model.load(workspaceID: "w1", appState: app)
        await api.fail(true)
        await model.more(workspaceID: "w1", appState: app)
        XCTAssertTrue(model.moreFailed)
        XCTAssertEqual(model.visible.count, 50)
        await api.fail(false)
        await model.retry(workspaceID: "w1", appState: app)
        XCTAssertFalse(model.moreFailed)
        XCTAssertEqual(model.visible.count, 100)
    }

    func testAPageOfNobodyIsPassedOverAndTheEndMoves() async {
        actor LockedAPI: TestAPIBase {
            func contactsPage(
                workspaceID: String, shelf: ContactsShelf, words: String, after: ContactsCursor?, limit: Int
            ) async throws -> ContactsPage {
                let page = Int(after?.beforeID ?? "0")!
                guard page == 7 else {
                    return ContactsPage(contacts: [], next: ContactsCursor(before: "t", beforeID: "\(page + 1)"))
                }
                return ContactsPage(contacts: [Contact(
                    id: "a", workspaceId: workspaceID, name: "A", email: nil, phone: nil, avatarURL: nil,
                    visitorCode: nil, createdAt: nil
                )])
            }
        }
        let api = LockedAPI()
        let model = ContactsViewModel(api: api, pause: .zero)
        let app = AppState(api: api)
        await model.load(workspaceID: "w1", appState: app)
        XCTAssertTrue(model.visible.isEmpty)
        XCTAssertTrue(model.hasMore)
        let first = model.end
        await model.more(workspaceID: "w1", appState: app)
        // Five pages of nobody at a time, and the list asks again.
        XCTAssertNotEqual(model.end, first)
        XCTAssertTrue(model.hasMore)
        await model.more(workspaceID: "w1", appState: app)
        XCTAssertEqual(model.visible.map(\.id), ["a"])
        XCTAssertFalse(model.hasMore)
    }

    func testAnOlderServersWholeBookIsStillShownAPageAtATime() async {
        actor OldAPI: TestAPIBase {
            private(set) var asked: [Int] = []
            func contacts(workspaceID: String) async throws -> [Contact] {
                (1...130).map {
                    Contact(id: "\($0)", workspaceId: workspaceID, name: "N\($0)", email: nil, phone: nil,
                            avatarURL: nil, visitorCode: nil, createdAt: nil)
                }
            }
            func visitorIntel(workspaceID: String, contactIDs: [String]) async throws -> [String: VisitorProfile] {
                asked.append(contactIDs.count)
                return Dictionary(uniqueKeysWithValues: contactIDs.map { ($0, VisitorProfile(geo: nil, device: nil)) })
            }
        }
        let api = OldAPI()
        let model = ContactsViewModel(api: api, pause: .zero)
        let app = AppState(api: api)
        await model.load(workspaceID: "w1", appState: app)
        XCTAssertEqual(model.visible.count, 50)
        XCTAssertEqual(model.counts?.all, 130)
        await model.more(workspaceID: "w1", appState: app)
        XCTAssertEqual(model.visible.count, 100)
        let asked = await api.asked
        XCTAssertEqual(asked, [50, 50])
        model.searchText = "n130"
        XCTAssertEqual(model.visible.map(\.id), ["130"])
    }

    func testTheAnswerTellsAPageFromAWholeBook() throws {
        let whole = try JSONDecoder().decode(ContactsPage.self, from: Data(#"{"contacts":[]}"#.utf8))
        XCTAssertTrue(whole.isWhole)
        let last = try JSONDecoder().decode(ContactsPage.self, from: Data(#"{"contacts":[],"next":null}"#.utf8))
        XCTAssertFalse(last.isWhole)
        XCTAssertNil(last.next)
        let page = try JSONDecoder().decode(ContactsPage.self, from: Data(
            #"{"contacts":[],"next":{"before":"2026-01-01T00:00:00.123456+00:00","before_id":"x"},"counts":{"all":3,"known":2,"anonymous":1}}"#.utf8
        ))
        XCTAssertEqual(page.next, ContactsCursor(before: "2026-01-01T00:00:00.123456+00:00", beforeID: "x"))
        XCTAssertEqual(page.counts?.known, 2)
    }
}
