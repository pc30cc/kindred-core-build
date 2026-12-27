import SwiftUI

// The bar at the top of every page. In WebYar each page is named the same
// way: its icon on a turquoise tile and its name in bold, on the leading
// edge of the app's own pages and in the middle of a page opened from one;
// and every button up there is the same small bubble. In RESPOK these add
// nothing, and the system's bar is as it was.

/// A page's name in the bar.
struct BarTitle: View {
    let title: String
    let icon: String
    /// The page is a list of choices: a chevron after the name.
    var opensMenu = false
    /// One of the app's own pages rather than one opened from it.
    var isRoot = true

    var body: some View {
        HStack(spacing: Theme.Space.sm) {
            Image(systemName: icon)
                .font(.system(size: isRoot ? 15 : 12, weight: .bold))
                .foregroundStyle(Night.onTurquoise)
                .frame(width: isRoot ? 34 : 27, height: isRoot ? 34 : 27)
                .background(
                    RoundedRectangle(cornerRadius: isRoot ? 12 : 9, style: .continuous).fill(Night.chosen)
                )
                .accessibilityHidden(true)
            Text(title)
                .font(.app(isRoot ? .title3 : .headline, .bold))
                .foregroundStyle(Theme.Palette.label)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
            if opensMenu {
                Image(systemName: "chevron.down")
                    .font(.system(size: 11, weight: .bold))
                    .foregroundStyle(Night.accent)
                    .accessibilityHidden(true)
            }
        }
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
        .contentShape(Rectangle())
    }
}

extension View {
    /// The bar of one of the app's own pages. `navigationTitle` stays: it
    /// names the page to VoiceOver and to the way back.
    @ViewBuilder
    func rootBar(_ title: String, icon: String) -> some View {
        #if BRAND_RESPOK
        self
        #else
        toolbar {
            ToolbarItem(placement: .topBarLeading) {
                // At its own width: the bar would leave the icon alone.
                BarTitle(title: title, icon: icon).fixedSize().accessibilityHidden(true)
            }
            .withoutGlass()
            // Takes the middle, where the system would write the name again.
            ToolbarItem(placement: .principal) {
                Color.clear.frame(width: 1, height: 1).accessibilityHidden(true)
            }
        }
        #endif
    }

    /// The bar of a page opened from another.
    @ViewBuilder
    func pageBar(_ title: String, icon: String) -> some View {
        #if BRAND_RESPOK
        self
        #else
        toolbar {
            ToolbarItem(placement: .principal) {
                BarTitle(title: title, icon: icon, isRoot: false)
                    .accessibilityElement(children: .combine)
                    .accessibilityAddTraits(.isHeader)
            }
        }
        #endif
    }

    /// The icon of a button in the bar, on its bubble; `isLit` when what it
    /// opens is in force.
    @ViewBuilder
    func barBubble(isLit: Bool = false) -> some View {
        #if BRAND_RESPOK
        self
        #else
        font(.system(size: 15, weight: .semibold))
            .foregroundStyle(isLit ? Night.onTurquoise : Night.accent)
            .frame(width: 38, height: 38)
            .background {
                if isLit { Circle().fill(Night.chosen) } else { Circle().fill(Theme.Palette.surface) }
            }
            .overlay(Circle().strokeBorder(Night.edge, lineWidth: 1))
            .contentShape(Circle().inset(by: -3))
        #endif
    }
}

/// What a page of Settings is for, at its head: its icon and a line, on the
/// card with the faint mark. Nothing in RESPOK.
struct SettingsPageHead: View {
    let icon: String
    let text: String

    var body: some View {
        #if BRAND_RESPOK
        EmptyView()
        #else
        Section {
            HStack(spacing: Theme.Space.lg) {
                Image(systemName: icon)
                    .font(.app(.title2, .semibold))
                    .foregroundStyle(Night.accent)
                    .frame(width: 58, height: 58)
                    .background(Circle().fill(Night.turquoise.opacity(0.16)))
                    .accessibilityHidden(true)
                Text(text)
                    .font(.app(.headline, .semibold))
                    .foregroundStyle(Theme.Palette.label)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
            }
            .padding(.vertical, Theme.Space.xl)
            .padding(.horizontal, Theme.Space.lg)
            .headCard(radius: 28)
            .listRowInsets(EdgeInsets())
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
        }
        #endif
    }
}

extension ToolbarContent {
    /// Without the system's glass under it (iOS 26): the bar's own bubbles
    /// are what the buttons stand on.
    @ToolbarContentBuilder
    func withoutGlass() -> some ToolbarContent {
        #if BRAND_RESPOK
        self
        #else
        if #available(iOS 26.0, *) {
            sharedBackgroundVisibility(.hidden)
        } else {
            self
        }
        #endif
    }
}

extension View {
    /// What scrolls under the bar is hidden there, not blurred: over a chat's
    /// two-line title the words behind it could still be read.
    @ViewBuilder
    func firmTopEdge() -> some View {
        #if BRAND_RESPOK
        self
        #else
        if #available(iOS 26.0, *) {
            scrollEdgeEffectStyle(.hard, for: .top)
        } else {
            self
        }
        #endif
    }
}
