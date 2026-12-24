import Foundation
import XCTest
@testable import Webyar

/// A returning operator is let into the app from this phone's saved copy at
/// once, and the server is asked afterwards whether the session still stands.
/// Only a first launch — nothing saved — waits on the launch screen.
@MainActor
final class LaunchResumeTests: XCTestCase {
    private actor LaunchAPI: TestAPIBase {
        enum Answer { case user(User), unauthorized, offline }
        var answer: Answer = .offline
        var token = true
        private(set) var currentUserCalls = 0

        func set(_ answer: Answer) { self.answer = answer }
        func setToken(_ value: Bool) { token = value }
        private var list: [Workspace]?
        func setWorkspaces(_ list: [Workspace]) { self.list = list }

        func workspaces() async throws -> [Workspace] {
            guard let list else { throw APIError.transport }
            return list
        }

        var hasToken: Bool { get async { token } }

        func currentUser() async throws -> User {
            currentUserCalls += 1
            switch answer {
            case .user(let user): return user
            case .unauthorized: throw APIError.unauthorized
            case .offline: throw APIError.transport
            }
        }

        private var profile: AccountProfile?
        func setProfile(_ value: AccountProfile?) { profile = value }

        func account() async throws -> Account {
            guard let profile else { throw APIError.transport }
            return Account(
                id: "u1", email: nil, phone: nil, emailConfirmedAt: nil, createdAt: nil, profile: profile
            )
        }

        /// The next read of the list fails, as offline.
        func loseWorkspaces() { list = nil }
    }

    private let saved = User(id: "u1", email: "sara@example.com", fullName: "Sara", emailVerified: true)

    /// The account on screen, as far as the saved copy keeps it.
    private func shown(_ appState: AppState) -> String? {
        appState.session.user.map { "\($0.id) \($0.fullName ?? "")" }
    }

    override func setUp() async throws {
        SessionCache.clear()
    }

    override func tearDown() async throws {
        SessionCache.clear()
    }

    func testTheSavedAccountIsOnScreenBeforeAnyRequest() async {
        SessionCache.save(saved)
        let api = LaunchAPI()
        let appState = AppState(api: api)
        await appState.resumeSavedSession()
        XCTAssertEqual(shown(appState), "u1 Sara")
        let calls = await api.currentUserCalls
        XCTAssertEqual(calls, 0, "nothing waited on the server")
    }

    func testTheServerThenConfirmsTheSession() async {
        SessionCache.save(saved)
        let fresh = User(id: "u1", email: "sara@example.com", fullName: "Sara Ahmadi", emailVerified: true)
        let api = LaunchAPI()
        await api.set(.user(fresh))
        let appState = AppState(api: api)
        await appState.resumeSavedSession()
        await appState.restore()
        XCTAssertEqual(appState.session, .signedIn(fresh))
        XCTAssertEqual(SessionCache.read()?.fullName, "Sara Ahmadi")
        // Asked once: the language rebuild runs `restore()` again.
        await appState.restore()
        let calls = await api.currentUserCalls
        XCTAssertEqual(calls, 1)
    }

    func testARevokedSessionSignsOutWithAReason() async {
        SessionCache.save(saved)
        let api = LaunchAPI()
        await api.set(.unauthorized)
        let appState = AppState(api: api)
        await appState.resumeSavedSession()
        await appState.restore()
        XCTAssertEqual(appState.session, .signedOut)
        XCTAssertNotNil(appState.sessionEndedMessage)
        XCTAssertNil(SessionCache.read())
    }

    func testOfflineTheSavedSessionStays() async {
        SessionCache.save(saved)
        let api = LaunchAPI()
        let appState = AppState(api: api)
        await appState.resumeSavedSession()
        await appState.restore()
        XCTAssertEqual(shown(appState), "u1 Sara")
    }

    /// A notification may be for a workspace joined since the copy was saved,
    /// so what is missing from the copy is not missing until the server says.
    func testTheSavedWorkspacesAreNotTheServersWord() async {
        // An account of its own: its saved copy is on this phone.
        let member = User(id: "u-joined", email: "sara@example.com", fullName: "Sara", emailVerified: true)
        let joined = ["w1", "w2"].map { Workspace(id: $0, name: $0, slug: $0, logoURL: nil) }
        AccountSnapshot.write(AccountSnapshot(workspaces: [joined[0]], selectedWorkspaceID: "w1"), userID: member.id)
        SessionCache.save(member)
        let api = LaunchAPI()
        await api.set(.user(member))
        let appState = AppState(api: api)
        await appState.resumeSavedSession()
        XCTAssertEqual(appState.workspaces.map(\.id), ["w1"])
        XCTAssertFalse(appState.workspacesConfirmed)

        // Offline the copy stays, and stays only a copy.
        await appState.loadWorkspaces()
        XCTAssertFalse(appState.workspacesConfirmed)

        await api.setWorkspaces(joined)
        await appState.restore()
        XCTAssertEqual(appState.workspaces.map(\.id), ["w1", "w2"])
        XCTAssertTrue(appState.workspacesConfirmed)
        try? FileManager.default.removeItem(at: LocalStore.folder(forUser: member.id, root: nil))
    }

