#if !BRAND_RESPOK
import SwiftUI
import MapKit

/// WebYar's visitors map: the earth, by day or by night as the phone is, a
/// flag alight wherever somebody is on the site, and the visitors themselves on cards along the foot.
/// Swiping the cards turns the earth to each one in turn.
///
/// No user location, ever, as on the plain map: it shows where the visitors
/// are, never where the operator is.
struct VisitorsFlagMap: View {
    let model: VisitorsViewModel
    /// A flag or a card was tapped: open that visitor.
    let open: (String) -> Void

    @Environment(AppState.self) private var appState
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var position: MapCameraPosition = .automatic
    /// The camera is framed on the first visitors once, then left to the
    /// operator: framing again on every refresh would take the earth away
    /// from wherever they had turned it.
    @State private var framed = false
    /// How far away the camera is, in metres: what decides which flags are
    /// close enough to be drawn as one.
    @State private var distance = VisitorClusters.farthest
    @State private var card: String?

    private var language: Language { appState.language }

    /// Those on the page first, as the list has them.
    private var markers: [VisitorMapMarker] {
        let rank: (VisitorPresence) -> Int = { $0 == .online ? 0 : $0 == .idle ? 1 : 2 }
        return model.markers.enumerated()
            .sorted { (rank($0.element.presence), $0.offset) < (rank($1.element.presence), $1.offset) }
            .map(\.element)
    }

    var body: some View {
        let markers = markers
        Map(position: $position) {
            ForEach(VisitorClusters.group(markers, distance: distance)) { cluster in
                Annotation("", coordinate: cluster.coordinate, anchor: .center) { pin(cluster) }
                    .annotationTitles(.hidden)
            }
        }
        .mapStyle(.standard(elevation: .realistic, emphasis: .muted, pointsOfInterest: .excludingAll))
        .mapControlVisibility(.hidden)
        .onMapCameraChange(frequency: .onEnd) { distance = $0.camera.distance }
        .safeAreaInset(edge: .top, spacing: 0) {
            if model.phase == .loaded {
                VisitorsNumbers(model: model, language: language)
                    .padding(.horizontal, Theme.screenInset)
                    .padding(.vertical, Theme.Space.sm)
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { foot(markers) }
        .overlay {
            if model.phase == .loading {
                ProgressView().controlSize(.large).loaderTint(Night.accent)
            }
        }
        .onAppear { frame(markers) }
        .onChange(of: markers.map(\.id)) { _, _ in frame(self.markers) }
        .onChange(of: card) { _, id in
            guard let id, let marker = self.markers.first(where: { $0.id == id }) else { return }
            fly(to: marker.coordinate, distance: min(distance, 9_000_000))
        }
    }

    // MARK: - The camera

    /// The earth from afar, turned to where most of the visitors are.
    private func frame(_ markers: [VisitorMapMarker]) {
        guard !framed else { return }
        guard let busiest = VisitorClusters.group(markers, distance: VisitorClusters.farthest * 2)
            .max(by: { $0.markers.count < $1.markers.count }) else { return }
        framed = true
        position = .camera(MapCamera(centerCoordinate: busiest.coordinate, distance: VisitorClusters.farthest))
    }

    private func fly(to center: CLLocationCoordinate2D, distance: Double) {
        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.9)) {
            position = .camera(MapCamera(centerCoordinate: center, distance: distance))
        }
    }

    // MARK: - The flags

