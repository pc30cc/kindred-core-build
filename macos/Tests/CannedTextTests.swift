import XCTest
@testable import Webyar

/// A saved reply reads the same wherever it was picked: the cases are the
/// web's own (`src/test/inbox/cannedResponsesFill.test.tsx`), and the Android
/// app's `CannedTextTest` and the iPhone app's `CannedTextTests` have them too.
final class CannedTextTests: XCTestCase {
    private let anonymous = CannedText.Context(
        contactName: nil, contactEmail: nil, workspaceName: "Acme",
        agentName: "Sara Karimi", agentEmail: "sara@acme.test"
    )

    private func known() -> CannedText.Context {
        var context = anonymous
        context.contactName = "Ali"
        context.contactEmail = "ali@x.test"
        return context
    }

    func testAVariableWithoutAValueIsLeftOutWithItsSpace() {
        let cases = [
            ("Hi {{contact.name}}, thanks for writing!", "Hi, thanks for writing!"),
            ("سلام {{contact.name}}، ممنون که پیام دادید!", "سلام، ممنون که پیام دادید!"),
            ("Hello {{contact.name}}!", "Hello!"),
            ("Dear {{ contact.name }} team", "Dear team"),
            ("{{contact.name}} welcome to {{workspace.name}}", "welcome to Acme"),
            ("Thanks,\n{{contact.name}} \nAcme", "Thanks,\n\nAcme"),
            ("Bye {{contact.name}}{{contact.email}}", "Bye"),
            ("Dear “{{contact.name}}”", "Dear “”"),
        ]
        for (body, expected) in cases {
            XCTAssertEqual(CannedText.interpolate(body, anonymous), expected, body)
        }
    }

    func testABlankValueIsNoValue() {
        var blank = anonymous
        blank.contactName = " \n "
        XCTAssertEqual(CannedText.interpolate("Hi {{contact.name}}, thanks", blank), "Hi, thanks")
        XCTAssertEqual(CannedText.interpolate(#"Hi {{contact.name|default:"there"}}"#, blank), "Hi there")
    }

    /// What an older anonymous contact was called is not a name to greet with.
    func testTheWordVisitorIsNoName() {
        var unnamed = anonymous
        unnamed.contactName = "Visitor "
        XCTAssertEqual(CannedText.interpolate("Hi {{contact.name}}, thanks", unnamed), "Hi, thanks")
        XCTAssertEqual(CannedText.interpolate(#"Hi {{contact.name|default:"there"}}"#, unnamed), "Hi there")
    }

    func testItTakesItsDefaultInEitherQuoteStyle() {
        let cases = [
            (#"Hi {{contact.name|default:"there"}}, thanks!"#, "Hi there, thanks!"),
            ("سلام {{ contact.name | default: 'دوست عزیز' }}، خوش آمدید", "سلام دوست عزیز، خوش آمدید"),
            (#"Hi {{contact.name|fallback:"friend"}}"#, "Hi friend"),
            (#"Hi {{contact.name|default:" "}}!"#, "Hi!"),
        ]
        for (body, expected) in cases {
            XCTAssertEqual(CannedText.interpolate(body, anonymous), expected, body)
        }
    }

    func testAValueWinsOverTheDefault() {
        XCTAssertEqual(
            CannedText.interpolate(#"Hi {{contact.name|default:"there"}}, {{contact.email}}"#, known()),
            "Hi Ali, ali@x.test"
        )
        XCTAssertEqual(CannedText.interpolate("— {{agent.first_name}}, {{Agent.Email}}", known()), "— Sara, sara@acme.test")
    }

    func testAnUnknownNameStaysAndIsReportedBeforeSending() {
        let typo = CannedText.interpolate("Hi {{contact.nmae}}, thanks", anonymous)
        XCTAssertEqual(typo, "Hi {{contact.nmae}}, thanks")
        XCTAssertEqual(CannedText.unresolved(in: typo + " {{contact.nmae}} {{ Agent.x }}"), ["{{contact.nmae}}", "{{ Agent.x }}"])
        XCTAssertEqual(CannedText.unresolved(in: "Hi, thanks"), [])
        // Braces of another kind (a template the operator talks about) are not ours.
        XCTAssertEqual(CannedText.interpolate("{{order.id}} {{name}}", anonymous), "{{order.id}} {{name}}")
        XCTAssertEqual(CannedText.unresolved(in: "Use {{order.id}} in your theme"), [])
    }

    func testABodyWithoutPlaceholdersIsUntouched() {
        XCTAssertEqual(CannedText.interpolate("  همین الان بررسی می‌کنم. ", anonymous), "  همین الان بررسی می‌کنم. ")
    }

    func testTheNoticeNamesWhatIsLeft() {
        for language in [Language.en, .fa, .tr] {
            let notice = Strings(language).get("unresolvedPlaceholder", ["placeholders": "{{contact.nmae}}"])
            XCTAssertTrue(notice.contains("{{contact.nmae}}"), notice)
        }
    }
}
