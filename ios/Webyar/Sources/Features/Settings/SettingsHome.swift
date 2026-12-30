#if !BRAND_RESPOK
import SwiftUI

/// WebYar's Settings: the account on a piece of the night sky, the workspaces
/// as cards to swipe, who can see you, the way to each sub-screen as tiles,
/// and the app's look shown rather than named.
///
/// The state and the actions are `SettingsView`'s; this draws them.
struct SettingsHome: View {
    let profile: AccountProfile?
    let support: SupportStatus?
    let isSigningOut: Bool
    let version: String
    let build: String
    let links: [SettingsFooter.Link]
    let onSignOut: () -> Void

    @Environment(AppState.self) private var appState
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var availability = AvailabilityModel()

    private var language: Language { appState.language }
    private var name: String { profile?.fullName ?? appState.session.user?.displayName ?? "—" }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Space.xl) {
                account
                workspaces
                SettingsAvailabilityCard(model: availability, language: language)
                tiles
                look
                signOut
                SettingsFooter(language: language, version: version, build: build, links: links)
            }
            .padding(.horizontal, Theme.screenInset)
            .padding(.top, Theme.Space.sm)
            .padding(.bottom, Theme.Space.xl)
        }
        .background(Theme.Palette.background)
        .task { await availability.load() }
    }

    private func title(_ text: String) -> some View {
        Text(text)
            .font(.app(.title3, .bold))
            .foregroundStyle(Theme.Palette.label)
            .accessibilityAddTraits(.isHeader)
    }

    // MARK: - The account

    /// Your own face and name are the way into the profile editor.
    private var account: some View {
        NavigationLink(value: SettingsRoute.profile) {
            VStack(alignment: .leading, spacing: Theme.Space.lg) {
                HStack(alignment: .top) {
                    Avatar(name: name, imageURL: profile?.avatarURL, size: 68, subject: .member)
                        .padding(3)
                        .overlay(Circle().strokeBorder(Night.lit, lineWidth: 2))
                    Spacer(minLength: Theme.Space.md)
                    Image(systemName: "pencil")
                        .font(.app(.body, .semibold))
                        .foregroundStyle(Theme.Palette.label)
                        .frame(width: 40, height: 40)
                        .background(Circle().fill(Night.fill))
                        .accessibilityHidden(true)
                }

                VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                    Text(name)
                        .font(.app(.title2, .bold))
                        .foregroundStyle(Theme.Palette.label)
                        .lineLimit(2)
                    if let email = appState.session.user?.email, !email.isEmpty {
                        Text(verbatim: "\u{2066}\(email)\u{2069}")
                            .font(.app(.subheadline))
                            .foregroundStyle(Night.quiet)
                            .lineLimit(1)
                            .truncationMode(.middle)
                            .accessibilityLabel(email)
                    }
                }

                ViewThatFits(in: .horizontal) {
                    HStack(spacing: Theme.Space.sm) { chips }
                    VStack(alignment: .leading, spacing: Theme.Space.sm) { chips }
                }
            }
            .multilineTextAlignment(.leading)
            .padding(Theme.Space.xl)
            .frame(maxWidth: .infinity, alignment: .leading)
            .headCard()
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder
    private var chips: some View {
        if availability.prefs != nil {
            HStack(spacing: Theme.Space.xs) {
                Circle()
                    .fill(availability.isOnline ? Night.lit : Theme.Palette.labelTertiary)
                    .frame(width: 8, height: 8)
                Text(availability.isOnline ? Str.availabilityOnline(language) : Str.availabilityOffline(language))
            }
            .modifier(HeadChip())
        }
        // Only once the plan has resolved: a guessed name is worse than none.
        if let plan = appState.entitlements.value?.plan, let name = plan.name ?? plan.slug {
            HStack(spacing: Theme.Space.xs) {
                Image(systemName: "sparkle")
                    .font(.app(.caption2, .bold))
                    .foregroundStyle(Night.saffron)
                    .accessibilityHidden(true)
                Text(verbatim: "\(Str.plan(language)) \(name)")
            }
            .modifier(HeadChip())
        }
    }

    // MARK: - Workspaces

    private var workspaces: some View {
        let all = appState.workspaces
        return VStack(alignment: .leading, spacing: Theme.Space.md) {
            title(all.count > 1 ? StyleStr.workspaces(language) : Str.workspace(language))
            if all.count == 1, let only = all.first {
                WorkspaceCard(workspace: only, isCurrent: true, isOnly: true, isWide: true) {}
            } else if typeSize.isAccessibilitySize {
                VStack(spacing: Theme.Space.md) { cards(all, wide: true) }
            } else {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(alignment: .top, spacing: Theme.Space.md) { cards(all, wide: false) }
                        // As tall as the tallest of them, side by side.
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.vertical, 2)
                }
                .padding(.horizontal, -Theme.screenInset)
                .contentMargins(.horizontal, Theme.screenInset, for: .scrollContent)
            }
        }
    }

    private func cards(_ all: [Workspace], wide: Bool) -> some View {
        ForEach(all) { workspace in
            WorkspaceCard(
                workspace: workspace,
                isCurrent: workspace.id == appState.selectedWorkspace?.id,
                isOnly: false, isWide: wide
            ) {
                guard workspace.id != appState.selectedWorkspace?.id else { return }
                Haptics.selection()
                appState.select(workspace)
            }
        }
    }

    // MARK: - Tiles

    private var tiles: some View {
        let columns = Array(
            repeating: GridItem(.flexible(), spacing: Theme.Space.md, alignment: .top),
            count: typeSize.isAccessibilitySize ? 1 : 2
        )
        return VStack(alignment: .leading, spacing: Theme.Space.md) {
            title(StyleStr.appAndAccount(language))
            LazyVGrid(columns: columns, spacing: Theme.Space.md) {
                tile(.notifications, icon: "bell.badge.fill", title: Str.notifications(language),
                     hint: StyleStr.notificationsHint(language))
                tile(.security, icon: "lock.shield.fill", title: Str.security(language),
                     hint: StyleStr.securityHint(language))
                tile(.blockedVisitors, icon: "person.crop.circle.badge.xmark", title: Str.blockedVisitors(language),
                     hint: Str.blockedVisitorsHint(language))
                if appState.storageVisible {
                    tile(.storage, icon: "internaldrive.fill", title: Str.storage(language),
                         hint: StyleStr.storageHint(language))
                        .accessibilityIdentifier(A11y.storageRow)
                }
                if appState.supportAllowed, let support, support.shown {
                    tile(.support, icon: "headphones", title: SupportStr.chat(language),
                         hint: SupportStr.presence(language, online: support.online), unread: support.unread)
                        .accessibilityValue(support.unread > 0 ? SupportStr.unread(language, support.unread) : "")
                        .accessibilityIdentifier(A11y.settingsSupportChat)
                }
            }
        }
    }

    private func tile(
        _ route: SettingsRoute, icon: String, title: String, hint: String, unread: Int = 0
    ) -> some View {
        NavigationLink(value: route) {
            VStack(alignment: .leading, spacing: Theme.Space.md) {
                HStack(alignment: .top) {
                    Image(systemName: icon)
                        .font(.app(.title3, .semibold))
                        .foregroundStyle(Night.accent)
                        .frame(width: 44, height: 44)
                        .background(Circle().fill(Night.turquoise.opacity(0.16)))
                        .accessibilityHidden(true)
                    Spacer(minLength: 0)
                    if unread > 0 { UnreadBadge(count: unread) }
                }
                VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                    Text(title)
                        .font(.app(.body, .semibold))
                        .foregroundStyle(Theme.Palette.label)
                    Text(hint)
                        .font(Theme.Typo.meta)
                        .foregroundStyle(Theme.Palette.labelSecondary)
                }
                .fixedSize(horizontal: false, vertical: true)
            }
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, minHeight: 112, alignment: .topLeading)
            .pageCard()
            .contentShape(Rectangle())
            .accessibilityElement(children: .combine)
        }
        .buttonStyle(.plain)
    }

    // MARK: - Look and language

    private var look: some View {
        @Bindable var appState = appState
        return VStack(alignment: .leading, spacing: Theme.Space.md) {
            title(StyleStr.look(language))
            VStack(alignment: .leading, spacing: Theme.Space.lg) {
                HStack(alignment: .top, spacing: Theme.Space.md) {
                    ForEach(AppearancePreference.allCases) { option in
                        AppearanceSwatch(
                            option: option, isSelected: appState.appearance == option, language: language
                        ) {
                            Haptics.selection()
                            appState.appearance = option
                        }
                    }
                }
                Divider()
                HStack {
                    Label {
                        Text(Str.language(language)).font(.app(.body))
                    } icon: {
                        Image(systemName: "globe").foregroundStyle(Night.accent)
                    }
                    .accessibilityHidden(true)
                    Spacer(minLength: Theme.Space.sm)
                    Picker(Str.language(language), selection: $appState.language) {
                        ForEach(Language.allCases) { option in
                            Text(option.endonym).tag(option)
                        }
                    }
                    .pickerStyle(.menu)
                    .tint(Night.accent)
                    .labelsHidden()
                }
                .frame(minHeight: Theme.Size.minTouchTarget)
            }
            .pageCard()
        }
    }

    // MARK: - Sign out

    private var signOut: some View {
        Button(action: onSignOut) {
            ZStack {
                Label(Str.signOut(language), systemImage: "rectangle.portrait.and.arrow.right")
                    .font(Theme.Typo.button)
                    .opacity(isSigningOut ? 0 : 1)
                if isSigningOut {
                    ProgressView().loaderTint(Theme.Palette.danger)
                }
            }
            .foregroundStyle(Theme.Palette.danger)
            .frame(maxWidth: .infinity, minHeight: 54)
            .background(Capsule().fill(Theme.Palette.danger.opacity(0.10)))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .disabled(isSigningOut)
    }
}

