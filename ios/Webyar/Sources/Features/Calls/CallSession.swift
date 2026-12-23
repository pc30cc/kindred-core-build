import Foundation
import AVFoundation
import Observation
import LiveKit

/// Where a call is in its life.
///
/// One value rather than a set of booleans, for the same reason `LoadState`
/// exists: it makes "connecting and also ended" unrepresentable, and every
/// one of those combinations is a bug somebody would otherwise have to find.
enum CallPhase: Equatable, Sendable {
    /// The invitation is out; the visitor has not answered.
    case waiting
    /// They answered; we are joining the room, or waiting in it for them.
    case connecting
    /// Both sides are in.
    case connected
    /// Over, for the stated reason.
    case ended(CallOutcome)

    var isLive: Bool {
        switch self {
        case .waiting, .connecting, .connected: true
        case .ended: false
        }
    }
}

/// A call that connected, but not with everything it was supposed to carry.
///
/// Worth its own type rather than a boolean: an operator who cannot be heard
/// and an operator who cannot be seen have different problems, and telling
/// them "something went wrong" helps with neither.
enum CallDegradation: Equatable, Sendable {
    /// The microphone would not start — permission, or another app holding it.
    case noMicrophone
    /// The camera would not start. The call carries on as audio.
    case noCamera

    func title(_ language: Language) -> String {
        switch self {
        case .noMicrophone: Str.callNoMicrophone(language)
        case .noCamera: Str.callNoCamera(language)
        }
    }
}

/// How a call finished. Each of these reads differently to an operator, and
/// telling them apart is most of what makes the screen feel honest.
enum CallOutcome: Equatable, Sendable {
    /// The operator hung up.
    case hungUp
    /// The visitor hung up, or closed the page.
    case visitorLeft
    /// The visitor said no.
    case declined
    /// Nobody answered in time.
    case expired
    /// We never got into the room.
    case failed(String)
}

/// One call, from the invitation going out to the room closing.
///
/// The shape of this deliberately mirrors what the operator console does,
/// because the two have to agree: the same invitation is polled, the same
/// `POST /api/calls/:id/token` is minted, and the same LiveKit room is joined
/// with the same participant type. A phone that took a shortcut here would be
/// a phone whose calls behave subtly differently from the desktop's, and
/// nobody would be able to say how.
@MainActor
@Observable
final class CallSession {

    /// Followed by `VisitorCallScreens` from here, not from the screen, so the
    /// busy rule sees each change even while SwiftUI defers its updates in
    /// the background.
    private(set) var phase: CallPhase = .waiting {
        didSet { VisitorCallScreens.shared.changed(invitationID, phase: phase) }
    }
    /// The visitor, once they are actually in the room.
    private(set) var visitorPresent = false
    /// This side is in the room, with what it could publish.
    @ObservationIgnored private var hasJoined = false
    private(set) var isMuted = false
    private(set) var isCameraOn: Bool
    private(set) var isSpeakerOn = true
    /// When the two sides actually connected, which is what the timer counts
    /// from — not when the invitation was sent.
    private(set) var connectedAt: Date?
    /// Set when the server warned that TURN is unconfigured. Not fatal, but
    /// the first thing to look at when a call fails on a mobile network.
    private(set) var relayWarning = false
    /// Set when the call connected but something could not be published.
    private(set) var degraded: CallDegradation?

    let channel: CallChannel
    let contactName: String
    let contactAvatarURL: String?
    /// The visitor's device and country, so the face on the call screen obeys
    /// the same rule as every other picture of them in the app.
    let visitor: VisitorProfile?

    /// The room, once there is one. `nil` outside a connected call, which is
    /// also what releases the microphone.
    private(set) var room: Room?

