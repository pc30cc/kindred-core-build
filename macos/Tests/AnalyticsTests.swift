import XCTest
@testable import Webyar

/// The visits chart draws and names the server's days, wherever the Mac is: a day is a date's name,
/// read and written in UTC, whatever zone the server counted it in.
@MainActor
final class AnalyticsTests: XCTestCase {
    private func days(_ count: Int, from first: String = "2026-10-01") throws -> [Date] {
        let start = try XCTUnwrap(AnalyticsFormat.day(first))
        return (0..<count).map { start.addingTimeInterval(Double($0) * 86_400) }
    }

    func testEveryNameUnderTheChartIsThatOfTheMarkAboveIt() throws {
        for count in [7, 28, 90] {
            let all = try days(count)
            let marks = Set(all.map(AnalyticsFormat.middle(of:)))
            let named = AnalyticsFormat.axisDays(all)
            XCTAssertTrue(named.allSatisfy(marks.contains), "\(count) days")
            XCTAssertEqual(named.first, marks.min())
            XCTAssertTrue((5...8).contains(named.count), "\(count) days: \(named.count) names")
        }
        XCTAssertTrue(AnalyticsFormat.axisDays([]).isEmpty)
    }

    func testANameIsTheServersDay() throws {
        let en = Strings(.en)
        let first = try XCTUnwrap(AnalyticsFormat.axisDays(try days(7)).first)
        let label = AnalyticsFormat.dayLabel(first, en)
        XCTAssertEqual(label, AnalyticsFormat.dayLabel(try XCTUnwrap(AnalyticsFormat.day("2026-10-01")), en))
        XCTAssertTrue(label.contains("1") && !label.contains("30"), label)
    }

    func testAMarkStandsInTheMiddleOfItsDay() throws {
        let day = try XCTUnwrap(AnalyticsFormat.day("2026-10-01"))
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = try XCTUnwrap(TimeZone(identifier: "UTC"))
        XCTAssertEqual(utc.component(.hour, from: AnalyticsFormat.middle(of: day)), 12)
        XCTAssertTrue(utc.isDate(AnalyticsFormat.middle(of: day), inSameDayAs: day))
    }
}