/// A small fact on the head card.
private struct HeadChip: ViewModifier {
    func body(content: Content) -> some View {
        content
            .font(.app(.footnote, .semibold))
            .foregroundStyle(Theme.Palette.label)
            .lineLimit(1)
            .padding(.horizontal, Theme.Space.md)
            .frame(minHeight: 32)
            .background(Capsule().fill(Night.fill))
    }
}

/// One workspace: its logo, its name and the site it answers for. The one
/// being worked in has a turquoise edge and a tick.
private struct WorkspaceCard: View {
    let workspace: Workspace
    let isCurrent: Bool
    let isOnly: Bool
    /// As wide as the page, laid along; otherwise a card in a row of them.
    let isWide: Bool
    let onSelect: () -> Void

    var body: some View {
        if isOnly {
            card
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier(A11y.workspaceRow(workspace.id))
        } else {
            Button(action: onSelect) { card }
                .buttonStyle(.plain)
                .accessibilityAddTraits(isCurrent ? [.isButton, .isSelected] : .isButton)
                .accessibilityIdentifier(A11y.workspaceRow(workspace.id))
        }
    }

    private var card: some View {
        let layout = isWide
            ? AnyLayout(HStackLayout(spacing: Theme.Space.md))
            : AnyLayout(VStackLayout(alignment: .leading, spacing: Theme.Space.md))
        return layout {
            HStack(alignment: .top) {
                Avatar(name: workspace.name, imageURL: workspace.logoURL, size: 44, subject: .organisation)
                if !isWide {
                    Spacer(minLength: 0)
                    tick
                }
            }
            VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                Text(workspace.name)
                    .font(.app(.body, .semibold))
                    .foregroundStyle(Theme.Palette.label)
                    .lineLimit(2)
                // Two workspaces with similar names are told apart by the site.
                if let domain = workspace.websiteDomain, !domain.isEmpty {
                    Text(verbatim: "\u{2066}\(domain)\u{2069}")
                        .font(Theme.Typo.meta)
                        .foregroundStyle(Theme.Palette.labelSecondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .accessibilityLabel(domain)
                }
            }
            if isWide {
                Spacer(minLength: 0)
                tick
            }
        }
        .padding(Theme.Space.lg)
        .frame(width: isWide ? nil : 164, alignment: .leading)
        .frame(maxWidth: isWide ? .infinity : nil, maxHeight: isWide ? nil : .infinity, alignment: .topLeading)
        .background(RoundedRectangle(cornerRadius: 26, style: .continuous).fill(Theme.Palette.surface))
        .overlay {
            if isCurrent, !isOnly {
                RoundedRectangle(cornerRadius: 26, style: .continuous).strokeBorder(Night.accent, lineWidth: 2)
            }
        }
        .contentShape(RoundedRectangle(cornerRadius: 26, style: .continuous))
    }

