import SwiftUI

// WebYar's loader: the brand's own speech bubble, with its three dots
// breathing one after another, as somebody answering does. On the launch
// screen, in a button that is busy, and wherever the app waits. RESPOK keeps
// the system's spinner and its own launch loader.

#if !BRAND_RESPOK

/// WebYar's symbol without its dots, from the brand kit's vector (its viewBox
/// is 19.51 9.9 60.99 80.18). The arcs of the original as cubic curves.
struct BrandBubble: Shape {
    static let viewBox = CGRect(x: 19.51, y: 9.9, width: 60.99, height: 80.18)

    /// The bubble's width for a height.
    static func width(for height: CGFloat) -> CGFloat { height * viewBox.width / viewBox.height }

    private static let curves: [(CGPoint, CGPoint, CGPoint)] = [
        (CGPoint(x: 81.46, y: 32.08), CGPoint(x: 75.22, y: 19.83), CGPoint(x: 64.09, y: 13.91)),
        (CGPoint(x: 52.95, y: 7.99), CGPoint(x: 39.30, y: 9.66), CGPoint(x: 29.93, y: 18.10)),
        (CGPoint(x: 20.56, y: 26.54), CGPoint(x: 17.47, y: 39.94), CGPoint(x: 22.20, y: 51.63)),
        (CGPoint(x: 26.92, y: 63.32), CGPoint(x: 38.45, y: 70.81), CGPoint(x: 51.05, y: 70.37)),
        (CGPoint(x: 41.17, y: 70.72), CGPoint(x: 33.25, y: 78.68), CGPoint(x: 32.97, y: 88.57)),
        (CGPoint(x: 32.95, y: 89.10), CGPoint(x: 32.53, y: 89.54), CGPoint(x: 32.00, y: 89.58)),
        (CGPoint(x: 56.47, y: 87.58), CGPoint(x: 76.29, y: 68.88), CGPoint(x: 79.71, y: 44.57)),
    ]

    func path(in rect: CGRect) -> Path {
        let scale = min(rect.width / Self.viewBox.width, rect.height / Self.viewBox.height)
        let place = CGAffineTransform(translationX: rect.midX, y: rect.midY)
            .scaledBy(x: scale, y: scale)
            .translatedBy(x: -Self.viewBox.midX, y: -Self.viewBox.midY)
        var path = Path()
        path.move(to: CGPoint(x: 79.71, y: 44.57))
        for (one, two, end) in Self.curves {
            path.addCurve(to: end, control1: one, control2: two)
        }
        path.closeSubpath()
        return path.applying(place)
    }
}

/// One of the symbol's dots: a square standing on its corner.
private struct BrandDot: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: rect.midX, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.midY))
        path.addLine(to: CGPoint(x: rect.midX, y: rect.maxY))
        path.addLine(to: CGPoint(x: rect.minX, y: rect.midY))
        path.closeSubpath()
        return path
    }
}

/// The bubble with its three dots cut through it, so it reads on any ground.
///
/// At rest it is exactly the brand's symbol, which is also the launch image
/// (`LaunchLoader` in the asset catalog, drawn by
/// `scripts/ios/render-launch-loader.py`), so the system's launch screen
/// becomes this one with nothing but the dots starting to move.
struct BubbleLoader: View {
    var height: CGFloat = 28
    /// Nil is the brand's turquoise.
    var tint: Color?
    /// False draws the symbol, still.
    var isAnimating = true

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var breathing = false

    /// The brand kit's turquoise from light to deep, across the bubble.
    static let turquoise = LinearGradient(
        colors: [
            Color(red: 0.180, green: 0.875, blue: 0.753),
            Color(red: 0.043, green: 0.541, blue: 0.471),
        ],
        startPoint: .topLeading, endPoint: .bottomTrailing
    )

    private var scale: CGFloat { height / BrandBubble.viewBox.height }
    private var moves: Bool { isAnimating && !reduceMotion }

    var body: some View {
        BrandBubble()
            .fill(tint.map(AnyShapeStyle.init) ?? AnyShapeStyle(Self.turquoise))
            .overlay {
                ForEach(0..<3, id: \.self) { index in
                    BrandDot()
                        .frame(width: 10.2 * scale, height: 10.2 * scale)
                        .scaleEffect(breathing ? 0.3 : 1)
                        // Each loop is scoped to the one modifier it drives.
                        .animation(
                            moves
                                ? .easeInOut(duration: 0.48).repeatForever(autoreverses: true).delay(Double(index) * 0.16)
                                : nil,
                            value: breathing
                        )
                        .offset(
                            x: (37.4 + 12.6 * CGFloat(index) - BrandBubble.viewBox.midX) * scale,
                            y: (40.39 - BrandBubble.viewBox.midY) * scale
                        )
                        .blendMode(.destinationOut)
                }
            }
            .compositingGroup()
            .frame(width: BrandBubble.width(for: height), height: height)
            // The mark is the same in every language, and the dots run the
            // way they are drawn.
            .environment(\.layoutDirection, .leftToRight)
            .onAppear {
                guard moves else { return }
                breathing = true
            }
    }
}

/// Every `ProgressView()` in the app as the bubble. A determinate one, which
/// says how much is done, stays a bar.
private struct BubbleProgressStyle: ProgressViewStyle {
    func makeBody(configuration: Configuration) -> some View {
        if configuration.fractionCompleted != nil {
            ProgressView(configuration)
        } else {
            BubbleProgress(label: configuration.label)
        }
    }
}

private struct BubbleProgress<Label: View>: View {
    let label: Label?
    @Environment(\.controlSize) private var controlSize
    @Environment(\.loaderTint) private var tint

    private var height: CGFloat {
        switch controlSize {
        case .mini: 16
        case .small: 20
        case .large, .extraLarge: 44
        default: 28
        }
    }

    var body: some View {
        VStack(spacing: Theme.Space.sm) {
            BubbleLoader(height: height, tint: tint)
            label
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.updatesFrequently)
    }
}

#endif

private struct LoaderTintKey: EnvironmentKey {
    static let defaultValue: Color? = nil
}

extension EnvironmentValues {
    /// The loader's colour where it stands on something coloured.
    var loaderTint: Color? {
        get { self[LoaderTintKey.self] }
        set { self[LoaderTintKey.self] = newValue }
    }
}

extension View {
    /// A loader on a coloured ground: this colour, in both brands' loaders.
    func loaderTint(_ color: Color) -> some View {
        tint(color).environment(\.loaderTint, color)
    }

    /// The brand's loader for every `ProgressView()` under this view, the
    /// sheets it opens included.
    @ViewBuilder
    func brandLoading() -> some View {
        #if BRAND_RESPOK
        self
        #else
        progressViewStyle(BubbleProgressStyle())
        #endif
    }
}