    @ViewBuilder
    private func pin(_ cluster: VisitorClusters.Cluster) -> some View {
        if cluster.markers.count == 1, let marker = cluster.markers.first {
            Button { open(marker.id) } label: { VisitorBeacon(cluster: cluster, language: language) }
                .buttonStyle(.plain)
                .accessibilityLabel("\(place(marker)), \(VisitorFormat.presence(marker.presence, language: language))")
        } else if cluster.isOnePlace {
            // Nothing to come closer to: they are in the same town.
            Menu {
                ForEach(cluster.markers.prefix(30)) { marker in
                    Button(name(marker)) { open(marker.id) }
                }
            } label: {
                VisitorBeacon(cluster: cluster, language: language)
            }
            .accessibilityLabel(label(cluster))
        } else {
            Button {
                Haptics.selection()
                fly(to: cluster.coordinate, distance: max(40_000, distance * 0.3))
            } label: {
                VisitorBeacon(cluster: cluster, language: language)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(label(cluster))
        }
    }

    private func label(_ cluster: VisitorClusters.Cluster) -> String {
        "\(Str.visitorsTitle(language)): \(Format.number(cluster.markers.count, language: language))"
    }

    private func place(_ marker: VisitorMapMarker) -> String {
        marker.place.isEmpty ? Str.visitorsUnknownLocation(language) : marker.place
    }

    private func name(_ marker: VisitorMapMarker) -> String {
        model.visitor(id: marker.id).map { VisitorFormat.name($0, language: language) } ?? place(marker)
    }

    // MARK: - The cards

    private func foot(_ markers: [VisitorMapMarker]) -> some View {
        VStack(spacing: Theme.Space.sm) {
            if model.unplacedCount > 0 {
                Label(
                    VisitorFormat.count(Str.visitorsWithoutLocation(language), model.unplacedCount, language: language),
                    systemImage: "mappin.slash"
                )
                .font(Theme.Typo.meta)
                .foregroundStyle(Theme.Palette.labelSecondary)
                .padding(.horizontal, Theme.Space.md)
                .padding(.vertical, Theme.Space.xs + 2)
                .background(Capsule().fill(Theme.Palette.surface.opacity(0.92)))
            }
            if !markers.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    LazyHStack(spacing: Theme.Space.md) {
                        ForEach(markers) { marker in
                            Button { open(marker.id) } label: { visitorCard(marker) }
                                .buttonStyle(.plain)
                        }
                    }
                    .scrollTargetLayout()
                }
                .scrollTargetBehavior(.viewAligned)
                .scrollPosition(id: $card)
                .contentMargins(.horizontal, Theme.screenInset, for: .scrollContent)
                .frame(height: 92)
            }
            Color.clear.frame(height: Theme.Size.floatingBarClearance)
        }
    }

    private func visitorCard(_ marker: VisitorMapMarker) -> some View {
        let visitor = model.visitor(id: marker.id)
        return HStack(spacing: Theme.Space.md) {
            Text(verbatim: VisitorText.flag(marker.countryCode ?? "") ?? "🌍")
                .font(.system(size: 26))
                .frame(width: 48, height: 48)
                .background(Circle().fill(Night.fill))
                .overlay(Circle().strokeBorder(VisitorBeacon.light(marker.presence), lineWidth: 2))
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                Text(name(marker))
                    .font(.app(.subheadline, .semibold))
                    .foregroundStyle(Theme.Palette.label)
                Text(visitor.map { VisitorFormat.whereAndWhen($0, now: model.now, language: language) } ?? place(marker))
                    .font(Theme.Typo.meta)
                    .foregroundStyle(Theme.Palette.labelSecondary)
                let page = VisitorText.shortURL(marker.currentPage)
                if !page.isEmpty {
                    Text(verbatim: "\u{2066}\(page)\u{2069}")
                        .font(Theme.Typo.meta)
                        .foregroundStyle(Night.accent)
                        .truncationMode(.middle)
                        .accessibilityLabel(page)
                }
            }
            .lineLimit(1)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, Theme.Space.md + 2)
        .frame(width: 272, height: 88)
        .background(RoundedRectangle(cornerRadius: 26, style: .continuous).fill(Theme.Palette.surface.opacity(0.94)))
        .overlay(RoundedRectangle(cornerRadius: 26, style: .continuous).strokeBorder(Night.edge, lineWidth: 1))
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
        .contentShape(RoundedRectangle(cornerRadius: 26, style: .continuous))
        .accessibilityElement(children: .combine)
        .accessibilityValue(VisitorFormat.presence(marker.presence, language: language))
    }
}

extension VisitorMapMarker {
    var coordinate: CLLocationCoordinate2D { CLLocationCoordinate2D(latitude: latitude, longitude: longitude) }
}

/// Which visitors are drawn as one flag. From afar a whole country of them
/// would sit on top of each other; coming closer takes them apart.
enum VisitorClusters {
    /// The whole earth in the frame.
    static let farthest: Double = 30_000_000

    struct Cluster: Identifiable {
        var markers: [VisitorMapMarker]
        /// The first one's id, so a flag keeps its place through a refresh.
        var id: String { markers[0].id }
        var coordinate: CLLocationCoordinate2D { markers[0].coordinate }

        var presence: VisitorPresence {
            if markers.contains(where: { $0.presence == .online }) { return .online }
            return markers.contains { $0.presence == .idle } ? .idle : .offline
        }

        /// Within about a kilometre of each other.
        var isOnePlace: Bool {
            markers.allSatisfy {
                abs($0.latitude - markers[0].latitude) < 0.01 && abs($0.longitude - markers[0].longitude) < 0.01
            }
        }
    }

