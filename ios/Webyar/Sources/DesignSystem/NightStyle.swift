import SwiftUI

/// WebYar's own colours. Every screen is day or night as the phone is, never
/// a piece of one inside the other: every colour used on a page below has a
/// step for each. Only a call is always night.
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

    /// Something lit on a page: turquoise by day, brighter by night.
    static let lit = Color(uiColor: UIColor { traits in
        UIColor(traits.userInterfaceStyle == .dark ? light : turquoise)
    })
    /// What a control on a head card rests on.
    static let fill = Color(uiColor: UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(white: 1, alpha: 0.10)
            : UIColor(red: 0.05, green: 0.10, blue: 0.14, alpha: 0.055)
    })
    /// Quieter words on a head card, over the mark in its corner, where the
    /// system's own secondary label is too faint.
    static let quiet = Theme.Palette.label.opacity(0.72)
    /// The edge of a card or a bar.
    static let edge = Color(uiColor: UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(white: 1, alpha: 0.12)
            : UIColor(red: 0.043, green: 0.490, blue: 0.424, alpha: 0.14)
    })
    /// What is chosen: turquoise in both, with `onTurquoise` on it.
    static let chosen = LinearGradient(
        colors: [Color(red: 0.290, green: 0.890, blue: 0.773), turquoise],
        startPoint: .topLeading, endPoint: .bottomTrailing
    )
}

extension View {
    /// The card at the head of a page: the page's own card, with the brand's
    /// mark large and faint, coming out of its far corner.
    func headCard(radius: CGFloat = 32, showsMark: Bool = true) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        return background {
            shape.fill(Theme.Palette.surface)
            if showsMark { HeadMark().clipShape(shape) }
        }
        .overlay(shape.strokeBorder(Night.edge, lineWidth: 1))
    }

    /// A plain card of the ordinary page, in the same rounder shape.
    func pageCard(padding: CGFloat = Theme.Space.lg) -> some View {
        self.padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 26, style: .continuous).fill(Theme.Palette.surface))
    }
}

/// The brand's symbol as a watermark: a little taller than a low card and
/// never larger than a hand on a tall one, cut by the card's far corner.
private struct HeadMark: View {
    var body: some View {
        #if BRAND_RESPOK
        EmptyView()
        #else
        GeometryReader { card in
            let height = min(210, card.size.height * 1.12)
            BubbleLoader(height: height, tint: Night.turquoise, isAnimating: false)
                .opacity(0.09)
                .padding(.trailing, -height * 0.16)
                .padding(.top, -height * 0.10)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        #endif
    }
}

/// The brand's symbol, still, for the head of sign in.
struct NightSymbol: View {
    var height: CGFloat = 54

    var body: some View {
        #if BRAND_RESPOK
        EmptyView()
        #else
        BubbleLoader(height: height, tint: Night.turquoise, isAnimating: false)
            .accessibilityHidden(true)
        #endif
    }
}