    /// The two pictures, held here rather than read out of `Room` whenever a
    /// view happens to redraw.
    ///
    /// `Room` is a LiveKit object; SwiftUI does not observe it. A view that
    /// reaches into `room.remoteParticipants` therefore only ever sees what
    /// was true the last time something *else* invalidated it — so a visitor
    /// who switches their camera on a moment after answering stays invisible
    /// until, by luck, some unrelated state changes. Keeping the tracks in
    /// observed properties and updating them from the room's own events is
    /// what makes the picture arrive when it actually arrives.
    private(set) var remoteVideoTrack: VideoTrack?
    private(set) var localVideoTrack: VideoTrack?

    private let invitationID: String
    private let api: any WebyarAPI
    private var callSessionID: String?
    private var pollTask: Task<Void, Never>?
    @ObservationIgnored private var joinTimer: Task<Void, Never>?
    /// An accepted call whose visitor is not in the room by then: they closed
    /// the page, or their connection never got there. Longer than a colleague
    /// call's 30 s (`CallManager`), because the visitor's browser may still be
    /// loading the call and connecting through the relay.
    private static let joinTimeout: Duration = .seconds(45)
    /// End was pressed on an invitation still out, and the server is being
    /// asked what became of it (`takeBack`).
    @ObservationIgnored private var takingBack = false
    /// How long that answer is waited for.
    private static let takeBackWait: TimeInterval = 3
    private var roomDelegate: RoomObserver?
    /// Whether a colleague call holds this phone's audio. A visitor who
    /// answered while the app was suspended is never joined beside one: the
    /// two rooms would share LiveKit's engine, which CallKit owns for the
    /// colleague call (`CallManager.isOnCall`).
    private let colleagueCallOn: @MainActor () -> Bool

    init(
        invitation: CallInvitation,
        contactName: String,
        contactAvatarURL: String?,
        visitor: VisitorProfile? = nil,
        api: any WebyarAPI = Backend.current,
        colleagueCallOn: @escaping @MainActor () -> Bool = { CallManager.shared.isOnCall }
    ) {
        self.colleagueCallOn = colleagueCallOn
        self.invitationID = invitation.id
        self.channel = invitation.kind
        self.isCameraOn = invitation.kind == .video
        self.contactName = contactName
        self.contactAvatarURL = contactAvatarURL
        self.visitor = visitor
        self.api = api
    }

    // MARK: - Lifecycle

    /// Waits for the visitor, then joins.
    ///
    /// Polling rather than realtime on purpose: the app has no realtime
    /// transport yet, an invitation lives for five minutes, and a request
    /// every two seconds for at most that long is cheaper to build and to
    /// reason about than a socket that exists for this one screen.
    func start() {
        guard pollTask == nil else { return }
        pollTask = Task { [weak self] in
            await self?.waitForVisitor()
        }
    }

    /// Why a visitor call ended because a colleague call holds the audio:
    /// the operator is told in its own words (`CallOutcome.title`).
    nonisolated static let colleagueCallReason = "colleague_call"

    private func waitForVisitor() async {
        while !Task.isCancelled, phase == .waiting {
            // A colleague call on meanwhile: the offer is withdrawn before the
            // visitor can answer it (`finish` cancels the invitation while
            // there is no session yet).
            if callSessionID == nil, colleagueCallOn() {
                await finish(.failed(Self.colleagueCallReason))
                return
            }
            do {
                let invitation = try await api.invitation(id: invitationID)
                // End was pressed while this read was out: what the
                // invitation became is `takeBack`'s to act on.
                guard !Task.isCancelled else { return }
                if let sessionID = invitation.callSessionId, invitation.isJoined {
                    callSessionID = sessionID
                    // A colleague call started meanwhile (the app was asleep
                    // while the visitor answered): this call ends, failed,
                    // and the server is told — never a second room on the
                    // colleague call's audio.
                    guard !colleagueCallOn() else {
                        await finish(.failed(Self.colleagueCallReason))
                        return
                    }
                    await join(callSessionID: sessionID)
                    return
                }
                if invitation.isTerminal {
                    phase = .ended(invitation.status == "declined" ? .declined : .expired)
                    return
                }
            } catch APIError.unauthorized {
                // The session is gone, and no amount of polling brings it
                // back. Ending here rather than spinning for five minutes is
                // also what withdraws the offer while we still can.
                await finish(.failed("unauthorized"))
                return
            } catch APIError.server(let status, _) where status == 403 || status == 404 {
                // The invitation is not ours to see any more — withdrawn,
                // swept, or the workspace access revoked. That is an answer,
                // and the nearest one the operator knows is "nobody came".
                await finish(.expired)
                return
            } catch {
                // A single failed poll is a blip, not an answer. Only a
                // terminal invitation or the operator ends the wait.
            }
            try? await Task.sleep(for: .seconds(2))
        }
    }

