#if !BRAND_RESPOK
import SwiftUI
import Charts

/// WebYar's Analytics: one page read from the top like a report, rather than
/// a tab per table. How many came and whether that is more than before, on the
/// night sky with a bar for each day; then how they browse, where they came
/// from and what they read. Each report's full list opens on its own page.
///
/// The numbers are `AnalyticsViewModel`'s, the same as RESPOK's dashboard.
struct AnalyticsReport: View {
    let model: AnalyticsViewModel
    let workspaceID: String?
    let language: Language

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Space.xl) {
                AnalyticsNightHead(model: model, language: language)
                if model.failed { AnalyticsFailureBanner(model: model, language: language) }
                if model.isTruncated(.overview) { AnalyticsTruncatedNote(language: language) }
                habits
                channels
                pages
                doors
            }
            .padding(.horizontal, Theme.screenInset)
            .padding(.top, Theme.Space.sm)
            .padding(.bottom, Theme.Space.xl)
        }
        .navigationDestination(for: AnalyticsSection.self) { section in
            AnalyticsDetail(section: section, model: model, workspaceID: workspaceID, language: language)
        }
    }

    // MARK: - How they browse

    private var habits: some View {
        let now = model.overview, before = model.previous
        return VStack(alignment: .leading, spacing: Theme.Space.md) {
            heading(StyleStr.howTheyBrowse(language))
            VStack(spacing: 0) {
                habit(Str.analyticsPagesPerVisit(language),
                      now.map { AnalyticsFormat.decimal($0.avgPagesPerSession ?? 0, language) },
                      AnalyticsViewModel.change(now?.avgPagesPerSession, before?.avgPagesPerSession))
                Divider()
                habit(Str.analyticsAvgDuration(language),
                      now.map { AnalyticsFormat.duration($0.avgVisitDurationSeconds ?? 0, language) },
                      AnalyticsViewModel.change(now?.avgVisitDurationSeconds, before?.avgVisitDurationSeconds))
                Divider()
                habit(Str.analyticsBounceRate(language),
                      now.map { AnalyticsFormat.percent(($0.bounceRate ?? 0) / 100, language) },
                      AnalyticsViewModel.change(now?.bounceRate, before?.bounceRate), higherIsBetter: false)
            }
            .padding(.horizontal, Theme.Space.lg)
            .pageCard(padding: 0)
        }
    }

    private func habit(_ label: String, _ value: String?, _ change: Double?, higherIsBetter: Bool = true) -> some View {
        HStack(spacing: Theme.Space.md) {
            VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                Text(label)
                    .font(.app(.subheadline))
                    .foregroundStyle(Theme.Palette.labelSecondary)
                if let change, value != nil {
                    AnalyticsChange(change: change, higherIsBetter: higherIsBetter, language: language)
                }
            }
            Spacer(minLength: Theme.Space.sm)
            if let value {
                Text(value)
                    .font(.app(.title2, .bold))
                    .monospacedDigit()
                    .foregroundStyle(Theme.Palette.label)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
            } else {
                ProgressView().controlSize(.small)
            }
        }
        .frame(minHeight: 68)
        .accessibilityElement(children: .combine)
    }

    // MARK: - Where they came from

    private var channels: some View {
        let rows = model.overview?.topChannels
        return VStack(alignment: .leading, spacing: Theme.Space.md) {
            heading(AnalyticsFormat.sectionTitle(.sources, language), opens: .sources)
            Group {
                if let rows {
                    AnalyticsShare(
                        parts: rows.map { .init(id: $0.key, label: AnalyticsFormat.channel($0.key, language), value: $0.sessions) },
                        language: language
                    )
                } else {
                    ProgressView().frame(maxWidth: .infinity, minHeight: 120)
                }
            }
            .pageCard()
        }
    }

    // MARK: - What they read

    private var pages: some View {
        VStack(alignment: .leading, spacing: Theme.Space.md) {
            heading(Str.analyticsTopPages(language), opens: .pages)
            Group {
                if let rows = model.overview?.topPages {
                    AnalyticsRanking(
                        items: rows.prefix(5).map { AnalyticsBarItem(id: $0.path, label: $0.path, value: $0.views, latin: true) },
                        total: rows.reduce(0) { $0 + $1.views }, language: language
                    )
                } else {
                    ProgressView().frame(maxWidth: .infinity, minHeight: 120)
                }
            }
            .pageCard(padding: Theme.Space.sm)
        }
    }

    // MARK: - The other reports

    private var doors: some View {
        let sections: [AnalyticsSection] = [.geography, .technology, .events]
        return VStack(alignment: .leading, spacing: Theme.Space.md) {
            heading(StyleStr.goDeeper(language))
            ForEach(sections) { section in
                NavigationLink(value: section) {
                    HStack(spacing: Theme.Space.md) {
                        Image(systemName: section.icon)
                            .font(.app(.title3, .semibold))
                            .foregroundStyle(Night.accent)
                            .frame(width: 48, height: 48)
                            .background(Circle().fill(Night.turquoise.opacity(0.16)))
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                            Text(AnalyticsFormat.sectionTitle(section, language))
                                .font(.app(.body, .semibold))
                                .foregroundStyle(Theme.Palette.label)
                            Text(AnalyticsFormat.sectionHint(section, language))
                                .font(Theme.Typo.meta)
                                .foregroundStyle(Theme.Palette.labelSecondary)
                        }
                        .multilineTextAlignment(.leading)
                        Spacer(minLength: 0)
                        Image(systemName: "chevron.forward")
                            .font(.app(.footnote, .semibold))
                            .foregroundStyle(Theme.Palette.labelTertiary)
                            .accessibilityHidden(true)
                    }
                    .pageCard(padding: Theme.Space.md)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
    }

    private func heading(_ text: String, opens section: AnalyticsSection? = nil) -> some View {
        HStack {
            Text(text)
                .font(.app(.title3, .bold))
                .foregroundStyle(Theme.Palette.label)
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: Theme.Space.sm)
            if let section {
                NavigationLink(value: section) {
                    HStack(spacing: Theme.Space.xs) {
                        Text(StyleStr.seeAll(language))
                        Image(systemName: "chevron.forward").imageScale(.small)
                    }
                    .font(.app(.subheadline, .semibold))
                    .foregroundStyle(Night.accent)
                    .frame(minHeight: Theme.Size.minTouchTarget)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(StyleStr.seeAll(language)), \(text)")
            }
        }
    }
}

// MARK: - The head

/// The answer first: how many people came, against the period before, and a
/// bar for every day. Touch a bar for its day; untouched, it names the
/// busiest one, in saffron.
private struct AnalyticsNightHead: View {
    let model: AnalyticsViewModel
    let language: Language

    @State private var showsViews = false
    @State private var touched: Int?
    @ScaledMetric(relativeTo: .largeTitle) private var numberSize: CGFloat = 58

    private struct Day: Identifiable {
        let id: Int
        let date: Date
        let value: Int
    }

    private var days: [Day] {
        (model.overview?.trend ?? [])
            .compactMap { day in AnalyticsFormat.day(day.date).map { ($0, showsViews ? day.pageviews : day.sessions) } }
            .enumerated()
            .map { Day(id: $0.offset, date: $0.element.0, value: $0.element.1) }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Space.lg) {
            HStack {
                if let live = model.live { liveNow(live) }
                Spacer(minLength: 0)
            }
            .frame(minHeight: 32)

            number
            ranges
            chart
        }
        .padding(Theme.Space.xl)
        .frame(maxWidth: .infinity, alignment: .leading)
        .headCard()
    }

    private func liveNow(_ count: Int) -> some View {
        HStack(spacing: Theme.Space.sm) {
            Circle()
                .fill(count > 0 ? Night.lit : Theme.Palette.labelTertiary)
                .frame(width: 9, height: 9)
                .shadow(color: Night.lit.opacity(count > 0 ? 0.9 : 0), radius: 5)
                .accessibilityHidden(true)
            Text(Str.analyticsLiveNow(language).filling("count", with: AnalyticsFormat.count(count, language)))
                .font(.app(.footnote, .semibold))
                .foregroundStyle(Theme.Palette.label)
                .contentTransition(.numericText())
        }
        .padding(.horizontal, Theme.Space.md)
        .frame(minHeight: 32)
        .background(Capsule().fill(Night.fill))
    }

    @ViewBuilder
    private var number: some View {
        let now = model.overview
        VStack(alignment: .leading, spacing: Theme.Space.xs) {
            Text(now.map { AnalyticsFormat.count($0.uniqueVisitors ?? 0, language) } ?? "—")
                .font(.app(fixed: min(numberSize, 88), .bold))
                .monospacedDigit()
                .foregroundStyle(Theme.Palette.label)
                .lineLimit(1)
                .minimumScaleFactor(0.5)
                .contentTransition(.numericText())
            Text(StyleStr.visitorsInDays(language)
                .filling("count", with: AnalyticsFormat.count(model.range.rawValue, language)))
                .font(.app(.body))
                .foregroundStyle(Night.quiet)
                .fixedSize(horizontal: false, vertical: true)
            if let change = AnalyticsViewModel.change(
                now?.uniqueVisitors.map(Double.init), model.previous?.uniqueVisitors.map(Double.init)
            ) {
                AnalyticsChange(change: change, higherIsBetter: true, language: language)
                    .padding(.top, Theme.Space.xxs)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private var ranges: some View {
        HStack(spacing: Theme.Space.xs) {
            ForEach(AnalyticsRange.allCases) { range in
                let selected = model.range == range
                Button {
                    guard !selected else { return }
                    Haptics.selection()
                    touched = nil
                    model.setRange(range)
                } label: {
                    Text(AnalyticsFormat.rangeTitle(range, language))
                        .font(.app(.footnote, .semibold))
                        .lineLimit(1)
                        .minimumScaleFactor(0.75)
                        .foregroundStyle(selected ? Night.onTurquoise : Theme.Palette.label)
                        .padding(.horizontal, Theme.Space.xs)
                        .frame(maxWidth: .infinity, minHeight: 36)
                        .background(Capsule().fill(selected ? AnyShapeStyle(Night.chosen) : AnyShapeStyle(.clear)))
                        .frame(minHeight: Theme.Size.minTouchTarget)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
            }
        }
        .padding(.horizontal, Theme.Space.xs)
        .background(Capsule().fill(Night.fill))
    }

    @ViewBuilder
    private var chart: some View {
        let days = days
        if model.overview == nil {
            if !model.failed {
                ProgressView()
                    .loaderTint(Night.accent)
                    .controlSize(.large)
                    .frame(maxWidth: .infinity, minHeight: 190)
            }
        } else if days.allSatisfy({ $0.value == 0 }) {
            VStack(alignment: .leading, spacing: Theme.Space.xs) {
                Text(Str.analyticsNoData(language)).font(.app(.headline)).foregroundStyle(Theme.Palette.label)
                Text(Str.analyticsNoDataHint(language)).font(.app(.footnote)).foregroundStyle(Theme.Palette.labelSecondary)
            }
            .padding(.vertical, Theme.Space.lg)
        } else {
            VStack(alignment: .leading, spacing: Theme.Space.md) {
                readout(days)
                bars(days)
                HStack(spacing: Theme.Space.xl) {
                    series(Str.analyticsSessions(language), selected: !showsViews) { showsViews = false }
                    series(Str.analyticsPageviews(language), selected: showsViews) { showsViews = true }
                }
            }
        }
    }

    private func marked(_ days: [Day]) -> Day? {
        if let touched, let day = days.first(where: { $0.id == touched }) { return day }
        return days.max { $0.value < $1.value }
    }

    /// The day under the finger, or the busiest one.
    private func readout(_ days: [Day]) -> some View {
        let day = marked(days)
        let isTouched = day != nil && day?.id == touched
        return HStack(alignment: .firstTextBaseline, spacing: Theme.Space.sm) {
            Circle().fill(isTouched ? Theme.Palette.label : Night.saffron).frame(width: 8, height: 8).accessibilityHidden(true)
            if let day {
                let date = AnalyticsFormat.dayLabel(day.date, language, long: true)
                Text(verbatim: isTouched ? date : "\(StyleStr.busiestDay(language)): \(date)")
                    .font(.app(.footnote))
                    .foregroundStyle(Night.quiet)
                Spacer(minLength: Theme.Space.xs)
                Text(verbatim: "\(AnalyticsFormat.count(day.value, language)) \(showsViews ? Str.analyticsViewsUnit(language) : Str.analyticsVisitsUnit(language))")
                    .font(.app(.footnote, .bold))
                    .monospacedDigit()
                    .foregroundStyle(Theme.Palette.label)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func bars(_ days: [Day]) -> some View {
        let mark = marked(days)?.id
        let step = max(1, Int((Double(days.count) / 4).rounded()))
        return GeometryReader { proxy in
            let width = min(18, max(2, proxy.size.width / CGFloat(max(1, days.count)) * 0.64))
            Chart(days) { day in
                BarMark(
                    x: .value("Day", day.id),
                    y: .value("Count", day.value),
                    width: .fixed(width)
                )
                .cornerRadius(min(4, width / 2))
                .foregroundStyle(
                    day.id == mark
                        ? (touched == nil ? AnyShapeStyle(Night.saffron) : AnyShapeStyle(Theme.Palette.label))
                        : AnyShapeStyle(LinearGradient(
                            colors: [Night.lit, Night.turquoise.opacity(0.55)], startPoint: .top, endPoint: .bottom
                        ))
                )
                .accessibilityLabel(AnalyticsFormat.dayLabel(day.date, language, long: true))
                .accessibilityValue(AnalyticsFormat.count(day.value, language))
            }
            .chartXSelection(value: $touched)
            .chartXScale(domain: -0.6...(Double(days.count) - 0.4))
            .chartYAxis(.hidden)
            .chartXAxis {
                AxisMarks(values: Array(stride(from: step / 2, to: days.count, by: step))) { value in
                    AxisValueLabel {
                        if let index = value.as(Int.self), days.indices.contains(index) {
                            Text(AnalyticsFormat.dayLabel(days[index].date, language))
                                .font(.app(.caption2))
                                .foregroundStyle(Night.quiet)
                                // Side by side in the chart's width, so past
                                // this size they would only be cut.
                                .dynamicTypeSize(...DynamicTypeSize.xxLarge)
                        }
                    }
                }
            }
        }
        .frame(height: 150)
        // Time runs left to right in every language, as it does on the web.
        .environment(\.layoutDirection, .leftToRight)
    }

    /// Which count the bars show: a word with a line under the chosen one.
    private func series(_ title: String, selected: Bool, _ choose: @escaping () -> Void) -> some View {
        Button {
            guard !selected else { return }
            Haptics.selection()
            withAnimation(Theme.Motion.standard) { choose() }
        } label: {
            Text(title)
                .font(.app(.subheadline, selected ? .semibold : .regular))
                .foregroundStyle(selected ? Theme.Palette.label : Night.quiet)
                .padding(.bottom, 6)
                .overlay(alignment: .bottom) {
                    Capsule().fill(selected ? Night.lit : .clear).frame(height: 3)
                }
                .frame(minHeight: Theme.Size.minTouchTarget)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }
}

/// "12% more than before", in words, with an arrow and the good or the bad
/// colour — never the colour alone.
struct AnalyticsChange: View {
    let change: Double
    let higherIsBetter: Bool
    let language: Language

    var body: some View {
        let flat = abs(change) < 0.005
        let good = (change > 0) == higherIsBetter
        let color: Color = flat
            ? Theme.Palette.labelSecondary
            : good ? Night.accent : Theme.Palette.danger
        let words = flat ? StyleStr.sameAsBefore(language)
            : change > 0 ? StyleStr.moreThanBefore(language) : StyleStr.lessThanBefore(language)
        HStack(spacing: Theme.Space.xs) {
            Image(systemName: flat ? "equal" : change > 0 ? "arrow.up" : "arrow.down")
                .font(.app(.caption2, .bold))
                .accessibilityHidden(true)
            Text(words.filling("count", with: AnalyticsFormat.percent(abs(change), language)))
                .font(.app(.footnote, .semibold))
        }
        .foregroundStyle(color)
    }
}

// MARK: - Shares and rankings

/// A whole and its parts: one bar cut into them, and each named under it with
/// its share. Four parts at most have a colour of their own; the rest are
/// "other", in grey.
struct AnalyticsShare: View {
    struct Part: Identifiable {
        let id: String
        let label: String
        let value: Int
        var icon: String?
    }

    let parts: [Part]
    let language: Language

    /// Told apart by colour-blind readers too, on white and on #1C1C1E.
    static let colors: [Color] = [
        pair(0x0E9F88, 0x12A890), pair(0xD98200, 0xC98500), pair(0x3B7AF2, 0x5A94FF), pair(0xB04A9A, 0xC95FA6),
    ]

    private static func pair(_ light: UInt32, _ dark: UInt32) -> Color {
        func color(_ hex: UInt32) -> UIColor {
            UIColor(red: CGFloat(hex >> 16 & 0xFF) / 255, green: CGFloat(hex >> 8 & 0xFF) / 255,
                    blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
        }
        return Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? color(dark) : color(light) })
    }

    private var shown: [(part: Part, color: Color)] {
        let ranked = parts.filter { $0.value > 0 }.sorted { $0.value > $1.value }
        let named = ranked.prefix(ranked.count == 5 ? 4 : Self.colors.count)
        var result = zip(named, Self.colors).map { (part: $0, color: $1) }
        let rest = ranked.dropFirst(named.count).reduce(0) { $0 + $1.value }
        if rest > 0 {
            result.append((Part(id: "…", label: Str.analyticsChannelOther(language), value: rest), Color(uiColor: .systemGray)))
        }
        return result
    }

    var body: some View {
        let shown = shown
        let total = max(1, shown.reduce(0) { $0 + $1.part.value })
        if shown.isEmpty {
            EmptyStateView(systemImage: "tray", title: Str.analyticsNoData(language), message: Str.analyticsNoDataHint(language))
        } else {
            VStack(alignment: .leading, spacing: Theme.Space.lg) {
                GeometryReader { proxy in
                    let room = proxy.size.width - CGFloat(shown.count - 1) * 3
                    HStack(spacing: 3) {
                        ForEach(shown, id: \.part.id) { item in
                            RoundedRectangle(cornerRadius: 4, style: .continuous)
                                .fill(item.color)
                                .frame(width: max(3, room * CGFloat(item.part.value) / CGFloat(total)))
                        }
                    }
                }
                .frame(height: 26)
                .clipShape(Capsule())
                .accessibilityHidden(true)

                VStack(spacing: Theme.Space.md) {
                    ForEach(shown, id: \.part.id) { item in
                        HStack(spacing: Theme.Space.sm) {
                            Circle().fill(item.color).frame(width: 10, height: 10).accessibilityHidden(true)
                            if let icon = item.part.icon {
                                Image(systemName: icon)
                                    .font(.app(.subheadline))
                                    .foregroundStyle(Theme.Palette.labelSecondary)
                                    .frame(width: 22)
                                    .accessibilityHidden(true)
                            }
                            Text(item.part.label)
                                .font(.app(.subheadline))
                                .foregroundStyle(Theme.Palette.label)
                                .lineLimit(1)
                            Spacer(minLength: Theme.Space.sm)
                            Text(AnalyticsFormat.count(item.part.value, language))
                                .font(Theme.Typo.meta)
                                .foregroundStyle(Theme.Palette.labelSecondary)
                            Text(AnalyticsFormat.percent(Double(item.part.value) / Double(total), language))
                                .font(.app(.subheadline, .semibold))
                                .foregroundStyle(Theme.Palette.label)
                                .frame(minWidth: 44, alignment: .trailing)
                        }
                        .monospacedDigit()
                        .accessibilityElement(children: .combine)
                    }
                }
            }
        }
    }
}

/// A ranked list: the place, the name and the count, each row filled from the
/// reading edge as far as its share of the first.
struct AnalyticsRanking: View {
    let items: [AnalyticsBarItem]
    let total: Int
    var symbol: ((String) -> String)?
    let language: Language

    var body: some View {
        let top = max(1, items.map(\.value).max() ?? 1)
        if items.isEmpty {
            EmptyStateView(systemImage: "tray", title: Str.analyticsNoData(language), message: Str.analyticsNoDataHint(language))
        } else {
            VStack(spacing: Theme.Space.xs) {
                ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                    row(item, place: index + 1, fill: Double(item.value) / Double(top))
                }
            }
        }
    }

    private func row(_ item: AnalyticsBarItem, place: Int, fill: Double) -> some View {
        HStack(spacing: Theme.Space.sm) {
            Text(AnalyticsFormat.count(place, language))
                .font(.app(.footnote, .bold))
                .foregroundStyle(place == 1 ? Night.accent : Theme.Palette.labelSecondary)
                .frame(minWidth: 22)
            if let leading = item.leading { Text(leading).accessibilityHidden(true) }
            if let symbol {
                Image(systemName: symbol(item.id))
                    .font(.app(.subheadline))
                    .foregroundStyle(Theme.Palette.labelSecondary)
                    .frame(width: 20)
                    .accessibilityHidden(true)
            }
            Text(item.label)
                .font(.app(.subheadline, place == 1 ? .semibold : .regular))
                .foregroundStyle(Theme.Palette.label)
                .lineLimit(1)
                .truncationMode(.middle)
                .latin(item.latin)
            Spacer(minLength: Theme.Space.sm)
            Text(AnalyticsFormat.count(item.value, language))
                .font(.app(.subheadline, .semibold))
                .foregroundStyle(Theme.Palette.label)
            Text(AnalyticsFormat.percent(Double(item.value) / Double(max(1, total)), language))
                .font(Theme.Typo.meta)
                .foregroundStyle(Theme.Palette.labelSecondary)
                .frame(minWidth: 40, alignment: .trailing)
        }
        .monospacedDigit()
        .padding(.horizontal, Theme.Space.md)
        .frame(minHeight: 46)
        .background(alignment: .leading) {
            GeometryReader { proxy in
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .fill(Night.turquoise.opacity(place == 1 ? 0.24 : 0.12))
                    .frame(width: max(16, proxy.size.width * min(1, max(0, fill))))
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .accessibilityHidden(true)
        }
        .accessibilityElement(children: .combine)
    }
}

// MARK: - One report, whole

/// A report on its own page: who leads it on the night sky, its dimensions as
/// words to choose from, and every line.
private struct AnalyticsDetail: View {
    let section: AnalyticsSection
    let model: AnalyticsViewModel
    let workspaceID: String?
    let language: Language

    @Environment(AppState.self) private var appState

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Space.xl) {
                if model.failed { AnalyticsFailureBanner(model: model, language: language) }
                if model.isTruncated(section) { AnalyticsTruncatedNote(language: language) }
                content
            }
            .padding(.horizontal, Theme.screenInset)
            .padding(.top, Theme.Space.sm)
            .padding(.bottom, Theme.Space.xl)
        }
        .background(Theme.Palette.background)
        .navigationTitle(AnalyticsFormat.sectionTitle(section, language))
        .pageBar(AnalyticsFormat.sectionTitle(section, language), icon: "chart.bar.fill")
        .navigationBarTitleDisplayMode(.inline)
        .floatingTabBarInset()
        .refreshable {
            model.refresh()
            await model.load(section: section, workspaceID: workspaceID, appState: appState)
        }
        .task(id: "\(workspaceID ?? "-")|\(model.loadKey)") {
            await model.load(section: section, workspaceID: workspaceID, appState: appState)
        }
    }

    @ViewBuilder
    private var content: some View {
        @Bindable var model = model
        switch section {
        case .overview:
            EmptyView()
        case .sources:
            let dimension = model.sourceDimension
            let result = model.breakdowns[AnalyticsViewModel.key("sources", dimension)]
            choices($model.sourceDimension, [
                ("channel", Str.analyticsChannel(language)), ("source", Str.analyticsSource(language)),
                ("campaign", Str.analyticsCampaign(language)),
            ])
            list(result?.rows.map { row in
                AnalyticsBarItem(
                    id: row.key,
                    label: dimension == "channel" ? AnalyticsFormat.channel(row.key, language)
                        : AnalyticsFormat.unknown(row.label ?? row.key, language),
                    value: row.sessions, latin: dimension != "channel" && row.key != "(unknown)"
                )
            })
        case .pages:
            choices($model.pagesKind, [
                ("top", Str.analyticsPagesTop(language)), ("entry", Str.analyticsPagesEntry(language)),
                ("exit", Str.analyticsPagesExit(language)),
            ])
            list(model.pageLists[AnalyticsViewModel.key("pages", model.pagesKind)]?.rows.map {
                AnalyticsBarItem(id: $0.path, label: $0.path, value: $0.views, latin: true)
            })
        case .geography:
            let dimension = model.geoDimension
            choices($model.geoDimension, [
                ("country", Str.analyticsCountry(language)), ("city", Str.analyticsCity(language)),
                ("language", Str.analyticsLanguage(language)),
            ])
            list(model.breakdowns[AnalyticsViewModel.key("geo", dimension)]?.rows.map { place($0, dimension) })
        case .technology:
            technology
        case .events:
            events
        }
    }

    private func place(_ row: WebAnalyticsRow, _ dimension: String) -> AnalyticsBarItem {
        let raw = row.label ?? row.key
        switch dimension {
        case "country":
            let country = AnalyticsFormat.country(raw, language)
            return AnalyticsBarItem(id: row.key, label: country.name, value: row.sessions, leading: country.flag)
        case "language":
            return AnalyticsBarItem(id: row.key, label: AnalyticsFormat.languageName(raw, language), value: row.sessions)
        default:
            return AnalyticsBarItem(id: row.key, label: AnalyticsFormat.unknown(raw, language), value: row.sessions)
        }
    }

    // MARK: Pieces

    private func choices(_ selection: Binding<String>, _ options: [(key: String, title: String)]) -> some View {
        HStack(spacing: Theme.Space.sm) {
            ForEach(options, id: \.key) { option in
                let selected = selection.wrappedValue == option.key
                Button {
                    guard !selected else { return }
                    Haptics.selection()
                    selection.wrappedValue = option.key
                } label: {
                    Text(option.title)
                        .font(.app(.subheadline, .semibold))
                        .lineLimit(1)
                        .minimumScaleFactor(0.75)
                        .foregroundStyle(selected ? Night.onTurquoise : Theme.Palette.label)
                        .padding(.horizontal, Theme.Space.sm)
                        .frame(maxWidth: .infinity, minHeight: Theme.Size.minTouchTarget)
                        .background(Capsule().fill(selected ? Night.turquoise : Theme.Palette.surface))
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
            }
        }
    }

    @ViewBuilder
    private func list(_ items: [AnalyticsBarItem]?) -> some View {
        if let items {
            let total = items.reduce(0) { $0 + $1.value }
            if let leader = items.max(by: { $0.value < $1.value }), total > 0 {
                lead(leader, total: total)
            }
            AnalyticsRanking(items: Array(items.prefix(25)), total: total, language: language)
                .pageCard(padding: Theme.Space.sm)
        } else if !model.failed {
            ProgressView().controlSize(.large).frame(maxWidth: .infinity, minHeight: 260)
        }
    }

    /// The first line, large: its name and its share of the whole.
    private func lead(_ item: AnalyticsBarItem, total: Int) -> some View {
        HStack(alignment: .bottom, spacing: Theme.Space.md) {
            VStack(alignment: .leading, spacing: Theme.Space.xs) {
                Text(Str.analyticsLeader(language))
                    .font(.app(.footnote, .semibold))
                    .foregroundStyle(Night.accent)
                Text([item.leading, item.label].compactMap { $0 }.joined(separator: " "))
                    .font(.app(.title2, .bold))
                    .foregroundStyle(Theme.Palette.label)
                    .lineLimit(2)
                    .truncationMode(.middle)
                    .latin(item.latin)
            }
            Spacer(minLength: 0)
            Text(AnalyticsFormat.percent(Double(item.value) / Double(max(1, total)), language))
                .font(.app(.largeTitle, .bold))
                .monospacedDigit()
                .foregroundStyle(Theme.Palette.label)
                .fixedSize()
        }
        .padding(Theme.Space.xl)
        .frame(maxWidth: .infinity, alignment: .leading)
        .headCard(radius: 28)
        .accessibilityElement(children: .combine)
    }

    private func rows(_ dimension: String) -> [WebAnalyticsRow]? {
        model.breakdowns[AnalyticsViewModel.key("tech", dimension)]?.rows
    }

    @ViewBuilder
    private var technology: some View {
        group(Str.analyticsDevice(language), rows("device")) { rows in
            AnalyticsShare(
                parts: rows.map {
                    .init(id: $0.key, label: AnalyticsFormat.unknown(VisitorFormat.device($0.key, language: language), language),
                          value: $0.sessions, icon: VisitorFormat.deviceIcon($0.key))
                },
                language: language
            )
            .pageCard()
        }
        group(Str.analyticsOS(language), rows("os")) { rows in
            AnalyticsRanking(items: named(rows), total: total(rows), symbol: { AnalyticsFormat.osIcon($0) }, language: language)
                .pageCard(padding: Theme.Space.sm)
        }
        group(Str.analyticsBrowser(language), rows("browser")) { rows in
            AnalyticsRanking(items: named(rows), total: total(rows), language: language)
                .pageCard(padding: Theme.Space.sm)
        }
    }

    private func named(_ rows: [WebAnalyticsRow]) -> [AnalyticsBarItem] {
        rows.prefix(8).map { AnalyticsBarItem(id: $0.key, label: AnalyticsFormat.unknown($0.label ?? $0.key, language), value: $0.sessions) }
    }

    private func total(_ rows: [WebAnalyticsRow]) -> Int { rows.reduce(0) { $0 + $1.sessions } }

    private func group<Content: View>(
        _ title: String, _ rows: [WebAnalyticsRow]?, @ViewBuilder content: ([WebAnalyticsRow]) -> Content
    ) -> some View {
        VStack(alignment: .leading, spacing: Theme.Space.md) {
            Text(title)
                .font(.app(.title3, .bold))
                .foregroundStyle(Theme.Palette.label)
                .accessibilityAddTraits(.isHeader)
            if let rows {
                content(rows)
            } else if !model.failed {
                ProgressView().frame(maxWidth: .infinity, minHeight: 120)
            }
        }
    }

    @ViewBuilder
    private var events: some View {
        if let rows = model.events?.rows {
            if rows.isEmpty {
                EmptyStateView(
                    systemImage: AnalyticsSection.events.icon,
                    title: Str.analyticsNoEvents(language), message: Str.analyticsNoEventsHint(language)
                )
            } else {
                ForEach(rows) { event in
                    VStack(alignment: .leading, spacing: Theme.Space.md) {
                        // An event's name is code, and reads as code in every language.
                        Text(event.eventName)
                            .font(.subheadline.weight(.semibold).monospaced())
                            .foregroundStyle(Night.accent)
                            .lineLimit(1)
                            .truncationMode(.middle)
                            .environment(\.layoutDirection, .leftToRight)
                        HStack(alignment: .top) {
                            figure(Str.analyticsEventCount(language), AnalyticsFormat.count(event.count, language))
                            figure(Str.analyticsEventVisits(language), AnalyticsFormat.count(event.uniqueSessions, language))
                            figure(Str.analyticsConversion(language), AnalyticsFormat.percent(event.conversionRate, language))
                        }
                    }
                    .pageCard()
                    .accessibilityElement(children: .combine)
                }
            }
        } else if !model.failed {
            ProgressView().controlSize(.large).frame(maxWidth: .infinity, minHeight: 260)
        }
    }

    private func figure(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: Theme.Space.xxs) {
            Text(value).font(.app(.title3, .bold)).monospacedDigit().foregroundStyle(Theme.Palette.label)
            Text(label).font(Theme.Typo.meta).foregroundStyle(Theme.Palette.labelSecondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct AnalyticsTruncatedNote: View {
    let language: Language

    var body: some View {
        Label(Str.analyticsTruncated(language), systemImage: "info.circle")
            .font(Theme.Typo.meta)
            .foregroundStyle(Theme.Palette.labelSecondary)
    }
}
#endif