    @ViewBuilder
    private var tick: some View {
        if isCurrent, !isOnly {
            Image(systemName: "checkmark.circle.fill")
                .font(.app(.title3))
                .foregroundStyle(Night.accent)
                .accessibilityHidden(true)
        }
    }
}

/// An appearance, shown: a small page as it would look.
private struct AppearanceSwatch: View {
    let option: AppearancePreference
    let isSelected: Bool
    let language: Language
    let onSelect: () -> Void

    var body: some View {
        Button(action: onSelect) {
            VStack(spacing: Theme.Space.sm) {
                ZStack {
                    switch option {
                    case .light: page(dark: false)
                    case .dark: page(dark: true)
                    case .system:
                        page(dark: false)
                        page(dark: true).mask {
                            GeometryReader { proxy in
                                Path { path in
                                    path.move(to: CGPoint(x: proxy.size.width, y: 0))
                                    path.addLine(to: CGPoint(x: proxy.size.width, y: proxy.size.height))
                                    path.addLine(to: CGPoint(x: 0, y: proxy.size.height))
                                    path.closeSubpath()
                                }
                            }
                        }
                    }
                }
                .frame(height: 72)
                .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 16, style: .continuous)
                        .strokeBorder(
                            isSelected ? Night.accent : Theme.Palette.separator.opacity(0.6),
                            lineWidth: isSelected ? 2.5 : 1
                        )
                )
                .accessibilityHidden(true)

                Text(option.title(language))
                    .font(.app(.footnote, isSelected ? .semibold : .regular))
                    .foregroundStyle(isSelected ? Theme.Palette.label : Theme.Palette.labelSecondary)
                    .multilineTextAlignment(.center)
            }
            .frame(maxWidth: .infinity)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(Str.appearance(language)): \(option.title(language))")
        .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
    }

    private func page(dark: Bool) -> some View {
        let line = dark ? Color.white : Color.black
        return ZStack(alignment: .topLeading) {
            dark ? Night.ink : Color(white: 0.95)
            VStack(alignment: .leading, spacing: 6) {
                Capsule().fill(Night.turquoise).frame(width: 26, height: 7)
                Capsule().fill(line.opacity(0.26)).frame(height: 6)
                Capsule().fill(line.opacity(0.16)).frame(width: 34, height: 6)
            }
            .padding(12)
        }
    }
}

