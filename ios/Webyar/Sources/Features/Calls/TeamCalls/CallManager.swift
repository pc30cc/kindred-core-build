import AVFoundation
import CallKit
import Foundation
import LiveKit
import Observation
import UIKit

/// A colleague call on this phone, as the call screen draws it.
///
/// One value, so the screen and CallKit read the same thing: which call,
/// which side, where it is, and the state of the controls.
struct ActiveTeamCall: Equatable, Sendable {
    enum Direction: Equatable, Sendable {
        /// A colleague rang this phone (a VoIP push).
        case incoming
        /// Placed from a colleague's thread.
        case outgoing
    }

    enum Phase: Equatable, Sendable {
        /// Outgoing: the request to ring is on its way, or the server has it
        /// but no phone of the colleague's has said it rings yet ("Calling…",
        /// no ringback).
        case calling
        /// A phone of the colleague's rings — the server's `rang_at` is set
        /// ("Ringing…", with the ringback) — or, incoming, this one does.
        case ringing
        /// Answered; the room is being joined.
        case connecting
        /// Both in the room, since then.
        case live(since: Date)
        /// Over, for the stated reason.
        case ended(TeamCallEnd)

        var isOver: Bool {
            if case .ended = self { return true }
            return false
        }
    }

    /// CallKit's key for the call: the call id itself for a ring (so a
    /// second push for the same call is the same call), a fresh one for a
    /// call placed here — it exists before the server has named the call.
    let uuid: UUID
    /// The server's call id; nil while an outgoing call is being placed.
    var callID: String?
    let direction: Direction
    let channel: CallChannel
    /// The colleague's profile name, nil without one: from the ring for a
    /// call rung here, from the colleague's thread for one placed here.
    let peerProfileName: String?
    let peerAvatarURL: String?
    var phase: Phase
    /// The answer is the server's: this phone's accept went through
    /// (incoming), or the colleague answered (outgoing).
    var answered = false
    /// CallKit has the call: a ring was reported, or the start action
    /// performed. Before that, CallKit's actions cannot reach it.
    var knownToCallKit: Bool
    var isMuted = false
    /// A voice call starts on the earpiece, a video call on the loudspeaker.
    /// While a voice call is placed and rings out, it follows the phone
    /// instead — the loudspeaker away from the ear, the earpiece at it — until
    /// the member picks with the Speaker control (`speakerChosen`).
    var isSpeakerOn: Bool
    /// The member chose the speaker or the earpiece themselves: the route is
    /// theirs from then on.
    var speakerChosen = false
    var isCameraOn: Bool
    /// Connected, without everything it was meant to carry.
    var degraded: CallDegradation?
    /// The server warned that TURN is not configured.
    var relayWarning = false

    var isRinging: Bool { phase == .calling || phase == .ringing }

    var isLive: Bool {
        if case .live = phase { return true }
        return false
    }

    /// The colleague, as the call screen and CallKit name them
    /// (`TeamCallName`).
    func peerName(_ language: Language) -> String {
        TeamCallName.shown(peerProfileName, language)
    }
}

/// What this phone tells the server when a call ends here, and the end is
/// this phone's news (`CallManager.finish`).
///
/// Decided by what this phone knows, which may be behind the server: an
/// answer reaches the caller's phone at its next poll or realtime nudge, and
/// this phone's own answer is on its way for a moment. So the requests are
/// the ones whose meaning the server settles by the call's state when they
/// land, and none of them can end a call the member's other phone holds.
enum TeamCallNotice: Equatable, Sendable {
    /// `POST /hangup`. Always, from the caller's phone: while the colleague's
    /// phones ring the server makes it a cancel, and once they have answered
    /// it ends the call for both — where `POST /cancel` would do nothing and
    /// leave the colleague talking to an empty room. And from the callee's
    /// phone once its own answer went through.
    case hangUp
    /// `POST /decline`: the callee's phone, while it rings. A no-op on a call
    /// already answered, so a Decline here never ends one the member's other
    /// phone has just picked up — which a hang-up would.
    case decline
    /// Not yet: this phone's answer is on its way, or came to nothing it can
    /// read. Whose the call is comes first — it is hung up only if the server
    /// says it is this phone's (`TeamCallAcceptance.isWon(by:)`), and left
    /// alone otherwise, for the member's other phone.
    case afterTheAnswer

    /// Read before the call is marked ended.
    static func leaving(_ call: ActiveTeamCall) -> TeamCallNotice {
        switch call.direction {
        case .outgoing:
            return .hangUp
        case .incoming:
            if call.answered { return .hangUp }
            return call.phase == .ringing ? .decline : .afterTheAnswer
        }
    }
}

/// Every colleague call on this phone, from the ring (or the tap on a
/// colleague's thread) to the room closing. One, app-wide.
///
/// It owns what a call is made of — CallKit's provider and controller
/// (`CallKitBridge`), the room (`TeamCallRoom`), the polling, the server's
/// answers — and the state the call screen draws (`call`), which is why the
/// screen is drawn above everything from here (`TeamCallWindow`): a call
/// answered on the lock screen, before the app had a single view, has a
/// screen when the app opens.
///
/// It depends on nothing the app's views set up. A VoIP push can launch the
/// app with no scene at all; the session token is the Keychain's
/// (`APIClient` reads it when it is made, and again while it holds none —
/// before the phone's first unlock it cannot be read), the origin is the
/// stored one (`PlatformOrigin`), the language CallKit names the colleague
/// in is the stored one (`AppState.storedLanguage()`), and this device's id
/// is `PushController`'s — none of it waits for `RootView`'s launch task.
///
/// The rules it keeps (docs/operations/TEAM_CALLS.md):
/// - every VoIP push is reported to CallKit at once; one that is not a live
///   colleague ring for whoever is signed in here is ended at once;
/// - while it rings it asks the server every two seconds, and listens on the
///   member's own channel when the app is open; the server never sends a
///   VoIP push to stop a ring;
/// - CallKit owns the audio session; LiveKit's engine waits for its
///   `didActivate` (`TeamCallAudio`).
@MainActor
@Observable
final class CallManager {
    static let shared = CallManager()

    /// The call on screen, if any; an ended one lingers a moment so its
    /// outcome can be read.
    private(set) var call: ActiveTeamCall?
    /// The colleague's camera and this phone's own, held here for SwiftUI to
    /// observe (`TeamCallRoom` explains why not read from the room).
    private(set) var remoteVideo: VideoTrack?
    private(set) var localVideo: VideoTrack?