    private func join(callSessionID: String) async {
        phase = .connecting
        startJoinTimer()
        do {
            let credentials = try await api.callToken(
                callSessionID: callSessionID,
                displayName: nil
            )
            // Every await in here is a moment the operator could hang up in.
            // `finish` has already told the server and torn down whatever room
            // existed then, so each step re-checks before going further —
            // otherwise a hang-up during "connecting" is followed a second
            // later by the microphone going live in a call nobody is on.
            guard phase == .connecting else { return }
            // The same, should a colleague call have begun while the token
            // was on its way.
            guard !colleagueCallOn() else {
                await finish(.failed(Self.colleagueCallReason))
                return
            }
            relayWarning = credentials.warnings?.contains("turn_missing") == true

            // RESPOK never joins a call on a WebYar server, whatever its own names (`AppBrand`).
            guard let url = credentials.signallingURL, AppBrand.accepts(url) else {
                await finish(.failed("no_server_url"))
                return
            }

            // No audio-session setup here: `AudioManager` inside the SDK owns
            // the session and configures `.playAndRecord` itself. Doing it by
            // hand is what made the engine tear down and rebuild mid-call.
            let room = Room()
            let observer = RoomObserver(session: self)
            room.add(delegate: observer)
            roomDelegate = observer
            self.room = room

            // `AudioManager` is the whole app's and keeps what the last call
            // chose: every call starts where its own button says it is.
            AudioManager.shared.isSpeakerOutputPreferred = isSpeakerOn

            try await room.connect(
                url: url,
                token: credentials.token,
                connectOptions: ConnectOptions(
                    iceServers: iceServers(from: credentials),
                    iceTransportPolicy: credentials.relayOnly ? .relay : .all
                ),
                // What the camera sends: `CallMediaBudget`, shared with
                // colleague calls, says why.
                roomOptions: RoomOptions(
                    defaultCameraCaptureOptions: CallMediaBudget.cameraCapture,
                    defaultVideoPublishOptions: CallMediaBudget.videoPublish,
                    adaptiveStream: true,
                    dynacast: true
                )
            )
            guard await stillJoining(room) else { return }

            // Publishing is best-effort, deliberately. A camera that will not
            // start — no camera at all on the simulator, permission refused,
            // another app holding it — is a reason to carry on without video,
            // not a reason to drop a call the visitor has already answered.
            // Before this, one throw here took the whole call down.
            do {
                try await room.localParticipant.setMicrophone(enabled: true)
            } catch {
                isMuted = true
                degraded = .noMicrophone
            }
            guard await stillJoining(room) else { return }

            if channel == .video {
                do {
                    try await room.localParticipant.setCamera(enabled: true)
                    CallCamera.allowWhileMultitasking(room.localParticipant)
                } catch {
                    isCameraOn = false
                    if degraded == nil { degraded = .noCamera }
                }
                guard await stillJoining(room) else { return }
            }

            // Connected only if the visitor is here too; otherwise the room
            // says when they come in, or the join timer ends the wait.
            hasJoined = true
            syncTracks()
            refreshVisitorPresence()
        } catch {
            // Only a failure to reach the room itself gets here now — unless
            // the call was ended while connecting, in which case the throw is
            // just the room being torn down under us and there is nothing to
            // report.
            guard phase == .connecting else { return }
            await finish(.failed(Self.describe(error)))
        }
    }

