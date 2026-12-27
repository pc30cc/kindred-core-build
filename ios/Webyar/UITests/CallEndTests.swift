import XCTest

/// One press ends a call in WebYar: its screen goes, with no second button to
/// press on the way out.
final class CallEndTests: UITestCase {

    private func endsAtOnce(_ screen: String) {
        app.launchArguments += ["-WebyarScreen", screen]
        app.launch()
        let end = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "پایان")).firstMatch
        XCTAssertTrue(end.waitForExistence(timeout: 25), "no call on screen")
        end.tap()
        XCTAssertTrue(end.waitForNonExistence(timeout: 5), "the call is still on screen")
        XCTAssertFalse(app.buttons["تمام"].exists, "a second button came in its place")
    }

    /// The sample visitor's call has no room to join, so it fails before its
    /// screen is up: the screen says so and goes by itself.
    func testAVisitorsCallThatFailsClosesByItself() {
        app.launchArguments += ["-WebyarScreen", "call"]
        app.launch()
        let outcome = app.staticTexts["تماس برقرار نشد"]
        XCTAssertTrue(outcome.waitForExistence(timeout: 25), "no call on screen")
        XCTAssertTrue(outcome.waitForNonExistence(timeout: 10), "the call is still on screen")
    }

    func testAColleaguesCall() { endsAtOnce("colleagueCall") }
}
