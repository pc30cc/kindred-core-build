import SwiftUI
import UIKit
import XCTest
@testable import Webyar

/// The operating-system marks stand on the web's own gradients. SwiftUI takes
/// HSB where CSS writes HSL, so the numbers have to be turned, not copied.
final class OSGlyphTests: XCTestCase {
    /// Red, green and blue as a browser counts them, 0…255.
    private func rgb(_ hue: Double, _ saturation: Double, _ lightness: Double) -> [Int] {
        var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0
        UIColor(Color(hsl: hue / 360, saturation: saturation, lightness: lightness))
            .getRed(&red, green: &green, blue: &blue, alpha: nil)
        return [red, green, blue].map { Int(($0 * 255).rounded()) }
    }

    func testACssColourKeepsItsColour() {
        // hsl(…) on the left, the browser's rgb(…) on the right.
        XCTAssertEqual(rgb(38, 0.96, 0.58), [251, 175, 45])
        XCTAssertEqual(rgb(22, 0.90, 0.48), [233, 93, 12])
        XCTAssertEqual(rgb(201, 0.92, 0.56), [40, 174, 246])
        XCTAssertEqual(rgb(142, 0.72, 0.34), [24, 149, 70])
        XCTAssertEqual(rgb(220, 0.08, 0.42), [99, 104, 116])
        XCTAssertEqual(rgb(0, 0, 0), [0, 0, 0])
        XCTAssertEqual(rgb(0, 0, 1), [255, 255, 255])
    }
}
