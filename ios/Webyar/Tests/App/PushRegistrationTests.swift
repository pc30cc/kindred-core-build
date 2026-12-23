import Foundation
import XCTest
@testable import Webyar

/// The push registration as the server would see it, able to be unreachable.
private actor RegistrationAPI: TestAPIBase {
    private(set) var landed: [(token: String?, voipToken: String?, workspaceID: String?)] = []
    private(set) var attempts = 0
    private var failure: APIError?

    func fail(with error: APIError?) { failure = error }

    func registerPushDevice(
        token: String?, voipToken: String?, deviceID: String, deviceName: String,
        appVersion: String, permission: String, workspaceID: String?
    ) async throws -> PushRegistration {
        attempts += 1
        if let failure { throw failure }
        landed.append((token, voipToken, workspaceID))
        return PushRegistration(pushEnabled: true, voipEnabled: true)
    }
}

/// A phone the server does not know gets no banner and no ring, so a
/// registration that failed is sent until it lands: on the next return to the
/// app, and on its own while the operator stays in it. One that landed is not
/// repeated.
@MainActor
final class PushRegistrationTests: XCTestCase {
    private var api: RegistrationAPI!

    override func setUp() async throws { api = RegistrationAPI() }

    override func tearDown() async throws { VoIPPushes.shared.listen(false) }

    func testAFailedRegistrationIsSentAgainOnTheNextReturnToTheApp() async {
        let push = PushController(api: api)
        await api.fail(with: .transport)
        await push.sessionChanged(signedIn: true, workspaceID: "w1")
        await push.adopt(deviceToken: Data([0xab, 0xcd]))
        XCTAssertFalse(push.isRegistered)

        await api.fail(with: nil)
        await push.refreshAuthorization()
        let landed = await api.landed
        XCTAssertEqual(landed.last?.token, "abcd")
        XCTAssertEqual(landed.last?.workspaceID, "w1")
        XCTAssertTrue(push.isRegistered)

        let attempts = await api.attempts
        await push.refreshAuthorization()
        let after = await api.attempts
        XCTAssertEqual(after, attempts, "one that landed is not repeated")
    }

    func testAnAlertAddressThatFailedAfterTheCallAddressLandedIsSentAgain() async {
        let push = PushController(api: api)
        await push.sessionChanged(signedIn: true, workspaceID: "w1")
        await push.adopt(voipToken: "f00d")
        await api.fail(with: .server(status: 503, message: nil))
        await push.adopt(deviceToken: Data([0xab, 0xcd]))
        XCTAssertFalse(push.isRegistered)

        await api.fail(with: nil)
        await push.refreshAuthorization()
        let landed = await api.landed
        XCTAssertEqual(landed.last?.token, "abcd")
        XCTAssertEqual(landed.last?.voipToken, "f00d")
        XCTAssertTrue(push.isRegistered)
    }

    func testAFailedRegistrationIsRetriedWhileTheAppStaysOpen() async throws {
        let push = PushController(api: api, retryDelay: 0.05)
        await push.sessionChanged(signedIn: true, workspaceID: "w1")
        await api.fail(with: .transport)
        await push.adopt(deviceToken: Data([0xab, 0xcd]))
        await api.fail(with: nil)
        for _ in 0..<100 where !push.isRegistered { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertTrue(push.isRegistered)
    }

    func testNobodySignedInIsRegisteredForNothing() async throws {
        let push = PushController(api: api, retryDelay: 0.01)
        await push.sessionChanged(signedIn: true, workspaceID: "w1")
        await api.fail(with: .transport)
        await push.adopt(voipToken: "f00d")
        await push.signOut()
        let attempts = await api.attempts
        await api.fail(with: nil)
        try await Task.sleep(for: .milliseconds(100))
        await push.refreshAuthorization()
        let after = await api.attempts
        XCTAssertEqual(after, attempts)
    }
}
