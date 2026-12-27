import XCTest
@testable import Webyar

#if !BRAND_RESPOK
/// The night map draws visitors who would sit on top of each other as one
/// flag, and takes them apart as the camera comes closer.
final class VisitorClustersTests: XCTestCase {

    private func marker(_ id: String, _ latitude: Double, _ longitude: Double, _ presence: VisitorPresence = .idle) -> VisitorMapMarker {
        VisitorMapMarker(id: id, presence: presence, latitude: latitude, longitude: longitude)
    }

    func testACountryIsOneFlagFromAfarAndApartUpClose() {
        let markers = [marker("tehran", 35.7, 51.4), marker("shiraz", 29.6, 52.5, .online), marker("berlin", 52.5, 13.4)]
        let far = VisitorClusters.group(markers, distance: VisitorClusters.farthest)
        XCTAssertEqual(far.map(\.markers.count), [2, 1])
        XCTAssertEqual(far[0].presence, .online, "one of them is on the page")
        XCTAssertFalse(far[0].isOnePlace)
        XCTAssertEqual(VisitorClusters.group(markers, distance: 1_000_000).count, 3)
    }

    func testTheSameTownStaysOneFlagHoweverClose() {
        let same = [marker("a", 35.7, 51.4), marker("b", 35.7, 51.4)]
        let near = VisitorClusters.group(same, distance: 500)
        XCTAssertEqual(near.count, 1)
        XCTAssertTrue(near[0].isOnePlace)
    }

    func testTheDateLineDoesNotKeepNeighboursApart() {
        XCTAssertEqual(VisitorClusters.group([marker("fiji", -17, 179), marker("samoa", -17, -179)], distance: VisitorClusters.farthest).count, 1)
    }

    func testNobodyIsLost() {
        let many = (0..<200).map { marker("\($0)", Double($0 % 60) - 30, Double($0 * 7 % 360) - 180) }
        let ids = VisitorClusters.group(many, distance: VisitorClusters.farthest).flatMap(\.markers).map(\.id)
        XCTAssertEqual(Set(ids).count, 200)
        XCTAssertEqual(ids.count, 200)
    }
}
#endif
