import SwiftUI

/// Which of the contacts the book is open at.
enum ContactsShelf: String, CaseIterable, Hashable, Sendable {
    case all
    /// Those who left a name, an address or a number.
    case known
    /// Visitors who never said who they are.
    case anonymous

    /// A locked contact says nothing of itself, so it is only under "all".
    func holds(_ contact: Contact) -> Bool {
        switch self {
        case .all: true
        case .known: !contact.isLocked && Self.isKnown(contact)
        case .anonymous: !contact.isLocked && !Self.isKnown(contact)
        }
    }

    private static func isKnown(_ contact: Contact) -> Bool {
        [contact.name, contact.email, contact.phone].contains {
            !($0 ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
    }
}

extension ContactsCounts {
    /// From the whole book, when the server sent it.
    init(of contacts: [Contact]) {
        let known = contacts.filter(ContactsShelf.known.holds).count
        let anonymous = contacts.filter(ContactsShelf.anonymous.holds).count
        self.init(all: contacts.count, known: known, anonymous: anonymous)
    }

    subscript(shelf: ContactsShelf) -> Int {
        switch shelf {
        case .all: all
        case .known: known
        case .anonymous: anonymous
        }
    }
}

#if !BRAND_RESPOK
/// The head of WebYar's contacts: how many there are, and the shelves.
struct ContactsHead: View {
    @Binding var shelf: ContactsShelf
    /// Nil until the server has said: the head then names the shelves only.
    let counts: ContactsCounts?
    let language: Language

    @Namespace private var light
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Space.lg) {
            HStack(alignment: .firstTextBaseline, spacing: Theme.Space.sm) {
                Text(counts.map { Format.number($0.all, language: language) } ?? "…")
                    .font(.app(.largeTitle, .bold))
                    .monospacedDigit()
                    .contentTransition(.numericText())
                    .foregroundStyle(Theme.Palette.label)
                Text(StyleStr.peopleInBook(language))
                    .font(.app(.subheadline))
                    .foregroundStyle(Night.quiet)
            }
            .accessibilityElement(children: .combine)

            HStack(spacing: Theme.Space.xs) {
                ForEach(ContactsShelf.allCases, id: \.self) { tab($0) }
            }
            .padding(Theme.Space.xs)
            .background(Capsule().fill(Night.fill))
        }
        .padding(Theme.Space.lg)
        .frame(maxWidth: .infinity, alignment: .leading)
        .headCard(radius: 30)
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    }

    private func tab(_ item: ContactsShelf) -> some View {
        let isSelected = item == shelf
        let count = item == .all ? nil : counts.map { $0[item] }
        let title = StyleStr.contactsShelf(language, item)
        return Button {
            guard !isSelected else { return }
            Haptics.selection()
            withAnimation(reduceMotion ? nil : Theme.Motion.tabBubble) { shelf = item }
        } label: {
            Text(count.map { "\(title) \(Format.number($0, language: language))" } ?? title)
                .font(.app(.footnote, .semibold))
                .lineLimit(1)
                .minimumScaleFactor(0.7)
                .foregroundStyle(isSelected ? Night.onTurquoise : Theme.Palette.label)
                .padding(.horizontal, Theme.Space.xs)
                .frame(maxWidth: .infinity, minHeight: 38)
                .background {
                    if isSelected {
                        Capsule().fill(Night.chosen).matchedGeometryEffect(id: "light", in: light)
                    }
                }
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
    }
}

/// Contacts side by side, as cards in a book: two across, one when the text
/// is large.
struct ContactsShelfRow: View {
    let contacts: [Contact]
    let columns: Int
    let visitors: [String: VisitorProfile]
    let language: Language
    let onOpen: (Contact) -> Void