    @ObservationIgnored private let api: any WebyarAPI
    @ObservationIgnored private let callKit: CallKitBridge
    /// The room of the call being joined or held; a fresh one per call, so
    /// the last call's teardown can never reach the next one's.
    @ObservationIgnored private var room: TeamCallRoom?
    /// CallKit's answer, held until the server has taken it: fulfilled when
    /// this phone won the answer, failed when it did not.
    @ObservationIgnored private var pendingAnswer: CXAnswerCallAction?
    /// This phone's answer on its way to the server (`POST /accept`); its
    /// value is nil when it did not come back, so whether it landed is not
    /// known. Kept so that a call ended here meanwhile can still be hung up
    /// once the answer says it was this phone's (`TeamCallNotice`).
    @ObservationIgnored private var answering: Task<TeamCallAcceptance?, Never>?
    /// `POST /api/team-calls` on its way, for an outgoing call that has no
    /// call id yet: what a sign-out waits on to hang the ring up
    /// (`endForSignOut`).
    @ObservationIgnored private var placing: Task<Result<TeamCall, Error>, Never>?
    /// The call whose placement a sign-out took over (`endForSignOut`): its
    /// hang-up is the sign-out's to send, once, not `startOnServer`'s too.
    @ObservationIgnored private var placementHandedOff: UUID?
    @ObservationIgnored private var watcher: Task<Void, Never>?
    @ObservationIgnored private var ringTimer: Task<Void, Never>?
    @ObservationIgnored private var joinTimer: Task<Void, Never>?
    @ObservationIgnored private var clearTimer: Task<Void, Never>?
    @ObservationIgnored private var signals: Task<Void, Never>?
    /// The caller's tone while the colleague's phone rings.
    @ObservationIgnored private let ringback = TeamCallRingback()
    /// CallKit has activated the audio session for the call: the ringback
    /// can be heard (and LiveKit's engine may run).
    @ObservationIgnored private var audioActive = false
    /// The output override last set (`applyRoute`), so it is set only when
    /// it changes: setting it posts a route change, which reads it again.
    @ObservationIgnored private var appliedSpeaker: Bool?
    /// Whether the sound goes to a headset, AirPods or a car, as last read
    /// from the route while no loudspeaker override of ours hid it.
    @ObservationIgnored private var externalAudio = false
    /// The call this phone last told the server it rings for (`POST /rang`):
    /// once per call.
    @ObservationIgnored private var rangSent: String?

    /// Asked every two seconds while ringing, as the contract says; once
    /// answered, every ten — a safety net under the room's own events, for a
    /// call the server ends on its own (a limit, the webhook).
    private static let ringingPoll: TimeInterval = 2
    private static let answeredPoll: TimeInterval = 10
    /// An answered call whose room has not brought the two together by then
    /// is not going to.
    private static let joinTimeout: TimeInterval = 30
    /// How long an ended call stays on screen.
    private static let endedLinger: TimeInterval = 2

    init(api: any WebyarAPI = Backend.current) {
        self.api = api
        callKit = CallKitBridge(configuration: Self.providerConfiguration())
        callKit.manager = self
        listenForSignals()
        // The ringback follows the phone to the ear and away (`applyRoute`).
        NotificationCenter.default.addObserver(
            forName: UIDevice.proximityStateDidChangeNotification, object: nil, queue: .main
        ) { _ in
            MainActor.assumeIsolated { CallManager.shared.applyRoute() }
        }
        NotificationCenter.default.addObserver(
            forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main
        ) { note in
            let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
            let reason = raw.flatMap(AVAudioSession.RouteChangeReason.init(rawValue:))
            MainActor.assumeIsolated { CallManager.shared.audioRouteChanged(reason) }
        }
    }

    /// The id this phone answers with, and the one the server compares
    /// `answered_device_id` against for the callee's other phones.
    private var deviceID: String { PushController.shared.deviceID }

    /// A call holds the audio: one that has not ended.
    private var holdsAudio: Bool { call.map { !$0.phase.isOver } ?? false }

    /// A colleague call is on (ringing, placed, connecting or live), even
    /// minimised: no visitor call may start beside it — the two rooms would
    /// share the audio CallKit owns (`ConversationActionsModel.invite`).
    var isOnCall: Bool { holdsAudio }

    /// The language CallKit names the colleague in: the app's, as stored —
    /// a ring can launch the app with no scene and no `AppState`.
    private static var language: Language { AppState.storedLanguage() }

    // MARK: - CallKit's provider

    /// Video, one call at a time, the call id as an opaque handle, nothing in
    /// the phone's Recents (a colleague's name is not a phone number), and the
    /// brand mark on CallKit's screen.
    private static func providerConfiguration() -> CXProviderConfiguration {
        let configuration = CXProviderConfiguration()
        configuration.supportsVideo = true
        configuration.maximumCallGroups = 1
        configuration.maximumCallsPerCallGroup = 1
        configuration.supportedHandleTypes = [.generic]
        configuration.includesCallsInRecents = false
        configuration.iconTemplateImageData = brandMarkTemplate()
        return configuration
    }

    /// The asset catalog's `BrandMark` (both brands have one), drawn at the
    /// 40-point square CallKit asks for. CallKit reads only its alpha.
    private static func brandMarkTemplate() -> Data? {
        guard let mark = UIImage(named: "BrandMark"), mark.size.width > 0, mark.size.height > 0 else { return nil }
        let side: CGFloat = 40
        let scale = min(side / mark.size.width, side / mark.size.height)
        let size = CGSize(width: mark.size.width * scale, height: mark.size.height * scale)
        let image = UIGraphicsImageRenderer(size: CGSize(width: side, height: side)).image { _ in
            mark.draw(in: CGRect(x: (side - size.width) / 2, y: (side - size.height) / 2, width: size.width, height: size.height))
        }
        return image.pngData()
    }

    /// What CallKit shows for a call: the colleague's name, the call id as
    /// the handle — never an e-mail or a user id — and no holding, grouping
    /// or keypad, none of which a colleague call has.
    private static func update(callID: String, name: String, video: Bool) -> CXCallUpdate {
        let update = CXCallUpdate()
        update.remoteHandle = CXHandle(type: .generic, value: callID)
        update.localizedCallerName = name
        update.hasVideo = video
        update.supportsHolding = false
        update.supportsGrouping = false
        update.supportsUngrouping = false
        update.supportsDTMF = false
        return update
    }

    // MARK: - A ring (VoIP push)