    private func startJoinTimer() {
        joinTimer?.cancel()
        joinTimer = Task { [weak self] in
            try? await Task.sleep(for: Self.joinTimeout)
            guard !Task.isCancelled, let self, self.phase == .connecting else { return }
            // In the room and nobody there: the visitor has gone. Not in it
            // yet: the join itself never landed. In a task of its own, since
            // `finish` cancels this one.
            let outcome: CallOutcome = self.hasJoined ? .visitorLeft : .failed("join_timeout")
            Task { await self.finish(outcome) }
        }
    }

    /// Both sides are in: the call is on, and its timer starts. Asked again
    /// whenever either half of that may have become true.
    private func goLive() {
        guard phase == .connecting, hasJoined, visitorPresent else { return }
        joinTimer?.cancel()
        phase = .connected
        connectedAt = Date()
    }

    /// Whether `room` is still the call being joined.
    ///
    /// When it is not — the operator hung up, or the call failed and was torn
    /// down while an await was in flight — this room is an orphan: `teardown`
    /// either never saw it or saw it before it had published anything. Taking
    /// the microphone and camera back down and disconnecting it here is what
    /// makes sure nothing is left live.
    private func stillJoining(_ room: Room) async -> Bool {
        if phase == .connecting, self.room === room { return true }
        _ = try? await room.localParticipant.setCamera(enabled: false)
        _ = try? await room.localParticipant.setMicrophone(enabled: false)
        await room.disconnect()
        return false
    }

    /// LiveKit errors stringify into a paragraph. The operator needs the one
    /// sentence, and the log keeps the rest.
    private static func describe(_ error: Error) -> String {
        if let error = error as? LiveKitError { return error.message ?? "\(error.type)" }
        return (error as NSError).localizedDescription
    }

    private func iceServers(from credentials: CallToken) -> [IceServer] {
        guard let turn = credentials.turn, let urls = turn.urls, !urls.isEmpty else { return [] }
        return [
            IceServer(
                urls: urls,
                username: turn.username ?? "",
                credential: turn.credential ?? ""
            ),
        ]
    }

    // MARK: - Controls

    /// The latest mute and camera presses: a late answer from the room for an
    /// earlier press (on, off, on in quick succession) changes nothing.
    @ObservationIgnored private var micPress = 0
    @ObservationIgnored private var cameraPress = 0

    /// A microphone that would not start is shown muted, never live and
    /// silent; one that did takes its warning with it.
    func toggleMute() {
        guard let room else { return }
        let next = !isMuted
        isMuted = next
        micPress += 1
        let press = micPress
        Task {
            do {
                try await room.localParticipant.setMicrophone(enabled: !next)
                guard !next, press == micPress else { return }
                if degraded == .noMicrophone { degraded = nil }
            } catch {
                guard !next, press == micPress, phase == .connected else { return }
                isMuted = true
                degraded = .noMicrophone
            }
        }
    }

    /// The camera, by the same rule.
    func toggleCamera() {
        guard let room, channel == .video else { return }
        let next = !isCameraOn
        isCameraOn = next
        cameraPress += 1
        let press = cameraPress
        Task {
            do {
                try await room.localParticipant.setCamera(enabled: next)
                guard next, press == cameraPress else { return }
                CallCamera.allowWhileMultitasking(room.localParticipant)
                if degraded == .noCamera { degraded = nil }
            } catch {
                guard next, press == cameraPress, phase == .connected else { return }
                isCameraOn = false
                if degraded == nil { degraded = .noCamera }
            }
        }
    }

