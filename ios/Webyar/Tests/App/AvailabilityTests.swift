import Foundation
import XCTest
@testable import Webyar

/// The Availability section of Settings: a first read that fails says so and
/// can be asked for again, instead of loading without an end.
@MainActor
final class AvailabilityTests: XCTestCase {
    private actor AvailabilityAPI: TestAPIBase {
        private var online = false

        func connect() { online = true }

        func availability() async throws -> AvailabilityResponse {
            guard online else { throw APIError.transport }
            return AvailabilityResponse(
                prefs: AvailabilityPrefs(
                    forceOffline: false, availableWhenUsingApp: true, scheduleEnabled: false, timezone: nil
                ),
                status: AvailabilityStatus(state: "online", reason: nil)
            )
        }
    }

    func testAFailedFirstReadIsSaidAndCanBeTriedAgain() async {
        let api = AvailabilityAPI()
        let model = AvailabilityModel(api: api)
        XCTAssertFalse(model.loadFailed)

        await model.load()
        XCTAssertNil(model.prefs)
        XCTAssertTrue(model.loadFailed)

        await api.connect()
        await model.load()
        XCTAssertNotNil(model.prefs)
        XCTAssertTrue(model.isOnline)
        XCTAssertFalse(model.loadFailed)
    }
}