    /// Called by `VoIPPushes` for every VoIP push, synchronously, before the
    /// push is done with.
    ///
    /// Every one is reported to CallKit — iOS's condition for delivering VoIP
    /// pushes at all. One that is not a well-formed colleague
    /// ring, that arrives with nobody signed in here, while another call
    /// holds this phone, or for a workspace whose plan has the mobile app off
    /// (`TeamCallRing.mayRing`), is reported and ended at once. One that is is left
    /// ringing, and the server decides the rest: it is read at once and then
    /// every two seconds (`watch`), which is where a ring for somebody else
    /// (404), or one already answered elsewhere, ends.
    func reportIncoming(_ payload: [AnyHashable: Any]) {
        let ring = TeamCallRing(payload: payload)
        let now = Date()
        let uuid = ring?.uuid ?? UUID()
        let update = Self.update(
            callID: ring?.callID ?? uuid.uuidString,
            name: TeamCallName.shown(ring?.callerName, Self.language),
            video: ring?.channel == .video
        )

        // The same call again — APNs may deliver one push twice. Still
        // ringing or answered here: CallKit already has it under this UUID
        // and answers the report with `callUUIDAlreadyExists`, which
        // `incomingReportFailed` leaves alone. Already over here: it is not
        // rung a second time.
        if let ring, let current = call, current.uuid == ring.uuid {
            report(uuid, update)
            if current.phase.isOver {
                callKit.provider.reportCall(with: uuid, endedAt: nil, reason: .failed)
            }
            return
        }

        // Synchronous reads only, so the report below is never delayed: the
        // Keychain's token, and the plan's mobile app switch as this phone
        // last read it for the ring's workspace (`MobileAppLock`) — a locked
        // workspace's ring is reported and ended at once
        // (docs/operations/MOBILE_APP_PLAN.md).
        // A visitor call on this phone — its screen up, or its invitation
        // on the way — holds the audio as much as a colleague call: LiveKit's
        // engine is that call's, and handing it to CallKit would mute it.
        let visitorCall = VisitorCallScreens.shared.busy(now: now)
        let visitorCallOn = visitorCall != .none
        let accepted: TeamCallRing? = ring.flatMap { ring in
            guard ring.mayRing(
                holdsAudio: holdsAudio || visitorCallOn,
                signedIn: TokenStore.read() != nil,
                workspaceLocked: MobileAppLock.isLocked(workspaceID: ring.workspaceID)
            ) else { return nil }
            return ring
        }
        report(uuid, update)
        guard let ring = accepted else {
            callKit.provider.reportCall(with: uuid, endedAt: nil, reason: .failed)
            // In a visitor's room (joining or talking): declined — the call
            // ends `declined` for the caller and the member's other phones.
            // Only inviting a visitor (no room yet): ended on this phone
            // alone, and the other phones may still answer. Either way
            // nothing touches the audio, and no `rang` is sent.
            if let ring, visitorCall == .live, !holdsAudio, TokenStore.read() != nil {
                tell(.decline, callID: ring.callID, answering: nil)
            }
            // Ended for what this phone last read of that workspace's plan,
            // which goes stale when the plan is switched back on while
            // another workspace is open here: ask it again, so the next ring
            // rings unless it still says the mobile app is off.
            if let ring, MobileAppLock.isLocked(workspaceID: ring.workspaceID) {
                let api = self.api, workspaceID = ring.workspaceID
                Task { _ = await MobileAppLock.recheck(workspaceID: workspaceID, api: api) }
            }
            return
        }

        clearEnded()
        call = ActiveTeamCall(
            uuid: uuid,
            callID: ring.callID,
            direction: .incoming,
            channel: ring.channel,
            peerProfileName: ring.callerName,
            peerAvatarURL: ring.callerAvatarURL,
            phase: .ringing,
            knownToCallKit: true,
            isSpeakerOn: ring.channel == .video,
            isCameraOn: ring.channel == .video
        )
        takeAudio()
        watch(ring.callID, now: true)
        ringUntil(TeamCallTiming.deadline(from: now), uuid: uuid)
    }

    /// Reports the ring to CallKit, at once. Its answer comes back later: a
    /// refusal ends the call here, an acceptance is when this phone really
    /// rings — what the caller's phone waits for to say "Ringing…"
    /// (`incomingReported`). Nothing here waits for the server.
    private func report(_ uuid: UUID, _ update: CXCallUpdate) {
        callKit.provider.reportNewIncomingCall(with: uuid, update: update) { @Sendable error in
            Task { @MainActor in
                if let error {
                    CallManager.shared.incomingReportFailed(uuid: uuid, error: error)
                } else {
                    CallManager.shared.incomingReported(uuid: uuid)
                }
            }
        }
    }

    /// CallKit took the ring: this phone is ringing. Tells the server so,
    /// once per call (`POST /:id/rang`), when the call is still the ringing
    /// one here — a ring reported only to be ended at once (not for this
    /// member, a locked workspace, another call on) is never "rang".
    private func incomingReported(uuid: UUID) {
        guard let call, call.uuid == uuid, call.direction == .incoming, call.phase == .ringing,
              let callID = call.callID, rangSent != callID
        else { return }
        rangSent = callID
        sendRang(callID)
    }

    /// `POST /rang`, retried twice a few seconds apart, then dropped: the
    /// caller's phone then says "Calling…" a little longer, nothing worse.
    /// Stops as soon as the call is no longer ringing here. With iOS's leave
    /// to finish: a VoIP push may have launched the app in the background.
    private func sendRang(_ callID: String) {
        let deviceID = self.deviceID
        BackgroundGrace.run("Colleague call rang") { [api] in
            for attempt in 0..<3 {
                if attempt > 0 {
                    try? await Task.sleep(for: .seconds(3))
                    guard let call = CallManager.shared.call, call.callID == callID, call.phase == .ringing else { return }
                }
                do {
                    try await api.markTeamCallRang(id: callID, deviceID: deviceID)
                    return
                } catch APIError.unauthorized {
                    return
                } catch {
                    continue
                }
            }
        }
    }

    /// CallKit did not take the ring: Do Not Disturb, a Focus, a blocked
    /// handle. Nothing rings here then, so nothing is held for it — and the
    /// server is not told: the colleague's other phones may still answer.
    private func incomingReportFailed(uuid: UUID, error: Error) {
        if (error as? CXErrorCodeIncomingCallError)?.code == .callUUIDAlreadyExists { return }
        guard let call, call.uuid == uuid, !call.phase.isOver else { return }
        self.call = nil
        stopTimers()
        teardown()
    }

    // MARK: - Placing a call

    /// Rings a colleague from their thread. The microphone (and, for video,
    /// the camera) were asked for before this, by the thread.
    ///
    /// The server rings first, then CallKit hears of the call — its handle
    /// is the call id, which only exists once the server has made the row.
    func place(to colleague: Colleague, channel: CallChannel, workspaceID: String) {
        guard !holdsAudio else { return }
        clearEnded()
        let uuid = UUID()
        call = ActiveTeamCall(
            uuid: uuid,
            callID: nil,
            direction: .outgoing,
            channel: channel,
            // The profile name, never `displayName`, which falls back to the
            // colleague's e-mail (`TeamCallName`).
            peerProfileName: colleague.fullName,
            peerAvatarURL: colleague.avatarURL,
            phase: .calling,
            knownToCallKit: false,
            isSpeakerOn: channel == .video,
            isCameraOn: channel == .video
        )
        takeAudio()
        let calleeID = colleague.userId
        let placing = Task { [api] () async -> Result<TeamCall, Error> in
            do {
                return .success(try await api.startTeamCall(workspaceID: workspaceID, calleeID: calleeID, channel: channel))
            } catch {
                return .failure(error)
            }
        }
        self.placing = placing
        Task { await startOnServer(uuid: uuid, channel: channel, placing: placing) }
    }

    private func startOnServer(uuid: UUID, channel: CallChannel, placing: Task<Result<TeamCall, Error>, Never>) async {
        let result = await placing.value
        if self.placing == placing { self.placing = nil }
        let placed: TeamCall
        do {
            placed = try result.get()
        } catch APIError.server(let status, let code) {
            finish(uuid, .refusal(status: status, code: code), tellServer: false, reportToCallKit: false)
            return
        } catch {
            finish(uuid, .failed, tellServer: false, reportToCallKit: false)
            return
        }
        // Ended on this phone while the request was out: the ring it started
        // is withdrawn at once — by a hang-up, which the server makes a
        // cancel while it rings and an end should the colleague already have
        // answered.
        guard var call, call.uuid == uuid, !call.phase.isOver else {
            if placementHandedOff == uuid {
                placementHandedOff = nil
            } else {
                tell(.hangUp, callID: placed.id, answering: nil)
            }
            return
        }
        call.callID = placed.id
        self.call = call

        let start = CXStartCallAction(call: uuid, handle: CXHandle(type: .generic, value: placed.id))
        start.isVideo = channel == .video
        callKit.controller.request(CXTransaction(action: start)) { @Sendable error in
            guard error != nil else { return }
            Task { @MainActor in
                CallManager.shared.finish(uuid, .failed, tellServer: true, reportToCallKit: false)
            }
        }
        watch(placed.id, now: false)
        ringUntil(
            TeamCallTiming.deadline(from: Date())
                .addingTimeInterval(TeamCallTiming.callerGrace),
            uuid: uuid
        )
        apply(placed)
    }

