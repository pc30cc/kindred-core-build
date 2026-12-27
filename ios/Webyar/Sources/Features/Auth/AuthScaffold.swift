import SwiftUI

/// The chrome the signed-out screens share.
///
/// There are two of them now — sign in, and reset your password — and they
/// have to look like one place. Before this, the login screen carried its own
/// backdrop, its own field card and its own row geometry inline, which is
/// fine for one screen and is how the second one ends up subtly different:
/// another corner radius, another icon gutter, another idea of where a field
/// starts.

// MARK: - Backdrop

/// What both auth screens sit on.
///
/// The same colour and the same pool of brand light as `LaunchView`, anchored
/// nearer the top because that is where the form is here — the light falls on
/// what you came to use, not on the mark signed at the foot. The app opens on
/// the launch screen and then becomes this one, so the two sharing a backdrop
/// is the difference between a transition and a cut.
struct AuthBackdrop: View {
    var body: some View {
        if AuthPalette.isNight {
            NightSky()
                .ignoresSafeArea()
        } else {
            day
        }
    }

    private var day: some View {
        ZStack {
            Color("LaunchBackground")

            RadialGradient(
                colors: [AuthPalette.glow.opacity(0.13), .clear],
                center: UnitPoint(x: 0.5, y: 0.16),
                startRadius: 0,
                endRadius: 420
            )
        }
        .ignoresSafeArea()
        .accessibilityHidden(true)
    }
}

// MARK: - Head

/// The head of sign in on the night sky: the brand's symbol in white and what
/// the product does while nobody is watching, set large from the reading edge.
struct AuthNightHead: View {
    let title: String
    let subtitle: String

    @ScaledMetric(relativeTo: .largeTitle) private var symbol: CGFloat = 50

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            NightSymbol(height: min(symbol, 72))
                .padding(.bottom, Theme.Space.xl)

            Text(title)
                .font(.app(.largeTitle, .bold))
                .foregroundStyle(.white)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)

            Text(subtitle)
                .font(.app(.body))
                .foregroundStyle(Night.secondaryText)
                .padding(.top, Theme.Space.sm)
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// What holds the form on the night sky: a pane of glass. Nothing at all
/// where the screens are not a night sky.
struct AuthPanel<Content: View>: View {
    @ViewBuilder var content: Content

    var body: some View {
        let stack = VStack(spacing: 0) { content }
        if AuthPalette.isNight {
            let pane = RoundedRectangle(cornerRadius: 36, style: .continuous)
            stack
                .padding(Theme.Space.lg)
                .background(pane.fill(.ultraThinMaterial))
                .background(pane.fill(.white.opacity(0.06)))
                .overlay(pane.strokeBorder(
                    LinearGradient(colors: [.white.opacity(0.34), .white.opacity(0.10)], startPoint: .top, endPoint: .bottom),
                    lineWidth: 1
                ))
        } else {
            stack
        }
    }
}

// MARK: - Field card

/// One rounded container holding the fields, with a hairline and a soft lift.
///
/// The lift is what separates it from the backdrop. A flat card on a flat
/// background is two rectangles; the shadow is what makes it a card sitting on
/// a screen. Kept shallow — at this radius anything deeper reads as a popup.
///
/// While one of its fields has the caret (`isFocused`), its edge takes the
/// brand's link colour: where you are typing is shown by the card itself, the
/// way a focused field shows it, without a second box inside the first.
struct AuthCard<Content: View>: View {
    var isFocused: Bool = false
    @ViewBuilder var content: Content

    var body: some View {
        if AuthPalette.isNight {
            // Each field is a capsule of its own there (`AuthFieldRow`).
            content
        } else {
            card
        }
    }

    private var card: some View {
        content
            .background(
                RoundedRectangle(cornerRadius: Theme.Radius.lg, style: .continuous)
                    .fill(Theme.Palette.surface)
            )
            .overlay(
                RoundedRectangle(cornerRadius: Theme.Radius.lg, style: .continuous)
                    .strokeBorder(
                        isFocused ? AnyShapeStyle(AuthPalette.link.opacity(0.65)) : AnyShapeStyle(Theme.Palette.separator.opacity(0.55)),
                        lineWidth: isFocused ? 1 : 0.5
                    )
            )
            .shadow(color: .black.opacity(isFocused ? 0.09 : 0.07), radius: 18, x: 0, y: 8)
            .animation(Theme.Motion.standard, value: isFocused)
    }
}

/// The numbers a field row is built from.
///
/// Its own type rather than a static on `AuthFieldRow`, because the divider
/// between two rows needs the gutter too and `AuthFieldRow` is generic —
/// reaching a static through it means naming both placeholders at the call
/// site, which says nothing and breaks the moment a row gains an accessory.
enum AuthField {
    /// The room a row without an accessory leaves at its end.
    static let trailing: CGFloat = AuthPalette.isNight ? 0 : Theme.Space.md

    /// What an empty field says. The system's grey is too faint for the dark
    /// capsules of the night sky; nil leaves it to the system.
    static func prompt(_ text: String) -> Text? {
        AuthPalette.isNight ? Text(text).foregroundStyle(.white.opacity(0.62)) : nil
    }

    /// The icon column. Fixed rather than sized to the glyph, which is the
    /// whole point: it is what keeps every field's text starting on exactly
    /// the same vertical line, on both screens, whichever icon a row carries.
    static let gutter: CGFloat = Theme.Space.huge + Theme.Space.xs
}

