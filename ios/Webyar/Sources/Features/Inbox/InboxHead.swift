import SwiftUI

#if !BRAND_RESPOK
/// The head of WebYar's inbox: what is waiting, the queues worked in all day
/// with how much each holds, and the ways to the mailbox and to every inbox.
/// It says to VoiceOver what `FilterPicker` says.
struct InboxHead: View {
    @Binding var selection: InboxStripItem
    let items: [InboxStripItem]
    let counts: InboxCounts?
    let colleaguesUnread: Int
    /// The queues holding something nobody has read, and how many.
    let unread: [InboxStripItem: Int]
    /// Nil until the list is in, so "all read" is never said too early.
    let waiting: Int?
    let workspace: String
    /// Unread email, or nil when the plan has no mailbox.
    let email: Int?
    /// The list on screen is one the head does not name.
    let elsewhere: Bool
    let language: Language
    let onEmail: () -> Void
    let onEveryInbox: () -> Void

    @Namespace private var light
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Space.lg) {
            HStack(spacing: Theme.Space.sm) {
                VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                    Text(workspace)
                        .font(.app(.footnote, .medium))
                        .foregroundStyle(Night.quiet)
                    Text(waiting.map { StyleStr.unreadConversations(language, $0) } ?? " ")
                        .font(.app(.title3, .bold))
                        .foregroundStyle(Theme.Palette.label)
                        .contentTransition(.numericText())
                }
                .lineLimit(1)
                .minimumScaleFactor(0.75)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine)

                if let email {
                    round("envelope.fill", Str.emailInbox(language), unread: email, action: onEmail)
                        .accessibilityIdentifier(A11y.inboxEmail)
                }
                round("square.grid.2x2.fill", EmailStr.everyInbox(language), lit: elsewhere, action: onEveryInbox)
                    .accessibilityIdentifier(A11y.inboxEveryInbox)
            }

            HStack(spacing: Theme.Space.sm) {
                ForEach(items) { queue($0) }
            }
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityElement(children: .contain)
        }
        .padding(Theme.Space.lg)
        .headCard(radius: 30)
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    }

    private func round(
        _ icon: String, _ label: String, lit: Bool = false, unread: Int = 0, action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Image(systemName: icon)
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(lit ? Night.onTurquoise : Theme.Palette.label)
                .frame(width: 44, height: 44)
                .background(Circle().fill(lit ? Night.turquoise : Night.fill))
                .overlay(alignment: .topTrailing) {
                    if unread > 0 {
                        Circle().fill(Night.saffron).frame(width: 11, height: 11)
                            .overlay(Circle().stroke(Theme.Palette.surface, lineWidth: 2))
                    }
                }
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityValue(spoken(unread))
        .accessibilityAddTraits(lit ? [.isButton, .isSelected] : .isButton)
    }

    private func spoken(_ unread: Int) -> String {
        unread > 0
            ? Str.tabUnread(language).filling("count", with: Format.number(unread, language: language))
            : ""
    }

    private func queue(_ item: InboxStripItem) -> some View {
        let isSelected = item == selection && !elsewhere
        let unreadCount = unread[item] ?? 0
        let title: String
        let count: Int?
        switch item {
        case .queue(let filter):
            title = filter.title(language)
            count = counts.map { $0.count(for: filter) ?? 0 }
        case .colleagues:
            title = Str.colleagues(language)
            count = colleaguesUnread
        }

        return Button {
            guard !isSelected else { return }
            Haptics.selection()
            withAnimation(reduceMotion ? nil : Theme.Motion.tabBubble) { selection = item }
        } label: {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: Theme.Space.xs) {
                    Text(count.map { Format.number($0, language: language) } ?? "–")
                        .font(.app(.title2, .bold))
                        .monospacedDigit()
                        .contentTransition(.numericText())
                    Spacer(minLength: 0)
                    if unreadCount > 0 {
                        Circle().fill(isSelected ? Night.onTurquoise : Night.saffron).frame(width: 8, height: 8)
                    }
                }
                Text(title)
                    .font(.app(.footnote, .semibold))
                    .opacity(isSelected ? 1 : 0.82)
            }
            .lineLimit(1)
            .minimumScaleFactor(0.7)
            .foregroundStyle(isSelected ? Night.onTurquoise : Theme.Palette.label)
            .padding(.horizontal, Theme.Space.md)
            .padding(.vertical, Theme.Space.sm)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            .background {
                RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Night.fill)
                if isSelected {
                    RoundedRectangle(cornerRadius: 20, style: .continuous)
                        .fill(Night.chosen)
                        .shadow(color: Night.turquoise.opacity(0.28), radius: 8, y: 3)
                        .matchedGeometryEffect(id: "light", in: light)
                }
            }
            .contentShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityLabel((count ?? 0) > 0 ? "\(title) (\(Format.number(count ?? 0, language: language)))" : title)
        .accessibilityValue(spoken(unreadCount))
        .accessibilityAddTraits(isSelected ? [.isSelected, .isButton] : .isButton)
    }
}
#endif

/// The inbox's rows: lines of a list in RESPOK, cards in WebYar, with a
/// streak of light down the leading edge of one that nobody has read.
enum InboxRowStyle {
    #if BRAND_RESPOK
    static let isCard = false
    static let accent = Theme.Palette.brand
    static let badge = Theme.Palette.brand
    static let badgeText = Color.white
    #else
    static let isCard = true
    static let accent = Night.accent
    static let badge = Night.turquoise
    static let badgeText = Night.onTurquoise
    #endif
}

extension View {
    @ViewBuilder
    func inboxRow(unread: Bool = false) -> some View {
        if InboxRowStyle.isCard {
            padding(Theme.Space.lg - 2)
                .background(RoundedRectangle(cornerRadius: 24, style: .continuous).fill(Theme.Palette.surface))
                .overlay(alignment: .leading) {
                    if unread {
                        Capsule()
                            .fill(Night.lit)
                            .frame(width: 4)
                            .padding(.vertical, Theme.Space.xl)
                    }
                }
                .contentShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
        } else {
            self
        }
    }

    /// The page the cards lie on.
    @ViewBuilder
    func inboxPage() -> some View {
        if InboxRowStyle.isCard {
            scrollContentBackground(.hidden)
                .background(Theme.Palette.background)
                .tint(InboxRowStyle.accent)
        } else {
            self
        }
    }
}
