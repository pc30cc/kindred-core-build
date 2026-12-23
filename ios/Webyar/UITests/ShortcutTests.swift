import XCTest

/// The composer's saved replies — the console's lightning bolt, on a phone.
///
/// The thing worth testing is not that a sheet opens. It is that what lands in
/// the draft has had its placeholders filled in: a reply stored as
/// "Hello {{contact.name}}" must reach the visitor as a greeting, not as a
/// template. The sample backend's first reply carries two of them, one that
/// resolves and one that does not, which is exactly the pair that matters.
final class ShortcutTests: UITestCase {

    func testAReplyIsInsertedWithItsPlaceholdersFilledIn() {
        openChat()

        app.buttons[A11yID.shortcutsButton].tap()

        let greeting = app.buttons[A11yID.shortcutRow("cr-1")]
        XCTAssertTrue(greeting.waitForExistence(timeout: 10), "the saved replies never listed")
        greeting.tap()

        let composer = composerField()
        XCTAssertTrue(composer.waitForExistence(timeout: 5))

        let draft = composer.value as? String ?? ""
        XCTAssertTrue(
            draft.contains("Sample Workspace"),
            "{{workspace.name}} was not filled in — draft was \(draft)"
        )
        XCTAssertFalse(
            draft.contains("{{workspace.name}}"),
            "the placeholder was inserted verbatim — draft was \(draft)"
        )
    }

    /// A name with nothing behind it is left out, with the space it stood in:
    /// "Hello {{contact.name}}, thanks" reads "Hello, thanks", as on the web.
    func testAPlaceholderWithNoValueIsLeftOut() {
        // A visitor who never gave a name, so `{{contact.name}}` has nothing
        // to resolve to. This is the ordinary case, not a contrived one: most
        // threads start from somebody anonymous.
        app.launchArguments += ["-WebyarScreen", "anonymousChat"]
        app.launch()

        let composer = composerField()
        XCTAssertTrue(composer.waitForExistence(timeout: 25), "the anonymous chat never opened")

        app.buttons[A11yID.shortcutsButton].tap()
        let greeting = app.buttons[A11yID.shortcutRow("cr-1")]
        XCTAssertTrue(greeting.waitForExistence(timeout: 10))
        greeting.tap()

        let draft = composer.value as? String ?? ""
        XCTAssertTrue(
            draft.hasPrefix("Hello, thanks"),
            "the placeholder was not left out — draft was \(draft)"
        )
        XCTAssertTrue(
            draft.contains("Sample Workspace"),
            "the resolvable one was not filled in either — draft was \(draft)"
        )
    }

    /// Searching narrows the list.
    func testSearchingFiltersTheSavedReplies() {
        openChat()
        app.buttons[A11yID.shortcutsButton].tap()

        XCTAssertTrue(
            app.buttons[A11yID.shortcutRow("cr-1")].waitForExistence(timeout: 10)
        )
        XCTAssertTrue(app.buttons[A11yID.shortcutRow("cr-3")].exists)

        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 5), "the picker has no search field")
        search.tap()
        search.typeText("bye")

        // The third one is titled "Closing" with the shortcut "bye"; the first
        // matches neither.
        XCTAssertTrue(
            waitForDisappearance(app.buttons[A11yID.shortcutRow("cr-1")], timeout: 6),
            "searching did not narrow the list"
        )
        XCTAssertTrue(app.buttons[A11yID.shortcutRow("cr-3")].exists)
    }

    // MARK: - Helpers

    private func openChat() {
        app.launchArguments += ["-WebyarScreen", "chat"]
        app.launch()
        XCTAssertTrue(composerField().waitForExistence(timeout: 25), "the chat never opened")
    }

    // `composerField()` is `UITestCase`'s now: it started here, and every
    // screen in this suite wants the same answer to the same question.
}
