import Foundation
import XCTest
@testable import Webyar

/// The Super Admin's "at most N full-screen promotions a day": N of the
/// operator's own day, starting from nothing every day.
@MainActor
final class PromotionPacingTests: XCTestCase {
    private actor PromoAPI: TestAPIBase {
        func workspaces() async throws -> [Workspace] {
            [Workspace(id: "w1", name: "Acme", slug: "acme", logoURL: nil)]
        }

        func entitlements(workspaceID: String) async throws -> Entitlements {
            Entitlements(
                workspaceId: "w1",
                features: ["mobile_promo_fullscreen": EffectiveState(value: true, source: "plan", note: nil)],
                modules: [:], channels: [:], limits: [:], plan: nil
            )
        }

        func promotions(workspaceID: String, locale: String) async throws -> Promotions {
            Promotions(
                enabled: true,
                banner: nil,
                fullscreen: PromoCreative(title: "New", body: "", ctaLabel: nil, ctaURL: nil, imageURL: nil),
                minIntervalMinutes: 0, maxPerDay: 3, startAfterLaunches: 0
            )
        }
    }

    private let suite = "promotion-pacing-tests"
    private var defaults: UserDefaults!
    private var appState: AppState!
    private var center: PromotionCenter!

    override func setUp() async throws {
        defaults = UserDefaults(suiteName: suite)
        defaults.removePersistentDomain(forName: suite)
        PromotionCenter.noteLaunch(defaults: defaults)

        let api = PromoAPI()
        appState = AppState(api: api)
        await appState.signedIn(User(id: "u-promo", email: "sara@example.com", fullName: "Sara", emailVerified: true))
        center = PromotionCenter(api: api, defaults: defaults)
        await center.load(workspaceID: "w1", language: .en)
    }

    override func tearDown() async throws {
        defaults.removePersistentDomain(forName: suite)
        SessionCache.clear()
    }

    /// How many of `offers` were shown.
    private func shown(of offers: Int) -> Int {
        (0..<offers).reduce(0) { count, _ in
            center.offerFullScreen(for: appState)
            defer { center.dismissFullScreen() }
            return count + (center.fullscreen == nil ? 0 : 1)
        }
    }

    func testTheDayAllowsItsNumberAndNoMore() {
        XCTAssertEqual(shown(of: 5), 3)
    }

    func testYesterdaysCountIsNotTodays() {
        XCTAssertEqual(shown(of: 5), 3)
        defaults.set("2001-1-1", forKey: "promo.day")
        XCTAssertEqual(shown(of: 5), 3)
    }
}
