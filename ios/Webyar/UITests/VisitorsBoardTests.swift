import XCTest

/// WebYar's visitors list: everybody on the card of the page they are
/// reading, each with a way straight into the chat.
final class VisitorsBoardTests: UITestCase {

    private func openList() {
        app.launchArguments += ["-WebyarScreen", "visitors"]
        app.launch()
        let list = app.buttons["فهرست"].firstMatch
        XCTAssertTrue(list.waitForExistence(timeout: 25))
        list.tap()
    }

    /// Without the marks the interpolated label isolates its parts with.
    private func button(_ words: String, _ name: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", words, name)).firstMatch
    }

    func testTheBubbleGoesStraightToTheChat() {
        openList()
        let chat = button("باز کردن گفت‌وگو", "مریم حسینی")
        XCTAssertTrue(chat.waitForExistence(timeout: 10))
        chat.tap()
        XCTAssertTrue(app.textFields[A11yID.composerField].firstMatch.waitForExistence(timeout: 15))
    }

    func testANameOpensTheVisitorsPage() {
        openList()
        let row = button("Tehran", "مریم حسینی")
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        XCTAssertTrue(app.navigationBars["جزئیات بازدیدکننده"].waitForExistence(timeout: 10))
    }
}