    /// Earpiece or loudspeaker. A voice call starts on the loudspeaker
    /// because the operator is at a desk, not holding the phone to their ear.
    ///
    /// Routed through LiveKit rather than `AVAudioSession` directly: the SDK
    /// owns the session's configuration, and overriding the port behind its
    /// back made the audio engine tear itself down and rebuild mid-call.
    func toggleSpeaker() {
        isSpeakerOn.toggle()
        AudioManager.shared.isSpeakerOutputPreferred = isSpeakerOn
    }

    /// Ends the call for both sides. An invitation the visitor has not
    /// answered, as far as this phone knows, is taken back first; pressed
    /// again meanwhile, the call ends here at once.
    func hangUp() async {
        if phase == .waiting, !takingBack {
            takeBack()
        } else {
            await finish(.hungUp)
        }
    }

    /// The call's screen has gone (a workspace switch, a sign-out): the call
    /// ends at once, whatever its invitation turns out to be. Nothing is
    /// joined with no screen left to end it from.
    func leave() async {
        await finish(.hungUp)
    }

    /// Cancels the invitation, and goes by what the server says it is: the
    /// visitor's answer can be a poll old before this phone hears it, and a
    /// visitor who has joined is in a call. That call is joined, not shown as
    /// ended. The server gets a moment to say so; past it, or on a failure,
    /// the call ends here, and one that turns out joined is hung up.
    private func takeBack() {
        takingBack = true
        pollTask?.cancel()
        // A task of its own: the call ending here must not lose the answer.
        let asking = Task { () -> String? in
            guard let sessionID = try? await api.cancelInvitation(id: invitationID).joinedSessionID else { return nil }
            if phase.isLive {
                // From here on, ending the call hangs up on this session.
                callSessionID = sessionID
            } else {
                try? await api.hangUp(callSessionID: sessionID)
            }
            return sessionID
        }
        pollTask = Task { [weak self] in
            let answer = await SignOutRace.value(by: Date().addingTimeInterval(Self.takeBackWait)) { await asking.value }
            guard let self, self.phase == .waiting else { return }
            guard let sessionID = answer ?? nil else {
                await self.finish(.hungUp)
                return
            }
            guard !self.colleagueCallOn() else {
                await self.finish(.failed(Self.colleagueCallReason))
                return
            }
            await self.join(callSessionID: sessionID)
        }
    }

    /// Called when the room itself dropped.
    ///
    /// Once connected that is the call ending under us, which to the operator
    /// reads the same as the visitor going. Before that it is a join that
    /// never landed, and calling it "visitor left" would blame someone who
    /// was never there.
    fileprivate func roomDisconnected() {
        switch phase {
        case .connecting:
            Task { await finish(.failed("disconnected")) }
        default:
            visitorDisconnected()
        }
    }

    /// Called when the room tells us the other side has gone.
    fileprivate func visitorDisconnected() {
        guard phase.isLive else { return }
        Task { await finish(.visitorLeft) }
    }

    /// The single way a call ends.
    ///
    /// Every path goes through here because the server has to be told on all
    /// of them — including the ones that failed. It was not, and the evidence
    /// was two call sessions left in `connecting` forever: the app had given
    /// up, the visitor's browser had not, and the platform still counted a
    /// call that nobody was on.
    private func finish(_ outcome: CallOutcome) async {
        guard phase.isLive else { return }
        phase = .ended(outcome)
        pollTask?.cancel()
        pollTask = nil
        joinTimer?.cancel()
        joinTimer = nil

        // The server is told alongside the teardown, not before it: on a slow
        // or dead link the request can take a minute, and the microphone and
        // camera must not stay on the visitor's screen that long after the
        // operator hung up (CallManager does the same for colleague calls).
        let tell = Task { [api, callSessionID, invitationID, takingBack] in
            if let callSessionID {
                // Idempotent server-side, which is what makes it safe to send
                // even when the visitor hung up first and the call is already
                // over as far as the server is concerned.
                try? await api.hangUp(callSessionID: callSessionID)
            } else if !takingBack {
                // Never answered: there is no session to end, only an offer to
                // withdraw. A visitor who accepted it first is in a call
                // nobody will come to, so it is hung up.
                if let joined = try? await api.cancelInvitation(id: invitationID).joinedSessionID {
                    try? await api.hangUp(callSessionID: joined)
                }
            }
        }
        await teardown()
        await tell.value
    }

