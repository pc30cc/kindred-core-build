import XCTest

/// Resolving or closing a conversation from inside it ends that screen's work:
/// the operator is back on the list, without tapping Back.
final class ConversationClosingTests: UITestCase {

    private var menu: XCUIElement { app.buttons[A11yID.conversationMenu] }

    /// Opens the first conversation and picks a status in its menu.
    private func open(andPick status: String) {
        launchToInbox()
        let row = app.cells.containing(.any, identifier: A11yID.conversationRow("c-1")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 15), "no conversation to open")
        row.tap()
        XCTAssertTrue(menu.waitForExistence(timeout: 10), "the conversation did not open")
        menu.tap()
        let change = app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "وضعیت مکالمه")).firstMatch
        XCTAssertTrue(change.waitForExistence(timeout: 10), "no way to change the status")
        change.tap()
        let choice = app.buttons[status].firstMatch
        XCTAssertTrue(choice.waitForExistence(timeout: 5), "«\(status)» is not offered")
        choice.tap()
    }

    func testResolvingGoesBackToTheList() {
        open(andPick: "حل‌شده")
        XCTAssertTrue(waitForDisappearance(menu, timeout: 8), "still inside the resolved conversation")
        let row = app.cells.containing(.any, identifier: A11yID.conversationRow("c-1")).firstMatch
        XCTAssertTrue(waitForDisappearance(row, timeout: 8), "the list still shows it as open")
    }

    func testClosingGoesBackToTheList() {
        open(andPick: "بسته")
        XCTAssertTrue(waitForDisappearance(menu, timeout: 8), "still inside the closed conversation")
    }

    /// Waiting on somebody is not the end of it.
    func testPendingStaysInTheConversation() {
        open(andPick: "در انتظار")
        XCTAssertFalse(waitForDisappearance(menu, timeout: 3), "a pending conversation was left")
    }
}