    // MARK: - What the server says

    /// Reads the call every two seconds while it rings and every ten once
    /// answered, until it is over here. `now` reads it at once first — a
    /// ring is checked against the server the moment it arrives.
    private func watch(_ callID: String, now: Bool) {
        watcher?.cancel()
        watcher = Task { [weak self] in
            if now { await self?.read(callID) }
            while !Task.isCancelled {
                guard let interval = self?.pollInterval(callID) else { return }
                try? await Task.sleep(for: .seconds(interval))
                guard !Task.isCancelled else { return }
                await self?.read(callID)
            }
        }
    }

    private func pollInterval(_ callID: String) -> TimeInterval? {
        guard let call, call.callID == callID, !call.phase.isOver else { return nil }
        return call.isRinging && !call.answered ? Self.ringingPoll : Self.answeredPoll
    }

    private func read(_ callID: String) async {
        do {
            apply(try await api.teamCall(id: callID))
        } catch APIError.unauthorized {
            endCall(callID, .failed)
        } catch APIError.server(let status, _) where status == 404 {
            // Not this member's call — a ring for whoever held this phone's
            // address before, or a call that no longer exists.
            endCall(callID, .failed)
        } catch {
            // A blip. The next read, or the ring's deadline, settles it.
        }
    }

    /// The server's word on the call, from a read, a realtime nudge, the
    /// call just placed or an answer refused.
    private func apply(_ fresh: TeamCall) {
        guard var call, call.callID == fresh.id, !call.phase.isOver else { return }
        switch call.direction {
        case .outgoing:
            if fresh.state.isAnswered {
                guard !call.answered else { return }
                call.answered = true
                self.call = call
                ringTimer?.cancel()
                syncRingback()
                Task { await join(fresh.id) }
            } else if let end = TeamCallEnd.resolve(fresh, deviceID: deviceID) {
                endCall(fresh.id, end)
            } else if call.phase == .calling, fresh.rangAt != nil {
                // A phone of the colleague's says it rings: only now
                // "Ringing…", and the ringback.
                self.call?.phase = .ringing
                syncRingback()
            }
        case .incoming:
            if call.answered || call.phase != .ringing {
                // Answered here, or the answer is on its way: only the end
                // of the call matters now.
                guard fresh.state.isOver else { return }
                endCall(fresh.id, TeamCallEnd.resolve(fresh, deviceID: deviceID) ?? .remoteEnded)
            } else if let end = TeamCallEnd.resolve(fresh, deviceID: deviceID) {
                endCall(fresh.id, end)
            }
        }
    }

    /// Stops the ring at its deadline when the server's word has not come.
    ///
    /// On the phone that rings, one ring after it began (`TeamCallTiming.deadline`),
    /// and without a word to the server: its ticker is turning the call
    /// `missed`. On the caller's, a little after (`callerGrace`), and with a
    /// hang-up: the server, not this phone, knows whether the colleague
    /// answered at the last moment, and a hang-up ends either call — an
    /// answered one for both, one still ringing as a cancel, one already
    /// missed not at all.
    private func ringUntil(_ deadline: Date, uuid: UUID) {
        ringTimer?.cancel()
        ringTimer = Task { [weak self] in
            try? await Task.sleep(for: .seconds(max(0, deadline.timeIntervalSinceNow)))
            guard !Task.isCancelled, let self, let call = self.call, call.uuid == uuid,
                  !call.answered, call.isRinging
            else { return }
            let calling = call.direction == .outgoing
            self.finish(uuid, calling ? .noAnswer : .missed, tellServer: calling, reportToCallKit: true)
        }
    }

    /// Realtime, while the app is open: a change to a call on the member's
    /// own channel reads it at once rather than at the next poll.
    private func listenForSignals() {
        signals = Task { [weak self] in
            for await signal in SyncCoordinator.shared.teamCallSignals() {
                guard let self else { return }
                guard let call = self.call, call.callID == signal.callID, !call.phase.isOver else { continue }
                await self.read(signal.callID)
            }
        }
    }

    // MARK: - Answering

    /// CallKit's answer — from the lock screen, its banner, or the call
    /// screen's Answer. The server decides who won: the action is fulfilled
    /// when this phone did, failed when another phone did or the call ended.
    fileprivate func perform(answer action: CXAnswerCallAction) {
        guard var call, call.uuid == action.callUUID, call.direction == .incoming,
              call.phase == .ringing, let callID = call.callID
        else {
            action.fail()
            return
        }
        call.phase = .connecting
        self.call = call
        ringTimer?.cancel()
        TeamCallAudio.configure(video: call.channel == .video)
        pendingAnswer = action
        let uuid = call.uuid
        let deviceID = self.deviceID
        let answering = Task { [api] () async -> TeamCallAcceptance? in
            try? await api.acceptTeamCall(id: callID, deviceID: deviceID)
        }
        self.answering = answering
        Task { await accepted(answering, callID: callID, uuid: uuid) }
    }

    /// The server's answer to this phone's, while the call is still on here.
    /// One that ended here meanwhile has had the server seen to by `finish`.
    private func accepted(_ answering: Task<TeamCallAcceptance?, Never>, callID: String, uuid: UUID) async {
        let answer = await answering.value
        guard let call, call.uuid == uuid, !call.phase.isOver else { return }
        guard let answer else {
            // No answer back: whether it landed is not known. The call
            // fails here, and `finish` asks the server whose it is before
            // hanging up (`TeamCallNotice.afterTheAnswer`).
            finish(uuid, .failed, tellServer: true, reportToCallKit: true)
            return
        }
        guard answer.isWon(by: deviceID) else {
            let end = answer.call.flatMap { TeamCallEnd.resolve($0, deviceID: deviceID) } ?? .failed
            finish(uuid, end, tellServer: false, reportToCallKit: true)
            return
        }
        self.answering = nil
        settleAnswer(won: true)
        self.call?.answered = true
        await join(callID)
    }

    private func settleAnswer(won: Bool) {
        if won { pendingAnswer?.fulfill() } else { pendingAnswer?.fail() }
        pendingAnswer = nil
    }

    // MARK: - The room

