import XCTest
@testable import Webyar

/// Which calls in the waiting line ring, and what a refusal of the line does.
@MainActor
final class CallLineTests: XCTestCase {
    private let start = Date(timeIntervalSince1970: 1_790_000_000)

    func testTheFirstLookOnlyLearnsWhatWaits() {
        var rules = CallLineRules()
        XCTAssertTrue(rules.isFirstLook)
        XCTAssertEqual(rules.fresh(["a"]), [])
        XCTAssertFalse(rules.isFirstLook)
        XCTAssertEqual(rules.fresh(["a", "b"]), ["b"])
        XCTAssertEqual(rules.fresh(["b"]), [])
    }

    func testARefusedLineIsAskedForAgainAMinuteLater() {
        var rules = CallLineRules()
        XCTAssertTrue(rules.mayAsk(now: start))
        rules.refused(now: start)
        XCTAssertFalse(rules.mayAsk(now: start.addingTimeInterval(4)))
        XCTAssertTrue(rules.mayAsk(now: start.addingTimeInterval(60)))
    }

    func testACallThatCameInWhileTheLineWasRefusedRings() {
        var rules = CallLineRules()
        _ = rules.fresh(["a"])
        rules.refused(now: start)
        // "a" has rung (or was learnt) before; "b" is new to this operator.
        XCTAssertEqual(rules.fresh(["a", "b"]), ["b"])
    }

    func testAfterTheDeskWasOffWhatWaitsIsLearnt() {
        var rules = CallLineRules()
        _ = rules.fresh([])
        rules.reset()
        XCTAssertEqual(rules.fresh(["a"]), [])
        XCTAssertEqual(rules.fresh(["a", "b"]), ["b"])
    }
}
