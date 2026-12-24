import XCTest
@testable import Webyar

/// Times are read on the clock of the place the operator is in now, also when
/// the phone changed zone while the app stayed in memory.
final class FormattingTests: XCTestCase {
    func testAMessagesTimeFollowsTheZoneThePhoneIsInNow() throws {
        let tehran = try XCTUnwrap(TimeZone(identifier: "Asia/Tehran"))
        let istanbul = try XCTUnwrap(TimeZone(identifier: "Europe/Istanbul"))
        let locale = Locale(identifier: "en_GB")
        // 12:00 UTC.
        let noon = Date(timeIntervalSince1970: 1_790_078_400)

        XCTAssertEqual(Format.bubbleTime(noon, locale: locale, timeZone: tehran), "15:30")
        XCTAssertEqual(Format.bubbleTime(noon, locale: locale, timeZone: istanbul), "15:00")
        // And back again: each zone keeps its own.
        XCTAssertEqual(Format.bubbleTime(noon, locale: locale, timeZone: tehran), "15:30")
    }
}
