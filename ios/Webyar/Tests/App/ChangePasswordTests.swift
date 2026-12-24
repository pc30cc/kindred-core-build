import Foundation
import XCTest
@testable import Webyar

/// What Security says when the server refuses a new password
/// (`POST /api/account/change-password`, server/routes/account.ts).
@MainActor
final class ChangePasswordTests: XCTestCase {
    private actor PasswordAPI: TestAPIBase {
        let error: APIError
        init(_ error: APIError) { self.error = error }
        func changePassword(current: String, new: String) async throws { throw error }
    }

    private func answer(to error: APIError) async -> (text: String?, language: Language) {
        let api = PasswordAPI(error)
        let appState = AppState(api: api)
        let model = SecurityViewModel(api: api)
        model.currentPassword = "not-the-one"
        model.newPassword = "long enough"
        await model.changePassword(appState: appState)
        XCTAssertEqual(model.currentPassword, "not-the-one", "nothing typed is lost")
        XCTAssertFalse(model.isChangingPassword)
        return (model.banner?.text, appState.language)
    }

    func testAWrongCurrentPasswordIsNamed() async {
        let said = await answer(to: .server(status: 400, message: "Current password is incorrect"))
        XCTAssertEqual(said.text, Str.currentPasswordWrong(said.language))
    }

    /// A 400 about the new password is not blamed on the current one.
    func testAnotherRefusalIsNotCalledAWrongPassword() async {
        let refusal = APIError.server(status: 400, message: "New password must be at least 8 characters")
        let said = await answer(to: refusal)
        XCTAssertEqual(said.text, refusal.text(said.language))
        XCTAssertNotEqual(said.text, Str.currentPasswordWrong(said.language))
    }

    func testAFailureIsStillAFailureToSave() async {
        for error in [APIError.transport, .server(status: 500, message: "boom")] {
            let said = await answer(to: error)
            XCTAssertEqual(said.text, Str.saveFailed(said.language))
        }
    }
}