    static func group(_ markers: [VisitorMapMarker], distance: Double) -> [Cluster] {
        // About the width of a flag, in degrees, at that distance.
        let reach = max(0.0005, distance / 1_000_000 * 0.5)
        var clusters: [Cluster] = []
        for marker in markers {
            let near = clusters.firstIndex { cluster in
                let first = cluster.markers[0]
                let gap = abs(first.longitude - marker.longitude)
                let across = min(gap, 360 - gap) * cos(marker.latitude * .pi / 180)
                let up = first.latitude - marker.latitude
                return across * across + up * up < reach * reach
            }
            if let near { clusters[near].markers.append(marker) } else { clusters.append(Cluster(markers: [marker])) }
        }
        return clusters
    }
}

/// A flag alight on the map: turquoise while somebody is on the page, saffron
/// when idle, grey when gone, with a number when it stands for several.
private struct VisitorBeacon: View {
    let cluster: VisitorClusters.Cluster
    let language: Language

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isLit = false

    static func light(_ presence: VisitorPresence) -> Color {
        switch presence {
        case .online: Night.lit
        case .idle: Night.saffron
        case .offline: Color(white: 0.62)
        }
    }

    var body: some View {
        let light = Self.light(cluster.presence)
        ZStack {
            if cluster.presence == .online {
                Circle()
                    .fill(RadialGradient(
                        colors: [light.opacity(0.55), light.opacity(0)], center: .center, startRadius: 8, endRadius: 38
                    ))
                    .frame(width: 76, height: 76)
                Circle()
                    .strokeBorder(light, lineWidth: 1.5)
                    .frame(width: 36, height: 36)
                    .scaleEffect(isLit ? 2 : 1)
                    .opacity(isLit ? 0 : 0.8)
            }
            Text(verbatim: VisitorText.flag(cluster.markers[0].countryCode ?? "") ?? "🌍")
                .font(.system(size: 19))
                .frame(width: 36, height: 36)
                .background(Circle().fill(Theme.Palette.surface))
                .overlay(Circle().strokeBorder(light, lineWidth: 2.5))
                .shadow(color: .black.opacity(0.28), radius: 4, y: 2)
            if cluster.markers.count > 1 {
                Text(Format.number(cluster.markers.count, language: language))
                    .font(.app(size: 11, .bold))
                    .foregroundStyle(Night.onTurquoise)
                    .padding(.horizontal, 5)
                    .frame(minWidth: 18, minHeight: 18)
                    .background(Capsule().fill(light))
                    .offset(x: 15, y: -15)
            }
        }
        .frame(width: 48, height: 48)
        .contentShape(Circle())
        .onAppear {
            guard !reduceMotion else { return }
            withAnimation(.easeOut(duration: 2.2).repeatForever(autoreverses: false)) { isLit = true }
        }
    }
}

/// Online, active, countries and pages, on one card.
struct VisitorsNumbers: View {
    let model: VisitorsViewModel
    let language: Language

    var body: some View {
        HStack(spacing: 0) {
            number(Str.visitorsStatOnline(language), model.onlineCount, live: true)
            line
            number(Str.visitorsStatActive(language), model.activeCount)
            line
            number(Str.visitorsStatCountries(language), model.countryCount)
            line
            number(Str.visitorsStatPages(language), model.pageCount)
        }
        .padding(.vertical, Theme.Space.md)
        .background(RoundedRectangle(cornerRadius: 26, style: .continuous).fill(Theme.Palette.surface.opacity(0.94)))
        .overlay(RoundedRectangle(cornerRadius: 26, style: .continuous).strokeBorder(Night.edge, lineWidth: 1))
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }

    private var line: some View {
        Rectangle().fill(Night.edge).frame(width: 1, height: 30)
    }

    private func number(_ label: String, _ value: Int, live: Bool = false) -> some View {
        VStack(spacing: Theme.Space.xxs) {
            Text(Format.number(value, language: language))
                .font(.app(.title2, .bold))
                .monospacedDigit()
                .foregroundStyle(live ? Night.accent : Theme.Palette.label)
                .contentTransition(.numericText())
                .animation(Theme.Motion.standard, value: value)
            HStack(spacing: Theme.Space.xs) {
                if live {
                    Circle().fill(Night.lit).frame(width: 6, height: 6).accessibilityHidden(true)
                }
                Text(label)
                    .font(Theme.Typo.meta)
                    .foregroundStyle(Theme.Palette.labelSecondary)
                    .lineLimit(1)
                    .minimumScaleFactor(0.75)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, Theme.Space.xs)
        .accessibilityElement(children: .combine)
    }
}
#endif
