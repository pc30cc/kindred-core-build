import Foundation
import XCTest
@testable import Webyar

/// A name typed on the profile screen stays in its field until it is saved:
/// changing or removing the photo reads the account again, and that answer
/// fills the field only while nothing has been typed over the stored name.
@MainActor
final class ProfileViewModelTests: XCTestCase {
    /// Answers as the server does: a photo upload carries no profile.
    private actor ProfileAPI: TestAPIBase {
        private var fullName: String? = "Sara"
        private var avatar: String? = "https://example.com/a.jpg"

        func rename(_ name: String) { fullName = name }

        func account() async throws -> Account {
            Account(
                id: "u1", email: "sara@example.com", phone: nil, emailConfirmedAt: nil, createdAt: nil,
                profile: AccountProfile(id: "u1", fullName: fullName, avatarURL: avatar, preferredLocale: nil)
            )
        }

        func uploadAvatar(imageData: Data, contentType: String, fileName: String?) async throws -> AccountProfile? {
            avatar = "https://example.com/b.jpg"
            return nil
        }

        func deleteAvatar() async throws { avatar = nil }
    }

    private var api: ProfileAPI!
    private var appState: AppState!
    private var model: ProfileViewModel!

    override func setUp() async throws {
        api = ProfileAPI()
        appState = AppState(api: api)
        model = ProfileViewModel(api: api)
    }

    func testTheFirstReadFillsTheName() async {
        await model.load(appState: appState)
        XCTAssertEqual(model.name, "Sara")
        XCTAssertFalse(model.hasUnsavedName)
    }

    func testANewPhotoKeepsATypedName() async {
        await model.load(appState: appState)
        model.name = "Sara M"
        await model.upload(imageData: Data([1]), contentType: "image/jpeg", appState: appState)
        XCTAssertEqual(model.account?.profile?.avatarURL, "https://example.com/b.jpg")
        XCTAssertEqual(model.name, "Sara M")
        XCTAssertTrue(model.hasUnsavedName)
    }

    func testRemovingThePhotoKeepsATypedName() async {
        await model.load(appState: appState)
        model.name = "Sara M"
        await model.removePhoto(appState: appState)
        XCTAssertNil(model.account?.profile?.avatarURL)
        XCTAssertEqual(model.name, "Sara M")
    }

    func testAnUntouchedNameFollowsTheServer() async {
        await model.load(appState: appState)
        await api.rename("Sara K")
        await model.removePhoto(appState: appState)
        XCTAssertEqual(model.name, "Sara K")
    }

    func testANameTypedBeforeTheFirstReadIsKept() async {
        model.name = "Sa"
        await model.load(appState: appState)
        XCTAssertEqual(model.name, "Sa")
    }
}
