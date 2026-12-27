import XCTest
@testable import Webyar

/// The visitors list gathered by the page they are reading.
final class VisitorPageGroupTests: XCTestCase {

    private func visitor(_ id: String, _ page: String?, _ presence: VisitorPresence = .online) -> LiveVisitor {
        LiveVisitor(id: id, presence: presence, currentPage: page)
    }

    func testTheBusiestPageComesFirstAndTheRestKeepTheirOrder() {
        let groups = VisitorPageGroup.of([
            visitor("1", "https://shop.example/a"), visitor("2", "https://shop.example/b"),
            visitor("3", "https://shop.example/c"), visitor("4", "https://shop.example/c"),
        ])
        XCTAssertEqual(groups.map(\.id), ["shop.example/c", "shop.example/a", "shop.example/b"])
        XCTAssertEqual(groups[0].visitors.map(\.id), ["3", "4"])
    }

    func testOnePageThroughTwoCampaignsIsOnePage() {
        let groups = VisitorPageGroup.of([
            visitor("1", "https://shop.example/a?utm_source=x"), visitor("2", "https://shop.example/a#top"),
        ])
        XCTAssertEqual(groups.map(\.id), ["shop.example/a"])
    }

    func testTheUnknownAndTheGoneComeLastAndNobodyIsLost() {
        let groups = VisitorPageGroup.of([
            visitor("1", nil), visitor("2", "https://shop.example/a", .offline),
            visitor("3", nil), visitor("4", "https://shop.example/a", .idle),
        ])
        XCTAssertEqual(groups.map(\.id), ["shop.example/a", "", "gone"])
        XCTAssertEqual(groups.flatMap(\.visitors).count, 4)
        XCTAssertTrue(groups[2].isGone)
    }

    func testNobodyIsNoGroups() {
        XCTAssertTrue(VisitorPageGroup.of([]).isEmpty)
    }
}