    fileprivate func refreshVisitorPresence() {
        visitorPresent = !(room?.remoteParticipants.isEmpty ?? true)
        goLive()
    }

    /// Re-reads which cameras are actually sending. Cheap enough to call from
    /// every event that could change the answer, which is exactly what the
    /// room observer does.
    ///
    /// A muted publication counts as no picture: that is what the other side
    /// turning their camera off looks like on the wire, and showing a frozen
    /// last frame would be worse than showing their face.
    fileprivate func syncTracks() {
        guard let room else {
            remoteVideoTrack = nil
            localVideoTrack = nil
            return
        }
        let remote = room.remoteParticipants.values.flatMap(\.videoTracks)
        remoteVideoTrack = remote.first { $0.isSubscribed && !$0.isMuted }?.track as? VideoTrack
        localVideoTrack = room.localParticipant.videoTracks.first { !$0.isMuted }?.track as? VideoTrack
    }

    private func teardown() async {
        if let room {
            // Unpublish before disconnecting. Tearing the room down with a
            // capturer still running leaves the camera light on and makes the
            // SDK complain that it was deinitialised mid-capture.
            _ = try? await room.localParticipant.setCamera(enabled: false)
            _ = try? await room.localParticipant.setMicrophone(enabled: false)
            await room.disconnect()
        }
        room = nil
        roomDelegate = nil
        syncTracks()
    }
}

/// LiveKit talks to its delegate on its own queue; this hops each event onto
/// the main actor, where the session's state lives.
private final class RoomObserver: RoomDelegate, @unchecked Sendable {
    private weak var session: CallSession?

    init(session: CallSession) {
        self.session = session
    }

    func room(_ room: Room, participantDidConnect participant: RemoteParticipant) {
        Task { @MainActor [weak session] in session?.refreshVisitorPresence() }
    }

    func room(_ room: Room, participantDidDisconnect participant: RemoteParticipant) {
        Task { @MainActor [weak session] in
            session?.refreshVisitorPresence()
            // The visitor leaving the room ends the call: there is nobody
            // else it could be, and an operator left listening to silence
            // would have to work out for themselves that it was over.
            session?.visitorDisconnected()
        }
    }

    func room(_ room: Room, didUpdateConnectionState connectionState: ConnectionState, from oldConnectionState: ConnectionState) {
        guard connectionState == .disconnected else { return }
        Task { @MainActor [weak session] in session?.roomDisconnected() }
    }

    // Everything that can change what is on screen. Subscribing to the
    // visitor's camera is the one that matters most — it is the event that
    // says their picture is ready — but a camera switched off mid-call, and
    // our own publication completing, change the layout too.

    func room(_ room: Room, participant: RemoteParticipant, didSubscribeTrack publication: RemoteTrackPublication) {
        syncTracks()
    }

    func room(_ room: Room, participant: RemoteParticipant, didUnsubscribeTrack publication: RemoteTrackPublication) {
        syncTracks()
    }

    func room(_ room: Room, participant: LocalParticipant, didPublishTrack publication: LocalTrackPublication) {
        syncTracks()
    }

    func room(_ room: Room, participant: LocalParticipant, didUnpublishTrack publication: LocalTrackPublication) {
        syncTracks()
    }

    func room(_ room: Room, participant: Participant, trackPublication: TrackPublication, didUpdateIsMuted isMuted: Bool) {
        syncTracks()
    }

    private func syncTracks() {
        Task { @MainActor [weak session] in session?.syncTracks() }
    }
}