/// One field row: a fixed-width icon gutter, the control, and an optional
/// trailing accessory.
///
/// The gutter is fixed rather than sized to the glyph, and that is the whole
/// point of it: it is what keeps every field's text starting on exactly the
/// same vertical line, on both screens, whichever icon a row happens to carry.
///
/// Laid out left to right in every language — the icon on the left, the eye
/// on the right — because what is typed here is an address and a password,
/// which are left-to-right text even in Persian: an icon on the right of a
/// field whose text starts on the left reads as belonging to nothing. The
/// card that holds the rows is turned the same way (`AuthFieldGroup`), so the
/// dividers between them start after the icons too.
///
/// The row whose field has the caret (`isActive`) draws its icon in the
/// brand's link colour, so the eye finds it at once.
struct AuthFieldRow<Content: View, Trailing: View>: View {
    let icon: String
    var isActive: Bool = false
    @ViewBuilder var content: Content
    @ViewBuilder var trailing: Trailing

    var body: some View {
        HStack(spacing: 0) {
            Image(systemName: icon)
                .font(.system(size: 17))
                .foregroundStyle(isActive ? AuthPalette.link : Theme.Palette.labelSecondary)
                .frame(width: AuthField.gutter)
                .animation(Theme.Motion.standard, value: isActive)
                .accessibilityHidden(true)

            content
                .font(.app(.body))
                .frame(maxWidth: .infinity, alignment: .leading)

            trailing
        }
        .frame(minHeight: AuthPalette.isNight ? 58 : Theme.Size.minTouchTarget + 6)
        .padding(.leading, AuthPalette.isNight ? Theme.Space.xs : 0)
        .padding(.trailing, AuthPalette.isNight ? Theme.Space.md : Theme.Space.xs)
        .modifier(AuthNightField(isActive: isActive))
        .environment(\.layoutDirection, .leftToRight)
    }
}

/// A field on the night sky: a dark capsule, whose edge lights up in turquoise
/// while the caret is in it.
private struct AuthNightField: ViewModifier {
    let isActive: Bool

    func body(content: Content) -> some View {
        if AuthPalette.isNight {
            content
                .background(Capsule().fill(Night.ink.opacity(0.55)))
                .overlay(Capsule().strokeBorder(
                    isActive ? AuthPalette.link : .white.opacity(0.18), lineWidth: isActive ? 1.5 : 1
                ))
                .background(Capsule().stroke(AuthPalette.glow.opacity(isActive ? 0.26 : 0), lineWidth: 9))
                .contentShape(Capsule())
                .animation(Theme.Motion.standard, value: isActive)
        } else {
            content
        }
    }
}

/// Between two fields: a hairline inside the card they share; nothing between
/// capsules that stand apart.
struct AuthFieldDivider: View {
    var body: some View {
        if !AuthPalette.isNight {
            Divider()
                .padding(.leading, AuthField.gutter)
        }
    }
}

/// The rows of a sign-in or reset form, left to right in every language with
/// them (see `AuthFieldRow`). The words around the form — the title, the
/// error, the button — keep the interface's direction.
struct AuthFieldGroup<Content: View>: View {
    @ViewBuilder var content: Content

    var body: some View {
        VStack(spacing: AuthPalette.isNight ? Theme.Space.md : 0) {
            content
        }
        .environment(\.layoutDirection, .leftToRight)
    }
}

extension AuthFieldRow where Trailing == EmptyView {
    /// A row with no trailing accessory.
    ///
    /// The filler is `EmptyView` rather than a sized `Color`: a `Color` is
    /// greedy on both axes, and constraining only its width leaves the height
    /// free, which lets it stretch the row to whatever the screen offers.
    init(icon: String, isActive: Bool = false, @ViewBuilder content: () -> Content) {
        self.init(icon: icon, isActive: isActive, content: content, trailing: { EmptyView() })
    }
}

// MARK: - Error banner

/// Where an auth screen says what went wrong.
///
/// Between the fields and the button on both screens: the eye is already
/// there. At the top it is missed, and below the button it moves the button
/// out from under the thumb that was about to press it again.
struct AuthErrorBanner: View {
    let message: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Theme.Space.sm) {
            Image(systemName: "exclamationmark.circle.fill")
                .foregroundStyle(Theme.Palette.danger)

            Text(message)
                .font(.app(.footnote))
                .foregroundStyle(Theme.Palette.label)
                .frame(maxWidth: .infinity, alignment: .leading)
                .multilineTextAlignment(.leading)
        }
        .padding(Theme.Space.md)
        .background(
            RoundedRectangle(cornerRadius: Theme.Radius.sm, style: .continuous)
                .fill(Theme.Palette.danger.opacity(0.10))
        )
        .transition(.opacity.combined(with: .move(edge: .top)))
    }
}

// MARK: - Email field

/// The one field both screens have, written once.
///
/// Pinned left-to-right whatever the interface is doing around it: an address
/// is a left-to-right string even in Persian, and letting it mirror renders it
/// unreadably — `user@host` becomes `host@user`.
struct AuthEmailField: View {
    let placeholder: String
    @Binding var text: String
    var submitLabel: SubmitLabel = .next
    var onSubmit: () -> Void = {}

    var body: some View {
        TextField(placeholder, text: $text, prompt: AuthField.prompt(placeholder))
            .textContentType(.username)
            .keyboardType(.emailAddress)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .submitLabel(submitLabel)
            .onSubmit(onSubmit)
            .environment(\.layoutDirection, .leftToRight)
            .multilineTextAlignment(.leading)
    }
}

/// Where the name is signed at the foot of the screen, what scrolls under it
/// fades away: with large text or on a short phone the form is taller than
/// the screen, and the two would be read on top of each other. Off while
/// typing, when the keyboard covers that place.
struct AuthFootFade: View {
    let isOn: Bool

    var body: some View {
        VStack(spacing: 0) {
            Rectangle()
            if AuthPalette.isNight, isOn {
                LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom)
                    .frame(height: Theme.Space.sm)
                Color.clear.frame(height: BrandFooter.clearance)
            }
        }
    }
}
