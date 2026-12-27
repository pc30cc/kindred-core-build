import SwiftUI

/// "Night and light": the ink sky with turquoise, sea-blue and saffron light
/// on it that WebYar wears on sign in, at the head of Analytics and at the
/// head of Settings.
enum Night {
    /// The sky: #0B0E18.
    static let ink = Color(red: 0.043, green: 0.055, blue: 0.094)
    /// Light turquoise, for words and lines on the sky: #5BF0D3.
    static let light = Color(red: 0.357, green: 0.941, blue: 0.827)
    /// The kit's turquoise: #16C7A8.
    static let turquoise = Color(red: 0.086, green: 0.780, blue: 0.659)
    /// Words on turquoise: #062A25 (9:1 on #16C7A8).
    static let onTurquoise = Color(red: 0.024, green: 0.165, blue: 0.145)
    /// Saffron, the one warm note: #FFB423.
    static let saffron = Color(red: 1.000, green: 0.706, blue: 0.137)

    /// Turquoise as an accent on the app's ordinary pages: deep on a light
    /// page (5:1 on white), bright on a dark one.
    static let accent = Color(uiColor: UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 0.180, green: 0.875, blue: 0.753, alpha: 1)
            : UIColor(red: 0.043, green: 0.490, blue: 0.424, alpha: 1)
    })

    static let secondaryText = Color.white.opacity(0.78)
    static let hairline = Color.white.opacity(0.16)
}

/// The sky itself. Drawn once and still: it is a ground, not an animation.
struct NightSky: View {
    enum Scene {
        /// Behind a whole screen.
        case screen
        /// Behind a card at the head of a page.
        case card
    }

    var scene: Scene = .screen

    private struct Glow {
        let color: Color
        /// The centre and the radii, as shares of the width and the height.
        let x, y, width, height: CGFloat
        var opacity: Double = 1
    }

    private var glows: [Glow] {
        let sea = Color(red: 0.043, green: 0.373, blue: 0.490)
        let green = Color(red: 0.059, green: 0.682, blue: 0.584)
        let deep = Color(red: 0.043, green: 0.490, blue: 0.424)
        return switch scene {
        case .screen: [
            Glow(color: green, x: 0.90, y: 0.10, width: 0.86, height: 0.32, opacity: 0.92),
            Glow(color: sea, x: 0.18, y: 0.32, width: 0.74, height: 0.30),
            Glow(color: Night.saffron, x: 0.98, y: 0.40, width: 0.46, height: 0.17, opacity: 0.58),
            Glow(color: deep, x: 0.46, y: 0.78, width: 0.90, height: 0.28, opacity: 0.72),
        ]
        case .card: [
            Glow(color: green, x: 0.96, y: 0.00, width: 0.80, height: 0.85, opacity: 0.80),
            Glow(color: sea, x: 0.08, y: 0.55, width: 0.70, height: 0.80, opacity: 0.90),
            Glow(color: Night.saffron, x: 1.02, y: 0.92, width: 0.36, height: 0.44, opacity: 0.42),
        ]
        }
    }

    var body: some View {
        Canvas { context, size in
            context.fill(Path(CGRect(origin: .zero, size: size)), with: .color(Night.ink))
            let unit = Path(ellipseIn: CGRect(x: -1, y: -1, width: 2, height: 2))
            for glow in glows {
                var light = context
                light.translateBy(x: glow.x * size.width, y: glow.y * size.height)
                light.scaleBy(x: glow.width * size.width, y: glow.height * size.height)
                let fade = Gradient(stops: [
                    .init(color: glow.color.opacity(glow.opacity), location: 0),
                    .init(color: glow.color.opacity(glow.opacity * 0.82), location: 0.30),
                    .init(color: glow.color.opacity(glow.opacity * 0.34), location: 0.64),
                    .init(color: glow.color.opacity(0), location: 1),
                ])
                light.fill(unit, with: .radialGradient(fade, center: .zero, startRadius: 0, endRadius: 1))
            }
            drawWaves(context, size)
        }
        .accessibilityHidden(true)
    }

    /// Fine lines of light across the sky.
    private func drawWaves(_ context: GraphicsContext, _ size: CGSize) {
        let lines = scene == .screen ? 16 : 11
        let top = scene == .screen ? size.height * 0.36 : size.height * 0.30
        let step = scene == .screen ? size.height / 97 : size.height / 34
        for index in 0..<lines {
            let i = CGFloat(index)
            var wave = Path()
            wave.move(to: CGPoint(x: -20, y: top + i * step))
            wave.addCurve(
                to: CGPoint(x: size.width + 24, y: top - step * 9 + i * step * 1.4),
                control1: CGPoint(x: size.width * 0.24, y: top - step * 11 + i * step * 1.7),
                control2: CGPoint(x: size.width * 0.48, y: top + step * 15 - i * step * 0.5)
            )
            context.stroke(wave, with: .color(.white.opacity(0.03 + Double(index) * 0.010)), lineWidth: 1)
        }
    }
}

extension View {
    /// Puts the content on a rounded piece of the night sky. Its words are
    /// read on the dark, whatever the page around it wears.
    func nightCard(radius: CGFloat = 32) -> some View {
        background(NightSky(scene: .card))
            .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: radius, style: .continuous)
                    .strokeBorder(Night.hairline, lineWidth: 1)
            )
            .environment(\.colorScheme, .dark)
    }

    /// A plain card of the ordinary page, in the same rounder shape.
    func pageCard(padding: CGFloat = Theme.Space.lg) -> some View {
        self.padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 26, style: .continuous).fill(Theme.Palette.surface))
    }
}

/// The brand's symbol in white, still, for the head of sign in.
struct NightSymbol: View {
    var height: CGFloat = 54

    var body: some View {
        #if BRAND_RESPOK
        EmptyView()
        #else
        BubbleLoader(height: height, tint: .white, isAnimating: false)
            .accessibilityHidden(true)
        #endif
    }
}