    /// Both sides, once the call is answered: this member's token, then the
    /// room, then the microphone and the camera. Live when the colleague is
    /// in the room too.
    private func join(_ callID: String) async {
        guard var call, call.callID == callID, !call.phase.isOver else { return }
        let uuid = call.uuid
        if call.phase != .connecting {
            call.phase = .connecting
            self.call = call
        }
        startJoinTimer(uuid)
        do {
            let credentials = try await api.teamCallToken(id: callID)
            guard isCurrent(uuid) else { return }
            self.call?.relayWarning = credentials.warnings?.contains("turn_missing") == true
            // RESPOK never joins a room on a WebYar server, whatever its own names (`AppBrand`).
            guard let url = credentials.signallingURL, AppBrand.accepts(url) else {
                finish(uuid, .failed, tellServer: true, reportToCallKit: true)
                return
            }
            let room = TeamCallRoom()
            room.onPresenceChanged = { [weak self] present in self?.presenceChanged(present, uuid: uuid) }
            room.onDisconnected = { [weak self] in self?.roomDropped(uuid) }
            room.onTracksChanged = { [weak self] in self?.syncTracks() }
            self.room = room
            try await room.connect(url: url, credentials: credentials)
            guard isCurrent(uuid), room.isConnected else { return }

            // Best effort, as a visitor call's: what will not start degrades
            // the call rather than dropping it.
            let muted = self.call?.isMuted ?? false
            if !(await room.setMicrophone(enabled: !muted)) { microphoneRefused(uuid) }
            if call.channel == .video, self.call?.isCameraOn == true, !(await room.setCamera(enabled: true)) {
                self.call?.isCameraOn = false
                if self.call?.degraded == nil { self.call?.degraded = .noCamera }
            }
            guard isCurrent(uuid) else { return }
            syncTracks()
            if room.remotePresent { goLive(uuid) }
        } catch {
            guard isCurrent(uuid) else { return }
            finish(uuid, .failed, tellServer: true, reportToCallKit: true)
        }
    }

    private func isCurrent(_ uuid: UUID) -> Bool {
        guard let call else { return false }
        return call.uuid == uuid && !call.phase.isOver
    }

    private func startJoinTimer(_ uuid: UUID) {
        joinTimer?.cancel()
        joinTimer = Task { [weak self] in
            try? await Task.sleep(for: .seconds(Self.joinTimeout))
            guard !Task.isCancelled, let self, let call = self.call, call.uuid == uuid, call.phase == .connecting else { return }
            self.finish(uuid, .failed, tellServer: true, reportToCallKit: true)
        }
    }

    private func goLive(_ uuid: UUID) {
        guard var call, call.uuid == uuid, call.phase == .connecting else { return }
        let now = Date()
        call.phase = .live(since: now)
        self.call = call
        joinTimer?.cancel()
        if call.direction == .outgoing {
            callKit.provider.reportOutgoingCall(with: uuid, connectedAt: now)
        }
        // Answered: a voice call goes to the earpiece, as it always did,
        // unless the member chose the speaker while it rang.
        if call.channel == .audio, !call.speakerChosen {
            self.call?.isSpeakerOn = false
        }
        applyRoute()
    }

    private func presenceChanged(_ present: Bool, uuid: UUID) {
        guard let call, call.uuid == uuid else { return }
        if present {
            goLive(uuid)
        } else if call.isLive {
            // The colleague left the room: the call is over for both, and
            // the server is told in case the room's webhook has not yet.
            finish(uuid, .remoteEnded, tellServer: true, reportToCallKit: true)
        }
    }

    /// The room dropped under the call. Before the two met it is a join that
    /// never landed; after, the call ending.
    private func roomDropped(_ uuid: UUID) {
        guard let call, call.uuid == uuid, !call.phase.isOver else { return }
        finish(uuid, call.isLive ? .remoteEnded : .failed, tellServer: true, reportToCallKit: true)
    }

    private func syncTracks() {
        remoteVideo = room?.remoteVideo
        localVideo = room?.localVideo
    }

    // MARK: - CallKit's other actions

    /// CallKit has placed the call: the session gets its category before
    /// CallKit activates it, and the system's call UI learns the colleague's
    /// name.
    fileprivate func perform(start action: CXStartCallAction) {
        guard var call, call.uuid == action.callUUID, call.direction == .outgoing,
              !call.phase.isOver, let callID = call.callID
        else {
            action.fail()
            return
        }
        call.knownToCallKit = true
        self.call = call
        TeamCallAudio.configure(video: call.channel == .video)
        callKit.provider.reportOutgoingCall(with: call.uuid, startedConnectingAt: Date())
        callKit.provider.reportCall(
            with: call.uuid,
            updated: Self.update(callID: callID, name: call.peerName(Self.language), video: call.channel == .video)
        )
        action.fulfill()
    }

    /// End, Decline or Cancel — CallKit's buttons and the call screen's.
    fileprivate func perform(end action: CXEndCallAction) {
        if let call, call.uuid == action.callUUID {
            finish(call.uuid, Self.endedHere(call), tellServer: true, reportToCallKit: false)
        }
        action.fulfill()
    }

    fileprivate func perform(mute action: CXSetMutedCallAction) {
        guard call?.uuid == action.callUUID else {
            action.fail()
            return
        }
        setMuted(action.isMuted)
        action.fulfill()
    }

    /// CallKit gave up waiting for an action (an answer the server took too
    /// long over): the call cannot go on as CallKit sees it.
    fileprivate func timedOut(_ action: CXAction) {
        guard let call, !call.phase.isOver else { return }
        if action is CXAnswerCallAction { pendingAnswer = nil }
        finish(call.uuid, .failed, tellServer: true, reportToCallKit: true)
    }

    /// CallKit dropped every call it had (the system's own reset).
    fileprivate func providerReset() {
        pendingAnswer = nil
        guard let call, !call.phase.isOver else { return }
        finish(call.uuid, .failed, tellServer: true, reportToCallKit: false)
    }

    /// CallKit activated the session: LiveKit's engine may run now.
    fileprivate func audioActivated() {
        guard holdsAudio else { return }
        audioActive = true
        // A session (re)activated has no override of ours on it.
        appliedSpeaker = nil
        externalAudio = TeamCallAudio.routeIsExternal
        defer { syncRingback() }
        do {
            try TeamCallAudio.activated()
        } catch {
            if let uuid = call?.uuid { microphoneRefused(uuid) }
        }
        applyRoute()
    }

    /// CallKit deactivated it: mid-call, the engine waits for it back; after
    /// the call, the session goes back to LiveKit for visitor calls.
    fileprivate func audioDeactivated() {
        audioActive = false
        syncRingback()
        if holdsAudio {
            TeamCallAudio.deactivated()
        } else {
            TeamCallAudio.handBack()
        }
    }

    /// What this phone's own End means on the call screen: a decline while
    /// ringing here, a cancel while the colleague's phones ring, a hang-up
    /// after. What the server is sent is `TeamCallNotice`'s to say.
    private static func endedHere(_ call: ActiveTeamCall) -> TeamCallEnd {
        call.direction == .outgoing && !call.answered ? .cancelled : .hungUp
    }

    // MARK: - The call screen's controls

    /// Answer, from the call screen. Through CallKit, which then performs it.
    func answer() {
        guard let call, call.direction == .incoming, call.phase == .ringing else { return }
        let uuid = call.uuid
        callKit.controller.request(CXTransaction(action: CXAnswerCallAction(call: uuid))) { @Sendable error in
            guard error != nil else { return }
            Task { @MainActor in
                CallManager.shared.finish(uuid, .failed, tellServer: true, reportToCallKit: true)
            }
        }
    }

    /// End, Decline or Cancel, from the call screen.
    ///
    /// Through CallKit when it has the call; directly while an outgoing call
    /// is still being placed, which CallKit has not heard of yet.
    func end() {
        guard let call, !call.phase.isOver else { return }
        guard call.knownToCallKit else {
            finish(call.uuid, Self.endedHere(call), tellServer: true, reportToCallKit: false)
            return
        }
        let uuid = call.uuid
        callKit.controller.request(CXTransaction(action: CXEndCallAction(call: uuid))) { @Sendable error in
            guard error != nil else { return }
            // CallKit no longer has it: ended here all the same.
            Task { @MainActor in
                let manager = CallManager.shared
                guard let call = manager.call, call.uuid == uuid else { return }
                manager.finish(uuid, CallManager.endedHere(call), tellServer: true, reportToCallKit: false)
            }
        }
    }

