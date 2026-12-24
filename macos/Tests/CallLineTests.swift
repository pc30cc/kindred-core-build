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

    // MARK: Whose turn it is to ring

    private func waiting(_ id: String, _ secondsAgo: TimeInterval?) -> QueueEntry {
        QueueEntry(id: "q-" + id, callSessionId: id, createdAt: secondsAgo.map { start.addingTimeInterval(-$0) })
    }

    func testACallSeenToLeavesTheTurnToTheNextCaller() {
        var turns = RingTurns()
        // The line still lists the call just rejected or opened, ahead of the ones who joined while it rang.
        let line = [waiting("a", 20), waiting("b", 10), waiting("c", 5)]
        XCTAssertEqual(turns.next(in: line, now: start)?.callSessionId, "a")
        turns.seen(to: "a")
        XCTAssertEqual(turns.next(in: line, now: start)?.callSessionId, "b")
        turns.seen(to: "b")
        // And never back to the first.
        XCTAssertEqual(turns.next(in: line, now: start)?.callSessionId, "c")
        turns.seen(to: "c")
        XCTAssertNil(turns.next(in: line, now: start))
    }

    func testACallTooOldToRingTakesNoTurn() {
        let turns = RingTurns()
        XCTAssertNil(turns.next(in: [waiting("old", 46), waiting("undated", nil)], now: start))
        XCTAssertEqual(turns.next(in: [waiting("old", 46), waiting("new", 44)], now: start)?.callSessionId, "new")
        XCTAssertNil(turns.next(in: [], now: start))
    }
}
