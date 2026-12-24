import Foundation
import XCTest
@testable import Webyar

/// Security's list of signed-in devices. The server names every iPhone with
/// this app alike (Webyar, iOS, Mobile), so another phone has a row of its
/// own, with its own place and a sign-out, beside "This device".
@MainActor
final class SignedInDevicesTests: XCTestCase {
    private actor SessionsAPI: TestAPIBase {
        private var list: [AccountSession]
        private(set) var revoked: [String] = []

        init(_ list: [AccountSession]) { self.list = list }

        func sessions() async throws -> AccountSessionsResponse {
            let rows = String(decoding: try JSONEncoder().encode(list), as: UTF8.self)
            return try JSONDecoder().decode(AccountSessionsResponse.self, from: Data("{\"sessions\":\(rows)}".utf8))
        }

        func revokeSession(id: String) async throws {
            revoked.append(id)
            list.removeAll { $0.id == id }
        }
    }

    private func phone(_ id: String, city: String?, current: Bool = false, at seconds: TimeInterval) -> AccountSession {
        AccountSession(
            id: id, browser: "Webyar", os: "iOS", device: "Mobile", ip: nil, city: city, country: nil, countryCode: nil,
            isCurrent: current, createdAt: nil, lastActiveAt: Date(timeIntervalSinceReferenceDate: seconds)
        )
    }

    func testAnotherIPhoneIsAnotherRowThatCanBeSignedOut() async throws {
        // Newest sign-in first, as the server sorts them.
        let api = SessionsAPI([
            phone("other", city: "Berlin", at: 900),
            phone("mine", city: "Tehran", current: true, at: 500),
        ])
        let appState = AppState(api: api)
        let model = SecurityViewModel(api: api)
        await model.load(appState: appState)

        let devices = model.devices(language: .en)
        XCTAssertEqual(devices.map(\.id), ["other", "mine"])
        XCTAssertEqual(devices.map(\.isCurrent), [false, true])
        XCTAssertEqual(devices.map(\.location), ["Berlin", "Tehran"])
        XCTAssertEqual(devices.last?.lastActiveAt, Date(timeIntervalSinceReferenceDate: 500))

        await model.signOut(try XCTUnwrap(devices.first), appState: appState)
        let revoked = await api.revoked
        XCTAssertEqual(revoked, ["other"])
        XCTAssertEqual(model.devices(language: .en).map(\.id), ["mine"])
    }

    func testAnotherIPhoneInTheSamePlaceIsStillNotThisOne() async {
        let api = SessionsAPI([phone("other", city: "Tehran", at: 900), phone("mine", city: "Tehran", current: true, at: 500)])
        let model = SecurityViewModel(api: api)
        await model.load(appState: AppState(api: api))
        XCTAssertEqual(model.devices(language: .en).map(\.sessionIDs), [["other"], ["mine"]])
    }

    func testRepeatedSignInsOfOneOtherDeviceStayOneRow() async {
        let api = SessionsAPI([
            phone("mine", city: "Tehran", current: true, at: 900),
            phone("a", city: "Berlin", at: 800), phone("b", city: "Berlin", at: 700),
            phone("c", city: "Izmir", at: 600),
        ])
        let model = SecurityViewModel(api: api)
        await model.load(appState: AppState(api: api))
        XCTAssertEqual(model.devices(language: .en).map(\.sessionIDs), [["mine"], ["a", "b"], ["c"]])
    }
}