    /// Mute and unmute, through CallKit so its own button agrees.
    func toggleMute() {
        guard let call, !call.phase.isOver else { return }
        let muted = !call.isMuted
        guard call.knownToCallKit else {
            setMuted(muted)
            return
        }
        callKit.controller.request(CXTransaction(action: CXSetMutedCallAction(call: call.uuid, muted: muted))) { @Sendable error in
            guard error != nil else { return }
            Task { @MainActor in CallManager.shared.setMuted(muted) }
        }
    }

    /// The latest mute and camera presses: a late answer from the room for an
    /// earlier press (on, off, on in quick succession) changes nothing.
    @ObservationIgnored private var micPress = 0
    @ObservationIgnored private var cameraPress = 0

    /// A microphone that would not start is shown muted, never live and
    /// silent; one that did takes its warning with it. Before the room is
    /// joined only the choice is kept: `join` applies it.
    private func setMuted(_ muted: Bool) {
        call?.isMuted = muted
        micPress += 1
        let press = micPress
        guard let uuid = call?.uuid, let room, room.isJoined else { return }
        Task {
            let started = await room.setMicrophone(enabled: !muted)
            guard !muted, press == micPress, isCurrent(uuid) else { return }
            if !started {
                microphoneRefused(uuid)
            } else if call?.degraded == .noMicrophone {
                call?.degraded = nil
            }
        }
    }

    /// The microphone did not start: the call is muted, and says why. CallKit
    /// is told too, so that its button agrees and the next Unmute is a change
    /// to it.
    private func microphoneRefused(_ uuid: UUID) {
        guard isCurrent(uuid), let call else { return }
        self.call?.degraded = .noMicrophone
        guard !call.isMuted else { return }
        self.call?.isMuted = true
        guard call.knownToCallKit else { return }
        callKit.controller.request(CXTransaction(action: CXSetMutedCallAction(call: uuid, muted: true))) { @Sendable _ in }
    }

    /// Earpiece or loudspeaker, for a voice call.
    func toggleSpeaker() {
        guard let call, call.channel == .audio, !call.phase.isOver else { return }
        self.call?.isSpeakerOn = !call.isSpeakerOn
        self.call?.speakerChosen = true
        applyRoute()
    }

    /// The camera on and off, for a video call: answered with it off is a
    /// video call all the same. What did not start is shown as off, as the
    /// microphone is.
    func toggleCamera() {
        guard let call, call.channel == .video, !call.phase.isOver else { return }
        let on = !call.isCameraOn
        self.call?.isCameraOn = on
        cameraPress += 1
        let press = cameraPress
        guard let room, room.isJoined else { return }
        Task {
            let started = await room.setCamera(enabled: on)
            guard isCurrent(call.uuid) else { return }
            syncTracks()
            guard on, press == cameraPress else { return }
            if !started {
                self.call?.isCameraOn = false
                if self.call?.degraded == nil { self.call?.degraded = .noCamera }
            } else if self.call?.degraded == .noCamera {
                self.call?.degraded = nil
            }
        }
    }

    func switchCamera() {
        guard let call, call.channel == .video, call.isCameraOn, let room else { return }
        Task {
            await room.switchCamera()
            self.syncTracks()
        }
    }

    /// Done, on an ended call.
    func dismiss() {
        guard let call, call.phase.isOver else { return }
        clearEnded()
    }

    /// The speaker and the proximity sensor follow the call: a voice call on
    /// the earpiece turns the screen off at the ear; on the loudspeaker, or
    /// on a video call, it stays on.
    ///
    /// A voice call ringing out (the ringback) is heard on the loudspeaker
    /// while the phone is away from the ear and on the earpiece at it, the
    /// proximity sensor deciding, until the member uses the Speaker control.
    /// Only the output port moves (`overrideOutputAudioPort`), which CallKit
    /// leaves to the app; the session's category and mode stay as set.
    fileprivate func applyRoute() {
        guard var call, !call.phase.isOver else { return }
        let ringingOut = call.direction == .outgoing && call.isRinging && !call.answered
        // A headset, AirPods or a car keeps the sound: nothing is switched
        // to the phone's loudspeaker by itself then. Read from the route
        // while it is ours unforced; kept from then while the loudspeaker is.
        if appliedSpeaker == false { externalAudio = TeamCallAudio.routeIsExternal }
        let external = externalAudio
        let automatic = call.channel == .audio && ringingOut && !call.speakerChosen
        if call.channel == .audio {
            if automatic {
                let atEar = UIDevice.current.isProximityMonitoringEnabled && UIDevice.current.proximityState
                let speaker = !external && !atEar
                if call.isSpeakerOn != speaker {
                    call.isSpeakerOn = speaker
                    self.call = call
                }
            }
            setSpeaker(call.isSpeakerOn)
        }
        // The ringback's level follows where the sound really goes: full on
        // the loudspeaker, soft at the ear or in a headset.
        ringback.setLoud(TeamCallAudio.playsOnLoudspeaker)
        // The screen goes dark at the ear whenever a voice call is not on the
        // loudspeaker, or while the ringback still follows the phone.
        let sensing = call.channel == .audio && (!call.isSpeakerOn || (automatic && !external))
        if UIDevice.current.isProximityMonitoringEnabled != sensing {
            UIDevice.current.isProximityMonitoringEnabled = sensing
        }
    }

    /// A headset, AirPods or a car came or went: an automatic loudspeaker
    /// gives way to a device that arrived (the override would keep the sound
    /// on the phone), and the route is decided again.
    fileprivate func audioRouteChanged(_ reason: AVAudioSession.RouteChangeReason?) {
        guard let call, !call.phase.isOver else { return }
        switch reason {
        case .override?:
            // Ours, or the system's: CallKit's own Speaker button (the lock
            // screen's call screen) changes the route the same way. Ours set
            // `appliedSpeaker` first, so a route that disagrees is the
            // member's choice made there: the app follows it.
            let actual = TeamCallAudio.playsOnLoudspeaker
            if call.channel == .audio, let applied = appliedSpeaker, applied != actual {
                self.call?.isSpeakerOn = actual
                self.call?.speakerChosen = true
                appliedSpeaker = actual
            }
            applyRoute()
        case .newDeviceAvailable?:
            // A headset, AirPods or a car arrived: it takes the sound, as in
            // the Phone app, even over a loudspeaker the member chose.
            if call.channel == .audio, call.isSpeakerOn {
                self.call?.isSpeakerOn = false
                setSpeaker(false)
            }
            externalAudio = TeamCallAudio.routeIsExternal
            applyRoute()
        case .categoryChange?, .routeConfigurationChange?:
            // These drop the override without a new device: set it again.
            if appliedSpeaker != true { externalAudio = TeamCallAudio.routeIsExternal }
            appliedSpeaker = nil
            applyRoute()
        default:
            // A device left, or anything else: read the route again.
            if appliedSpeaker != true { externalAudio = TeamCallAudio.routeIsExternal }
            applyRoute()
        }
    }