/// Whether visitors see you, and the switches that decide it. The model and
/// the words are `AvailabilitySection`'s.
private struct SettingsAvailabilityCard: View {
    let model: AvailabilityModel
    let language: Language

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Space.md) {
            Text(Str.availability(language))
                .font(.app(.title3, .bold))
                .foregroundStyle(Theme.Palette.label)
                .accessibilityAddTraits(.isHeader)

            VStack(alignment: .leading, spacing: Theme.Space.lg) {
                if let prefs = model.prefs {
                    status
                    row(Str.availabilityForceOffline(language), Str.availabilityForceOfflineHint(language), "moon.fill",
                        isOn: prefs.forceOffline) { AvailabilityUpdate(force_offline: $0) }
                    row(Str.availabilityWhenUsingApp(language), Str.availabilityWhenUsingAppHint(language), "person.wave.2.fill",
                        isOn: prefs.availableWhenUsingApp) { AvailabilityUpdate(available_when_using_app: $0) }
                        .disabled(prefs.forceOffline)
                    row(Str.availabilitySchedule(language), Str.availabilityScheduleHint(language), "calendar",
                        isOn: prefs.scheduleEnabled) { AvailabilityUpdate(schedule_enabled: $0) }
                        .disabled(prefs.forceOffline)
                    if model.failed {
                        Text(Str.availabilitySaveFailed(language))
                            .font(Theme.Typo.meta)
                            .foregroundStyle(Theme.Palette.danger)
                    }
                } else if model.loadFailed {
                    Text(Str.availabilityLoadFailed(language))
                        .font(.app(.footnote))
                        .foregroundStyle(Theme.Palette.warning)
                    Button(Str.retry(language)) { Task { await model.load() } }
                        .font(.app(.subheadline, .semibold))
                        .frame(minHeight: Theme.Size.minTouchTarget)
                } else {
                    ProgressView().frame(maxWidth: .infinity, minHeight: 96)
                }
            }
            .pageCard()
        }
    }

    private var status: some View {
        let online = model.isOnline
        return HStack(spacing: Theme.Space.md) {
            Image(systemName: online ? "eye.fill" : "eye.slash.fill")
                .font(.app(.body, .semibold))
                .foregroundStyle(online ? Night.onTurquoise : Theme.Palette.labelSecondary)
                .frame(width: 44, height: 44)
                .background(Circle().fill(online ? Night.turquoise : Theme.Palette.surfaceElevated))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                Text(online ? Str.availabilityOnline(language) : Str.availabilityOffline(language))
                    .font(.app(.headline))
                    .foregroundStyle(Theme.Palette.label)
                Text(Str.availabilitySeenAs(language))
                    .font(Theme.Typo.meta)
                    .foregroundStyle(Theme.Palette.labelSecondary)
            }
        }
        .accessibilityElement(children: .combine)
    }

    /// Each switch writes its own field and nothing else.
    private func row(
        _ title: String, _ hint: String, _ icon: String, isOn: Bool,
        change: @escaping (Bool) -> AvailabilityUpdate
    ) -> some View {
        Toggle(isOn: Binding(get: { isOn }, set: { value in Task { await model.set(change(value)) } })) {
            HStack(alignment: .firstTextBaseline, spacing: Theme.Space.md) {
                Image(systemName: icon)
                    .font(.app(.subheadline))
                    .foregroundStyle(Night.accent)
                    .frame(width: 24)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                    Text(title)
                        .font(.app(.body))
                        .foregroundStyle(Theme.Palette.label)
                    Text(hint)
                        .font(Theme.Typo.meta)
                        .foregroundStyle(Theme.Palette.labelSecondary)
                }
                .fixedSize(horizontal: false, vertical: true)
            }
        }
        .tint(Night.turquoise)
    }
}
#endif
