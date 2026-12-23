import Foundation
import XCTest
@testable import Webyar

/// The device and flag of every contact are asked for, in requests of the size
/// the server takes (500 ids, server/routes/visitors.ts), and in the list's own
/// order: the rows at the top never wait on, or lose out to, the ones below.
final class VisitorIntelBatchTests: XCTestCase {

    func testEveryIDIsAskedForOnceInItsOrder() {
        let ids = (0..<1201).map { "c\($0)" }
        let batches = APIClient.visitorIntelBatches(ids + ["", "c3"])
        XCTAssertEqual(batches.map(\.count), [500, 500, 201])
        XCTAssertEqual(batches.flatMap { $0 }, ids)
    }

    func testNothingToAskIsNoRequest() {
        XCTAssertEqual(APIClient.visitorIntelBatches([""]), [])
    }
}
