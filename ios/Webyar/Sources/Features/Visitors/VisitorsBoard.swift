import Foundation
import SwiftUI

/// The visitors sorted by the page they are reading, the way a shopkeeper
/// sees who is standing at which shelf.
struct VisitorPageGroup: Identifiable, Equatable {
    /// The address without its query, so the same page reached through two
    /// campaigns is one page. Empty for those whose page is not known.
    let id: String
    var visitors: [LiveVisitor]
    /// Those who have gone, kept together at the end whatever they last read.
    var isGone = false

    /// The busiest page first; pages with as many people keep the list's
    /// order, which is the most recent activity first.
    static func of(_ visitors: [LiveVisitor]) -> [VisitorPageGroup] {
        var pages: [VisitorPageGroup] = []
        var unknown = VisitorPageGroup(id: "", visitors: [])
        var gone = VisitorPageGroup(id: "gone", visitors: [], isGone: true)
        for visitor in visitors {
            let page = Self.page(visitor.currentPage)
            if visitor.presence == .offline {
                gone.visitors.append(visitor)
            } else if page.isEmpty {
                unknown.visitors.append(visitor)
            } else if let index = pages.firstIndex(where: { $0.id == page }) {
                pages[index].visitors.append(visitor)
            } else {
                pages.append(VisitorPageGroup(id: page, visitors: [visitor]))
            }
        }
        let sorted = pages.enumerated()
            .sorted { ($1.element.visitors.count, $0.offset) < ($0.element.visitors.count, $1.offset) }
            .map(\.element)
        return (sorted + [unknown, gone]).filter { !$0.visitors.isEmpty }
    }

    static func page(_ url: String?) -> String {
        let short = VisitorText.shortURL(url)
        return String(short.prefix { $0 != "?" && $0 != "#" })
    }
}

#if !BRAND_RESPOK
/// One page of the site and everybody on it, on a card. Each visitor opens
/// their own page, and the bubble beside them goes straight to the chat.
struct VisitorPageCard: View {
    let group: VisitorPageGroup
    let now: Date
    let language: Language
    let isBusy: Bool
    let onOpen: (LiveVisitor) -> Void
    let onChat: (LiveVisitor) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: Theme.Space.sm) {
                Image(systemName: group.isGone ? "moon.zzz.fill" : group.id.isEmpty ? "questionmark" : "doc.text.fill")
                    .font(.app(.footnote, .semibold))
                    .foregroundStyle(Night.accent)
                    .frame(width: 30, height: 30)
                    .background(Circle().fill(Night.fill))
                    .accessibilityHidden(true)
                title
                    .font(.app(.subheadline, .bold))
                    .foregroundStyle(Theme.Palette.label)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Text(Format.number(group.visitors.count, language: language))
                    .font(.app(.footnote, .bold))
                    .monospacedDigit()
                    .foregroundStyle(group.isGone ? Theme.Palette.labelSecondary : Night.onTurquoise)
                    .padding(.horizontal, Theme.Space.sm)
                    .frame(minWidth: 28, minHeight: 24)
                    .background(Capsule().fill(group.isGone ? AnyShapeStyle(Night.fill) : AnyShapeStyle(Night.chosen)))
                    .contentTransition(.numericText())
            }
            .padding(.horizontal, Theme.Space.md)
            .padding(.vertical, Theme.Space.md - 2)
            .background(Night.turquoise.opacity(group.isGone ? 0.04 : 0.11))
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)

            ForEach(Array(group.visitors.enumerated()), id: \.element.id) { index, visitor in
                if index > 0 {
                    Divider().padding(.leading, 70)
                }
                row(visitor)
            }
        }
        .background(Theme.Palette.surface)
        .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
    }

    private var title: Text {
        if group.isGone { return Text(StyleStr.visitorsGone(language)) }
        if group.id.isEmpty { return Text(StyleStr.visitorsNoPage(language)) }
        // An address reads left to right in every language.
        return Text(verbatim: "\u{2066}\(group.id)\u{2069}")
    }

    private func row(_ visitor: LiveVisitor) -> some View {
        let name = VisitorFormat.name(visitor, language: language)
        let inChat = visitor.conversation != nil
        return HStack(spacing: Theme.Space.sm) {
            Button { onOpen(visitor) } label: {
                HStack(spacing: Theme.Space.md) {
                    Avatar(
                        name: name,
                        imageURL: visitor.contact?.avatarURL,
                        size: Theme.Size.avatarMedium,
                        os: visitor.os,
                        device: visitor.device,
                        countryCode: visitor.geo?.countryCode
                    )
                    .overlay(alignment: .topTrailing) { PresenceDot(presence: visitor.presence) }

                    VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                        Text(name)
                            .font(Theme.Typo.rowTitle)
                            .foregroundStyle(Theme.Palette.label)
                            .lineLimit(1)
                        Text(VisitorFormat.whereAndWhen(visitor, now: now, language: language))
                            .font(.app(.footnote))
                            .foregroundStyle(Theme.Palette.labelSecondary)
                            .lineLimit(2)
                    }
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isButton)
            .accessibilityValue(VisitorFormat.presence(visitor.presence, language: language))

            Button { onChat(visitor) } label: {
                Image(systemName: inChat ? "bubble.left.and.bubble.right.fill" : "plus.bubble")
                    .font(.app(.subheadline, .semibold))
                    .foregroundStyle(inChat ? Night.onTurquoise : Night.accent)
                    .frame(width: Theme.Size.minTouchTarget, height: Theme.Size.minTouchTarget)
                    .background(Circle().fill(inChat ? AnyShapeStyle(Night.chosen) : AnyShapeStyle(Night.fill)))
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .disabled(isBusy)
            .accessibilityLabel("\(inChat ? Str.visitorOpenChat(language) : Str.visitorStartChat(language)), \(name)")
        }
        .padding(.horizontal, Theme.Space.md)
        .padding(.vertical, Theme.Space.md - 2)
    }
}
#endif