    /// Sets the loudspeaker override when it changes — and not at all when
    /// the route already is what is asked, so a re-apply never posts a change.
    private func setSpeaker(_ speaker: Bool) {
        guard appliedSpeaker != speaker else { return }
        appliedSpeaker = speaker
        guard TeamCallAudio.playsOnLoudspeaker != speaker else { return }
        TeamCallAudio.route(toSpeaker: speaker)
    }

    // MARK: - Signing out

    /// The session ended on this phone (signed out, expired, the account
    /// deleted). A call cannot outlive it: it ends here, and the room's
    /// webhook ends it for the colleague.
    func sessionEnded() {
        guard let call else { return }
        if !call.phase.isOver {
            finish(call.uuid, .failed, tellServer: false, reportToCallKit: true)
        }
        clearEnded()
    }

    // MARK: - Ending

    /// Signing out with a colleague call on (reachable once it is
    /// minimised): the call ends here and the server is told — and awaited,
    /// while the session that may tell it still exists — so the colleague's
    /// phones stop ringing, or the colleague is not left in an empty room.
    /// Bounded: sign-out never waits on it for more than a few seconds.
    ///
    /// Covers the moments a plain end cannot: a call still being placed (no
    /// call id yet — the placement is awaited, and the ring it made hung up)
    /// and this phone's answer still on its way (not awaited past a moment;
    /// the server is asked whose the call is instead). The requests run in
    /// tasks of their own, never cancelled, so none is cut short by the cap.
    func endForSignOut() async {
        guard let call, !call.phase.isOver else { return }
        let notice = TeamCallNotice.leaving(call)
        let knownID = call.callID
        let answering = self.answering
        let placing = knownID == nil ? self.placing : nil
        if placing != nil { placementHandedOff = call.uuid }
        finish(call.uuid, Self.endedHere(call), tellServer: false, reportToCallKit: true)
        let api = self.api, deviceID = self.deviceID
        let deadline = Date().addingTimeInterval(5)
        await SignOutRace.first(by: deadline) {
            var callID = knownID
            if callID == nil, let placing {
                callID = try? await placing.value.get().id
            }
            guard let callID else { return }
            switch notice {
            case .afterTheAnswer:
                // The answer for at most half the time left; else the
                // server's word on whose the call is.
                let answer = await SignOutRace.value(by: Date().addingTimeInterval(max(0, deadline.timeIntervalSinceNow) / 2)) {
                    await answering?.value
                }
                let won: Bool
                if let answer = answer ?? nil {
                    won = answer.isWon(by: deviceID)
                } else {
                    won = (try? await api.teamCall(id: callID))?.isAnswered(on: deviceID) == true
                }
                guard won else { return }
                await Self.notify(.hangUp, callID: callID, answering: nil, api: api, deviceID: deviceID)
            case .hangUp, .decline:
                await Self.notify(notice, callID: callID, answering: nil, api: api, deviceID: deviceID)
            }
        }
    }

    /// The call `callID` names ended as the server said — so the server is
    /// not told again.
    private func endCall(_ callID: String, _ end: TeamCallEnd) {
        guard let call, call.callID == callID else { return }
        finish(call.uuid, end, tellServer: false, reportToCallKit: true)
    }

    /// The single way a call ends on this phone.
    ///
    /// `tellServer` when the end is this phone's news — its own End, a room
    /// that dropped, a failure — and not when the server is where it came
    /// from. `reportToCallKit` unless CallKit is the one ending it (its end
    /// action) or never had it.
    private func finish(_ uuid: UUID, _ end: TeamCallEnd, tellServer: Bool, reportToCallKit: Bool) {
        guard var call, call.uuid == uuid, !call.phase.isOver else { return }
        let wasRingingHere = call.direction == .incoming && call.phase == .ringing
        let notice = TeamCallNotice.leaving(call)
        call.phase = .ended(end)
        self.call = call
        stopTimers()
        settleAnswer(won: false)
        let answering = self.answering
        self.answering = nil

        if tellServer, let callID = call.callID {
            tell(notice, callID: callID, answering: answering)
        }
        if reportToCallKit, call.knownToCallKit {
            callKit.provider.reportCall(with: uuid, endedAt: nil, reason: end.callKitReason)
        }
        teardown()

        // One end signal, never two (owner, 2026-11-05):
        // - a ring declined here has nothing to say;
        // - a ring that ended unanswered here (missed, or the caller gave
        //   up) is said by the server's missed-call notification, so the call
        //   screen goes at once rather than showing its own outcome under it;
        // - with the app not in front, CallKit's own screen said it (a call
        //   answered on the lock screen shows CallKit's "Call ended"), so the
        //   app does not show its end screen again when it is opened.
        // Anything else lingers a moment so the outcome can be read. The
        // first two are `TeamCallEnd.closesRingAtOnce`, Android's rule too.
        #if BRAND_RESPOK
        let closesAtOnce = wasRingingHere && end.closesRingAtOnce
        #else
        // WebYar's also goes at once when End was pressed on this phone:
        // whoever hung up does not need to be told that they did.
        let closesAtOnce = (wasRingingHere && end.closesRingAtOnce) || end == .hungUp || (tellServer && end == .cancelled)
        #endif
        let notInFront = UIApplication.shared.applicationState != .active
        if closesAtOnce || notInFront {
            self.call = nil
        } else {
            clearTimer = Task { [weak self] in
                try? await Task.sleep(for: .seconds(Self.endedLinger))
                guard !Task.isCancelled, let self, self.call?.uuid == uuid else { return }
                self.call = nil
            }
        }
    }

    /// Tells the server the call ended here, with iOS's leave to finish
    /// saying it. CallKit's call is gone by the time the request is on its
    /// way — `perform(end:)` fulfils the end action straight after `finish`
    /// — and an app a VoIP push launched in the background has nothing else
    /// keeping it running: suspended first, a Decline on the lock screen
    /// would leave the colleague ringing out to "No answer", and a missed
    /// call behind for a call that was declined.
    ///
    /// `answering` is this phone's answer, for `.afterTheAnswer`: awaited,
    /// and when it did not come back, the server is asked instead.
    private func tell(_ notice: TeamCallNotice, callID: String, answering: Task<TeamCallAcceptance?, Never>?) {
        let deviceID = self.deviceID
        BackgroundGrace.run("Colleague call end") { [api] in
            await Self.notify(notice, callID: callID, answering: answering, api: api, deviceID: deviceID)
        }
    }

    /// The request `notice` names — the one place a call's end reaches the
    /// server (`tell`, `endForSignOut`).
    nonisolated private static func notify(
        _ notice: TeamCallNotice,
        callID: String,
        answering: Task<TeamCallAcceptance?, Never>?,
        api: any WebyarAPI,
        deviceID: String
    ) async {
        switch notice {
        case .hangUp:
            try? await api.hangUpTeamCall(id: callID)
        case .decline:
            try? await api.declineTeamCall(id: callID)
        case .afterTheAnswer:
            let won: Bool
            if let answer = await answering?.value {
                won = answer.isWon(by: deviceID)
            } else {
                won = (try? await api.teamCall(id: callID))?.isAnswered(on: deviceID) == true
            }
            guard won else { return }
            try? await api.hangUpTeamCall(id: callID)
        }
    }

