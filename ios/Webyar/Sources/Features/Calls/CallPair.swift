#if !BRAND_RESPOK
import SwiftUI

// WebYar's call, before and during: the two people on it and what runs
// between them. Shared by the colleague call (`TeamCallScreen`) and the
// visitor call (`CallScreen`).

/// What is between the two of them.
enum CallLink: Equatable {
    /// Rung from here, not answered yet.
    case reaching
    /// Ringing here.
    case arriving
    /// Answered; joining.
    case joining
    case live
    case over

    var isWaiting: Bool { self == .reaching || self == .arriving || self == .joining }
}

/// The member on the leading side, the other person larger on the trailing
/// one, and dots of light on their way from the one who called.
struct CallPair<Peer: View>: View {
    let link: CallLink
    let icon: String
    let myName: String
    let myAvatarURL: String?
    /// The other person's face, drawn at `peerSize`.
    let peerSize: CGFloat
    @ViewBuilder let peer: Peer

    private var mySize: CGFloat { peerSize * 0.6 }

    var body: some View {
        HStack(spacing: Theme.Space.md) {
            Avatar(name: myName, imageURL: myAvatarURL, size: mySize, subject: .member)
                .background(CallRing(diameter: mySize + 12, link: link, sweeps: false))
            CallWay(link: link, icon: icon)
                .frame(minWidth: 72, maxWidth: 110)
            peer
                .frame(width: peerSize, height: peerSize)
                .background(CallRing(diameter: peerSize + 18, link: link, sweeps: link.isWaiting))
        }
        .padding(.vertical, Theme.Space.md)
        .opacity(link == .over ? 0.6 : 1)
        .animation(.easeInOut(duration: 0.4), value: link)
        .accessibilityHidden(true)
    }
}

/// The ring round a face: a light going round it while it waits, whole once
/// they are talking.
private struct CallRing: View {
    let diameter: CGFloat
    let link: CallLink
    let sweeps: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private let stroke = StrokeStyle(lineWidth: 3, lineCap: .round)

    var body: some View {
        ZStack {
            Circle().stroke(.white.opacity(0.12), lineWidth: 3)
            if link == .live {
                Circle().stroke(Night.chosen, style: stroke)
            } else if sweeps {
                if reduceMotion {
                    Circle().trim(from: 0, to: 0.3).stroke(Night.light, style: stroke)
                        .rotationEffect(.degrees(-90))
                } else {
                    TimelineView(.animation) { context in
                        let turn = context.date.timeIntervalSinceReferenceDate
                            .truncatingRemainder(dividingBy: 1.8) / 1.8
                        Circle().trim(from: 0, to: 0.3)
                            .stroke(
                                AngularGradient(
                                    colors: [Night.light.opacity(0), Night.light],
                                    center: .center, startAngle: .zero, endAngle: .degrees(108)
                                ),
                                style: stroke
                            )
                            .rotationEffect(.degrees(turn * 360))
                    }
                }
            }
        }
        .frame(width: diameter, height: diameter)
    }
}

/// The way between the two faces: the kind of call in the middle, three dots
/// on each side of it. A light runs along them from the caller to the other
/// while it rings; joined, they all shine.
private struct CallWay: View {
    let link: CallLink
    let icon: String
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        if link.isWaiting, !reduceMotion {
            TimelineView(.animation) { context in
                row(at: context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1.4) / 1.4)
            }
        } else {
            row(at: nil)
        }
    }

    private func row(at progress: Double?) -> some View {
        HStack(spacing: 0) {
            dots(0..<3, at: progress)
            Image(systemName: link == .over ? "phone.down.fill" : icon)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(link == .live ? Night.onTurquoise : .white)
                .frame(width: 38, height: 38)
                .background {
                    if link == .live {
                        Circle().fill(Night.chosen)
                    } else {
                        Circle().fill(.white.opacity(0.12))
                    }
                }
            dots(3..<6, at: progress)
        }
    }

    private func dots(_ range: Range<Int>, at progress: Double?) -> some View {
        ForEach(range, id: \.self) { index in
            let shine = brightness(of: index, at: progress)
            Circle()
                .fill(Night.light)
                .frame(width: 6, height: 6)
                .scaleEffect(0.75 + 0.5 * shine)
                .opacity(0.22 + 0.78 * shine)
                .frame(maxWidth: .infinity)
        }
    }

    private func brightness(of index: Int, at progress: Double?) -> Double {
        guard let progress else { return link == .live ? 1 : link == .over ? 0 : 0.5 }
        let place = Double(link == .arriving ? 5 - index : index)
        // The light starts before the first dot and leaves after the last.
        let head = progress * 8 - 1
        return max(0, 1 - abs(head - place) / 1.6)
    }
}

/// Behind the call: ink, two glows of the brand's colours, the other
/// person's photo as a shade of its own, and the brand's symbol, very faint.
struct CallNight: View {
    var photoURL: String?

    var body: some View {
        GeometryReader { screen in
            ZStack {
                Night.ink
                if let url = photoURL.flatMap(URL.init(string:)) {
                    Color.clear
                        .overlay {
                            RemoteImage(url: url, maxPixel: 160, placeholder: { Color.clear }, fallback: { Color.clear })
                                .blur(radius: 60, opaque: true)
                                .opacity(0.22)
                        }
                        .clipped()
                }
                RadialGradient(
                    colors: [Night.turquoise.opacity(0.40), .clear],
                    center: UnitPoint(x: 0.88, y: 0.06), startRadius: 0, endRadius: screen.size.width * 1.05
                )
                RadialGradient(
                    colors: [Color(red: 0.043, green: 0.373, blue: 0.490).opacity(0.55), .clear],
                    center: UnitPoint(x: 0.05, y: 0.62), startRadius: 0, endRadius: screen.size.width * 0.95
                )
                BubbleLoader(height: screen.size.width * 0.95, tint: .white, isAnimating: false)
                    .opacity(0.035)
                    .position(x: screen.size.width * 0.72, y: screen.size.height * 0.70)
                LinearGradient(
                    colors: [.clear, .black.opacity(0.45)],
                    startPoint: UnitPoint(x: 0.5, y: 0.6), endPoint: .bottom
                )
            }
        }
        .clipped()
    }
}

/// A wide button at the foot of a call: hang up, decline, answer.
extension View {
    /// Out of sight and out of reach once a call is over, in its own place so
    /// that nothing jumps.
    func goneWhenOver(_ over: Bool) -> some View {
        opacity(over ? 0 : 1).allowsHitTesting(!over).accessibilityHidden(over)
    }
}

struct CallWideButton: View {
    enum Role { case end, answer, plain }

    let icon: String
    let title: String
    let role: Role
    var beckons = false
    let action: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 26, style: .continuous)
        Button(action: action) {
            HStack(spacing: Theme.Space.sm) {
                Image(systemName: icon).font(.system(size: 20, weight: .semibold))
                Text(title)
                    .font(.app(.headline, .bold))
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
            }
            .foregroundStyle(role == .answer ? Night.onTurquoise : .white)
            .padding(.horizontal, Theme.Space.md)
            .frame(maxWidth: .infinity, minHeight: 64)
            .background {
                switch role {
                case .end: shape.fill(Theme.Palette.danger)
                case .answer: shape.fill(Night.chosen)
                case .plain: shape.fill(.white.opacity(0.14))
                }
            }
            .modifier(Beckon(active: beckons && !reduceMotion, scale: 1.03))
            .contentShape(shape)
        }
        .buttonStyle(CallButtonPress())
    }
}
#endif
