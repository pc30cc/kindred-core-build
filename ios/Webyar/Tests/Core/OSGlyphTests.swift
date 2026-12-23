import XCTest
@testable import Webyar

/// The operating-system marks stand on the web's own gradients. SwiftUI takes
/// HSB where CSS writes HSL, so the numbers have to be turned, not copied.
final class OSGlyphTests: XCTestCase {
    /// The usual HSB to RGB, 0…255, to compare with what a browser paints.
    private func rgb(_ color: HSLColor) -> [Int] {
        let (h, s, v) = color.hsb
        let channel = { (n: Double) -> Int in
            let k = (n + h * 6).truncatingRemainder(dividingBy: 6)
            return Int(((v - v * s * max(0, min(k, 4 - k, 1))) * 255).rounded())
        }
        return [channel(5), channel(3), channel(1)]
    }

    func testACssColourKeepsItsColour() {
        // hsl(…) on the left, the browser's rgb(…) on the right.
        XCTAssertEqual(rgb(HSLColor(38, 96, 58)), [251, 175, 45])
        XCTAssertEqual(rgb(HSLColor(22, 90, 48)), [233, 93, 12])
        XCTAssertEqual(rgb(HSLColor(201, 92, 56)), [40, 174, 246])
        XCTAssertEqual(rgb(HSLColor(142, 72, 34)), [24, 149, 70])
        XCTAssertEqual(rgb(HSLColor(220, 8, 42)), [99, 104, 116])
        XCTAssertEqual(rgb(HSLColor(0, 0, 0)), [0, 0, 0])
        XCTAssertEqual(rgb(HSLColor(0, 0, 100)), [255, 255, 255])
    }
}
