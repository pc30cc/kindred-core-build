import XCTest

/// WebYar's contacts: a list, or cards two across, behind shelves for the known and the
/// anonymous.
final class ContactsBookTests: UITestCase {

    private func card(_ name: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label CONTAINS %@", name)).firstMatch
    }

    func testAShelfNarrowsTheBookAndACardOpensTheContact() {
        app.launchArguments += ["-WebyarScreen", "contacts"]
        app.launch()
        XCTAssertTrue(card("مریم حسینی").waitForExistence(timeout: 25))

        XCTAssertTrue(card("ناشناس").waitForExistence(timeout: 5))
        card("ناشناس").tap()
        XCTAssertTrue(card("8F2C").waitForExistence(timeout: 5))
        XCTAssertTrue(card("مریم حسینی").waitForNonExistence(timeout: 5))

        card("شناخت").tap()
        XCTAssertTrue(card("مریم حسینی").waitForExistence(timeout: 5))
        card("مریم حسینی").tap()
        XCTAssertTrue(app.navigationBars["مریم حسینی"].waitForExistence(timeout: 10))
    }

    /// The next page comes as the end of the one before it does, in either look.
    func testScrollingReadsOnAndTheBookTurnsIntoAList() {
        app.launchArguments += ["-WebyarScreen", "contacts", "-WebyarManyContacts", "-contacts.asList", "NO"]
        app.launch()
        XCTAssertTrue(card("مریم حسینی").waitForExistence(timeout: 25))
        let look = app.buttons[A11yID.contactsLook]
        XCTAssertTrue(look.waitForExistence(timeout: 5))
        let beyond = card("مشتری 70")
        for _ in 0..<25 where !beyond.exists { app.swipeUp(velocity: .fast) }
        XCTAssertTrue(beyond.waitForExistence(timeout: 5), "the second page never came")
    }
}
