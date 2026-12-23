import XCTest
@testable import Webyar

/// How a call stands in a contact's Calls tab.
@MainActor
final class ContactCallTests: XCTestCase {
    func testACallThatIsStillOnIsNotShownAsOver() {
        for language in Language.allCases {
            let s = Strings(language)
            XCTAssertEqual(ContactCallRow.stateText("pending", s), s["ccStatePending"])
            XCTAssertEqual(ContactCallRow.stateText("ringing", s), s["ccStateRinging"])
            XCTAssertEqual(ContactCallRow.stateText("connecting", s), s["ccStateConnecting"])
            XCTAssertEqual(ContactCallRow.stateText("active", s), s["ccStateActive"])
        }
    }

    func testACallThatIsOverSaysHowItEnded() {
        let s = Strings(.en)
        XCTAssertEqual(ContactCallRow.stateText("ended", s), s["callStateEnded"])
        for state in ["missed", "failed", "cancelled"] {
            XCTAssertEqual(ContactCallRow.stateText(state, s), s["ccStateMissed"])
        }
    }
}