    func testATokenOfAnotherAccountReplacesTheSavedOne() async {
        SessionCache.save(saved)
        let other = User(id: "u2", email: "reza@example.com", fullName: "Reza", emailVerified: true)
        let api = LaunchAPI()
        await api.set(.user(other))
        let appState = AppState(api: api)
        await appState.resumeSavedSession()
        await appState.restore()
        XCTAssertEqual(appState.session, .signedIn(other))
        XCTAssertEqual(SessionCache.read()?.id, "u2")
    }

    func testWithNothingSavedTheLaunchStillWaits() async {
        let api = LaunchAPI()
        let appState = AppState(api: api)
        await appState.resumeSavedSession()
        XCTAssertEqual(appState.session, .restoring)
    }

    func testWithoutATokenTheSavedAccountIsNotShown() async {
        SessionCache.save(saved)
        let api = LaunchAPI()
        await api.setToken(false)
        let appState = AppState(api: api)
        await appState.resumeSavedSession()
        XCTAssertEqual(appState.session, .restoring)
        await appState.restore()
        XCTAssertEqual(appState.session, .signedOut)
    }

    // MARK: - What a later read may take away

    /// Removed from their only workspace: the next launch, connected or not,
    /// must not open on it.
    func testAWorkspaceTheOperatorLeftIsNotOfferedAtTheNextLaunch() async throws {
        let member = User(id: "u-left-\(UUID().uuidString)", email: "sara@example.com", fullName: "Sara", emailVerified: true)
        defer { LocalStore.removeUser(member.id) }
        let api = LaunchAPI()
        let appState = AppState(api: api)
        await api.setWorkspaces([Workspace(id: "w-left", name: "Acme", slug: "acme", logoURL: nil)])
        await appState.signedIn(member)
        XCTAssertEqual(appState.selectedWorkspace?.id, "w-left")
        try await waitForSnapshot(of: member.id) { $0 == ["w-left"] }

        // A read that fails takes nothing away.
        await api.loseWorkspaces()
        await appState.loadWorkspaces()
        XCTAssertEqual(appState.workspaces.map(\.id), ["w-left"])

        await api.setWorkspaces([])
        await appState.loadWorkspaces()
        XCTAssertNil(appState.selectedWorkspace)
        try await waitForSnapshot(of: member.id) { $0.isEmpty }

        let next = AppState(api: api)
        await api.loseWorkspaces()
        await next.resumeSavedSession()
        XCTAssertTrue(next.workspaces.isEmpty)
        XCTAssertNil(next.selectedWorkspace)
    }

    /// The snapshot is written off the main actor.
    private func waitForSnapshot(of userID: String, _ matches: ([String]) -> Bool) async throws {
        for _ in 0..<100 {
            if let saved = AccountSnapshot.read(userID: userID), matches(saved.workspaces.map(\.id)) { return }
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTFail("the snapshot was not written")
    }

    func testAProfileReadThatFailsKeepsTheOneOnScreen() async {
        let api = LaunchAPI()
        let appState = AppState(api: api)
        await api.setProfile(AccountProfile(id: "u1", fullName: "Sara", avatarURL: "https://example.com/a.jpg", preferredLocale: nil))
        await appState.signedIn(saved)
        XCTAssertEqual(appState.myAvatarURL, "https://example.com/a.jpg")
        await api.setProfile(nil)
        await appState.loadProfile()
        XCTAssertEqual(appState.myAvatarURL, "https://example.com/a.jpg")
    }

    /// Signing out happens on Settings, so the tab it leaves behind is
    /// Settings. The next sign-in must open on the Inbox, not there.
    func testASignInOpensOnTheInbox() async {
        SessionCache.save(saved)
        let api = LaunchAPI()
        await api.set(.unauthorized)
        let appState = AppState(api: api)
        await appState.resumeSavedSession()
        appState.selectedTab = .settings
        await appState.restore()
        XCTAssertEqual(appState.session, .signedOut)
        XCTAssertEqual(appState.selectedTab, .inbox, "a session that ends leaves the Inbox for the next one")

        appState.selectedTab = .settings
        await appState.signedIn(saved)
        XCTAssertEqual(appState.selectedTab, .inbox)
    }
}
