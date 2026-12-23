import XCTest
@testable import Webyar

/// What an operator reads when a request fails: the server's own words only
/// where they are words. Several routes answer with a code instead.
final class APIErrorTextTests: XCTestCase {
    private func english(_ status: Int, _ message: String?) -> String {
        APIError.server(status: status, message: message).text(.en)
    }

    func testACodeReadsAsItsStatusInEnglishToo() {
        for code in ["seat_locked", "membership_suspended", "inbox_not_allowed", "forbidden"] {
            XCTAssertEqual(english(403, code), Str.errorNotAllowed(.en), code)
        }
        XCTAssertEqual(english(400, "email_missing_recipient"), Str.errorInvalidInput(.en))
        XCTAssertEqual(english(404, "email_thread_not_found"), Str.errorNotFound(.en))
        XCTAssertEqual(english(429, "email_rate_limited"), Str.errorTooManyRequests(.en))
        XCTAssertEqual(english(500, "email_provider_error"), Str.errorServerProblem(.en))
    }

    func testASentenceIsShownAsTheServerWroteIt() {
        for sentence in ["Not a workspace member", "workspace_id is required", "Invalid file"] {
            XCTAssertEqual(english(400, sentence), sentence)
        }
    }

    func testTheOtherLanguagesReadTheStatusWhateverTheServerSaid() {
        for language in [Language.fa, .tr, .ar] {
            for message in ["seat_locked", "Not a workspace member", nil] as [String?] {
                XCTAssertEqual(
                    APIError.server(status: 403, message: message).text(language),
                    Str.errorNotAllowed(language)
                )
            }
        }
    }
}