    var body: some View {
        HStack(spacing: Theme.Space.md) {
            ForEach(contacts) { contact in
                Button { onOpen(contact) } label: {
                    ContactCard(contact: contact, visitor: visitors[contact.id], language: language)
                }
                .buttonStyle(.plain)
            }
            if contacts.count < columns {
                Color.clear.frame(maxWidth: .infinity).accessibilityHidden(true)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}

private struct ContactCard: View {
    let contact: Contact
    let visitor: VisitorProfile?
    let language: Language

    @Environment(\.locale) private var locale

    private var name: String {
        Format.contactName(
            name: contact.name, email: contact.email, visitorCode: contact.visitorCode, language: language
        )
    }

    /// The address or the number, unless it is already the name.
    private var reach: String? {
        [contact.email, contact.phone].compactMap { $0 }.first { !$0.isEmpty && $0 != name }
    }

    private var place: String? {
        [visitor?.geo?.city, visitor?.geo?.country].compactMap { $0 }.first { !$0.isEmpty }
    }

    var body: some View {
        VStack(spacing: Theme.Space.xs) {
            Avatar(
                name: name,
                imageURL: contact.avatarURL,
                size: 62,
                os: visitor?.device?.os,
                device: visitor?.device?.device,
                countryCode: visitor?.geo?.countryCode
            )
            .padding(.bottom, Theme.Space.xs)

            Text(name)
                .font(.app(.subheadline, .bold))
                .foregroundStyle(Theme.Palette.label)

            if let reach {
                Text(verbatim: "\u{2066}\(reach)\u{2069}")
                    .font(Theme.Typo.meta)
                    .foregroundStyle(Theme.Palette.labelSecondary)
                    .truncationMode(.middle)
            } else if let created = contact.createdAt {
                Text(Format.dayHeader(created, locale: locale))
                    .font(Theme.Typo.meta)
                    .foregroundStyle(Theme.Palette.labelSecondary)
            }

            Spacer(minLength: 0)

            if let place {
                // Not a `Label`: in a list its icon takes a column of its own.
                HStack(spacing: Theme.Space.xs) {
                    Image(systemName: "mappin.and.ellipse").accessibilityHidden(true)
                    Text(place)
                }
                    .font(Theme.Typo.metaEmphasis)
                    .foregroundStyle(Night.accent)
                    .padding(.horizontal, Theme.Space.sm)
                    .padding(.vertical, Theme.Space.xs)
                    .background(Capsule().fill(Night.fill))
            }
        }
        .lineLimit(1)
        .padding(.horizontal, Theme.Space.md)
        .padding(.vertical, Theme.Space.lg)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(RoundedRectangle(cornerRadius: 26, style: .continuous).fill(Theme.Palette.surface))
        .contentShape(RoundedRectangle(cornerRadius: 26, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

/// Who they are, at the head of a contact's page, with the ways to reach them.
struct ContactIdentityCard: View {
    let contact: Contact
    let name: String
    let visitor: VisitorProfile?
    let emailTitle: String
    let phoneTitle: String

    private var place: String? {
        let parts = [visitor?.geo?.city, visitor?.geo?.country, visitor?.device?.os]
            .compactMap { $0 }.filter { !$0.isEmpty }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    private var mail: URL? {
        guard let email = contact.email, !email.isEmpty else { return nil }
        var parts = URLComponents()
        parts.scheme = "mailto"
        parts.path = email
        return parts.url
    }

    private var call: URL? {
        // Persian digits are digits too; a dialler wants the Latin ones.
        let digits = (contact.phone ?? "").compactMap { character -> String? in
            character == "+" ? "+" : character.wholeNumberValue.map(String.init)
        }.joined()
        return digits.isEmpty ? nil : URL(string: "tel:\(digits)")
    }

    var body: some View {
        VStack(spacing: Theme.Space.md) {
            Avatar(
                name: name,
                imageURL: contact.avatarURL,
                size: Theme.Size.avatarLarge,
                os: visitor?.device?.os,
                device: visitor?.device?.device,
                countryCode: visitor?.geo?.countryCode
            )
            VStack(spacing: Theme.Space.xs) {
                Text(name)
                    .font(.app(.title2, .bold))
                    .foregroundStyle(Theme.Palette.label)
                    .multilineTextAlignment(.center)
                if let place {
                    Text(place)
                        .font(.app(.subheadline))
                        .foregroundStyle(Night.quiet)
                        .multilineTextAlignment(.center)
                }
            }
            if mail != nil || call != nil {
                HStack(spacing: Theme.Space.sm) {
                    if let mail { way(emailTitle, "envelope.fill", mail) }
                    if let call { way(phoneTitle, "phone.fill", call) }
                }
            }
        }
        .padding(Theme.Space.xl)
        .frame(maxWidth: .infinity)
        .headCard()
    }

    private func way(_ title: String, _ icon: String, _ url: URL) -> some View {
        Link(destination: url) {
            Label(title, systemImage: icon)
                .font(.app(.subheadline, .semibold))
                .foregroundStyle(Night.onTurquoise)
                .frame(maxWidth: .infinity, minHeight: Theme.Size.minTouchTarget)
                .background(Capsule().fill(Night.chosen))
        }
        // In a List row a plain link would take the whole row's taps.
        .buttonStyle(.borderless)
    }
}
#endif