    /// The ringback plays while the caller's phone shows "Ringing…" — the
    /// colleague's phone rings, nobody answered yet — and CallKit has given
    /// the call its audio. Called wherever one of those changes.
    private func syncRingback() {
        guard let call, call.direction == .outgoing, call.phase == .ringing, !call.answered, audioActive else {
            ringback.stop()
            return
        }
        ringback.start()
        applyRoute()
    }

    private func stopTimers() {
        watcher?.cancel()
        ringTimer?.cancel()
        joinTimer?.cancel()
        watcher = nil
        ringTimer = nil
        joinTimer = nil
    }

    /// An ended call still on screen goes, for the next one or for Done.
    private func clearEnded() {
        clearTimer?.cancel()
        clearTimer = nil
        if call?.phase.isOver == true { call = nil }
    }

    /// The audio is the call's from the ring (or the tap) on: voice notes
    /// stop, and LiveKit leaves the session to CallKit.
    private func takeAudio() {
        CallAudioFocus.shared.callBegan()
        TeamCallAudio.handToCallKit()
    }

    /// The room goes, the pictures with it, and the audio is given back —
    /// to voice notes at once, to LiveKit once the room has disconnected,
    /// unless a ring that arrived meanwhile has taken it.
    ///
    /// Leaving the room is given iOS's leave to finish too (`tell`): a room
    /// left half-way would keep the colleague listening to silence until
    /// LiveKit noticed this phone had gone.
    private func teardown() {
        // The loudspeaker override goes before CallKit deactivates the
        // session: a visitor call or a voice note after it must not inherit
        // it (it also forces the built-in microphone over a headset's).
        TeamCallAudio.route(toSpeaker: false)
        appliedSpeaker = nil
        ringback.stop()
        audioActive = false
        if let owner = call?.uuid.uuidString {
            CallPictureInPicture.shared.end(owner: owner)
        }
        let leaving = room
        room = nil
        remoteVideo = nil
        localVideo = nil
        UIDevice.current.isProximityMonitoringEnabled = false
        CallAudioFocus.shared.callEnded()
        BackgroundGrace.run("Colleague call room") {
            await leaving?.disconnect()
            guard !self.holdsAudio else { return }
            TeamCallAudio.handBack()
        }
    }
}

/// A little of iOS's time to finish what a call's end has started, after
/// the call that kept the app running is gone (`beginBackgroundTask`).
///
/// Begun at once, where the work is started — not inside it, which may only
/// run after the app was suspended — and ended when the work is done, or when
/// iOS says the time is up, whichever comes first. Main-actor, as UIKit's
/// background tasks are; the expiry handler asserts it rather than relying
/// on how a given SDK annotates it.
@MainActor
private final class BackgroundGrace {
    private var id: UIBackgroundTaskIdentifier = .invalid

    static func run(_ name: String, _ work: @escaping @MainActor @Sendable () async -> Void) {
        let grace = BackgroundGrace()
        grace.id = UIApplication.shared.beginBackgroundTask(withName: name) {
            MainActor.assumeIsolated { grace.end() }
        }
        Task { @MainActor in
            await work()
            grace.end()
        }
    }

    private func end() {
        guard id != .invalid else { return }
        UIApplication.shared.endBackgroundTask(id)
        id = .invalid
    }
}

extension TeamCallEnd {
    /// What CallKit is told when the call ends anywhere but at its own end
    /// action (which needs no report).
    var callKitReason: CXCallEndedReason {
        switch self {
        case .remoteEnded, .declined, .cancelled, .hungUp: .remoteEnded
        case .noAnswer, .missed: .unanswered
        case .answeredElsewhere: .answeredElsewhere
        case .declinedElsewhere: .declinedElsewhere
        case .busy, .notInPlan, .limitReached, .failed: .failed
        }
    }
}

/// CallKit's provider and controller, and its delegate, which hands every
/// action to `CallManager`.
///
/// Its own object rather than the manager's conformance: the delegate has to
/// be an `NSObject`, and the manager is `@Observable`. Main-actor, with the
/// delegate's queue left nil — which is the main queue — and the conformance
/// `@preconcurrency`, as `AppDelegate`'s are: CallKit predates Swift
/// concurrency and does not say where it calls, and this is where it does.
@MainActor
final class CallKitBridge: NSObject, @preconcurrency CXProviderDelegate {
    let provider: CXProvider
    let controller = CXCallController()
    weak var manager: CallManager?

    init(configuration: CXProviderConfiguration) {
        provider = CXProvider(configuration: configuration)
        super.init()
        provider.setDelegate(self, queue: nil)
    }

    func providerDidReset(_ provider: CXProvider) {
        manager?.providerReset()
    }

    func provider(_ provider: CXProvider, perform action: CXStartCallAction) {
        guard let manager else { return action.fail() }
        manager.perform(start: action)
    }

    func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
        guard let manager else { return action.fail() }
        manager.perform(answer: action)
    }

    func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        guard let manager else { return action.fulfill() }
        manager.perform(end: action)
    }

    func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
        guard let manager else { return action.fail() }
        manager.perform(mute: action)
    }

    func provider(_ provider: CXProvider, timedOutPerforming action: CXAction) {
        manager?.timedOut(action)
    }

    func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
        manager?.audioActivated()
    }

    func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
        manager?.audioDeactivated()
    }
}

/// Waiting on requests no longer than it may, without cancelling them: each
/// runs in a task of its own, and only the waiting stops. Sign-out's, and a
/// visitor call's invitation being taken back (`CallSession.takeBack`).
enum SignOutRace {
    /// Runs `work` and returns when it finishes or at `deadline`, whichever
    /// is first.
    static func first(by deadline: Date, _ work: @escaping @Sendable () async -> Void) async {
        _ = await value(by: deadline) { await work(); return true }
    }

    /// `work`'s value, or nil at `deadline`.
    static func value<T: Sendable>(by deadline: Date, _ work: @escaping @Sendable () async -> T) async -> T? {
        let once = Once<T?>()
        return await withCheckedContinuation { (continuation: CheckedContinuation<T?, Never>) in
            once.set(continuation)
            Task { once.resume(await work()) }
            Task {
                try? await Task.sleep(for: .seconds(max(0, deadline.timeIntervalSinceNow)))
                once.resume(nil)
            }
        }
    }

    /// A continuation resumed once, by whichever side comes first.
    private final class Once<T: Sendable>: @unchecked Sendable {
        private let lock = NSLock()
        private var continuation: CheckedContinuation<T, Never>?
        private var done = false

        func set(_ continuation: CheckedContinuation<T, Never>) {
            lock.lock()
            defer { lock.unlock() }
            self.continuation = continuation
        }

        func resume(_ value: T) {
            lock.lock()
            guard !done, let continuation else {
                lock.unlock()
                return
            }
            done = true
            self.continuation = nil
            lock.unlock()
            continuation.resume(returning: value)
        }
    }
}

#if DEBUG
extension CallManager {
    /// A colleague's call drawn for a screenshot (`SampleRoute`): nobody is
    /// rung, and neither CallKit nor the server hears of it.
    func showSample(incoming: Bool) {
        call = ActiveTeamCall(
            uuid: UUID(), direction: incoming ? .incoming : .outgoing, channel: incoming ? .video : .audio,
            peerProfileName: "سارا محمدی", peerAvatarURL: nil, phase: .ringing,
            knownToCallKit: false, isSpeakerOn: false, isCameraOn: incoming
        )
    }
}
#endif
