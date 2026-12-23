package com.platform.app.feature.call

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.platform.app.core.model.CallChannel
import com.platform.app.core.model.CallInvitation
import com.platform.app.core.net.ApiError
import com.platform.app.core.net.ServerApi
import com.platform.app.core.runCatchingUnlessCancelled
import com.platform.app.i18n.Language
import com.platform.app.i18n.displayText
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import java.time.Instant
import java.util.UUID

/**
 * One call, from the invitation going out to the room closing.
 *
 * The shape of this mirrors what the operator console does, because the two
 * have to agree: the same invitation is polled, the same
 * `POST /api/calls/:id/token` is minted, and the same room is joined. A phone
 * that took a shortcut here would be a phone whose calls behave subtly
 * differently from the desktop's, and nobody would be able to say how.
 *
 * The media is behind [CallRoom] rather than reached for directly. That is not
 * an abstraction for its own sake: WebRTC's native libraries cannot load on a
 * JVM, so a session that named them would be a session no test could
 * construct — and the parts most worth testing here are the waiting, the
 * outcomes and the degradation, none of which are about media at all.
 */
class CallSession(
    private val api: ServerApi,
    /**
     * Owned here, not remembered by the screen.
     *
     * A view model survives a rotation and a `remember` does not, so a room
     * held by the composable would be rebuilt on every turn of the phone
     * while the session went on holding the original — and the screen would
     * then render an empty room nobody had connected. On a video call that
     * looks exactly like the visitor turning their camera off.
     */
    val room: CallRoom,
    /**
     * The foreground service the call runs under once it is joining
     * ([OngoingCallService]): without one, the operator pressing Home or
     * locking the phone cuts the microphone and the camera (Android 11 and
     * later) while the call goes on looking live on both sides.
     */
    private val foreground: CallForeground = NoCallForeground,
    /** End pressed on an ongoing call's notification: that call's key ([OngoingCall.callId]). */
    private val hangUps: Flow<String> = emptyFlow(),
) : ViewModel() {

    private val _phase = MutableStateFlow<CallPhase>(CallPhase.Waiting)
    val phase: StateFlow<CallPhase> = _phase.asStateFlow()

    /** The visitor, once they are actually in the room. */
    private val _visitorPresent = MutableStateFlow(false)
    val visitorPresent: StateFlow<Boolean> = _visitorPresent.asStateFlow()

    private val _muted = MutableStateFlow(false)
    val muted: StateFlow<Boolean> = _muted.asStateFlow()

    private val _cameraOn = MutableStateFlow(false)
    val cameraOn: StateFlow<Boolean> = _cameraOn.asStateFlow()

    /**
     * Loudspeaker by default, even for a voice call.
     *
     * The operator is at a desk, not holding the phone to their ear.
     */
    private val _speakerOn = MutableStateFlow(true)
    val speakerOn: StateFlow<Boolean> = _speakerOn.asStateFlow()

    /**
     * When the two sides actually connected, which is what the timer counts
     * from — not when the invitation was sent.
     */
    private val _connectedAt = MutableStateFlow<Instant?>(null)
    val connectedAt: StateFlow<Instant?> = _connectedAt.asStateFlow()

    /**
     * The server warned that TURN is unconfigured.
     *
     * Not fatal, and the first thing to look at when a call fails on a mobile
     * network.
     */
    private val _relayWarning = MutableStateFlow(false)
    val relayWarning: StateFlow<Boolean> = _relayWarning.asStateFlow()

    /** Connected, but without everything it was supposed to carry. */
    private val _degraded = MutableStateFlow<CallDegradation?>(null)
    val degraded: StateFlow<CallDegradation?> = _degraded.asStateFlow()

    var channel: CallChannel = CallChannel.AUDIO
        private set

    private var invitationId: String? = null
    private var callSessionId: String? = null
    /** Whether [start] or [ring] has run: one session is one call. */
    var started = false
        private set
    private var language: Language = Language.EN

    /** Set for a call-centre call this phone was rung for: whose queue it is in. */
    private var centerWorkspaceId: String? = null

    /** The call centre's answer to this phone's accept, once Answer was pressed ([accept]). */
    private var accepting: Deferred<Result<Unit>>? = null

    /** End was pressed on an invitation still out, and it is being taken back ([takeBack]). */
    private var takingBack = false

    /** This phone is in the room; the visitor may not be yet. */
    private var joined = false

    /** The visitor has been in the room, whether or not they still are. */
    private var visitorSeen = false

    /** Gives up on a visitor who does not come into the room ([VISITOR_WAIT_MILLIS]). */
    private var visitorWait: Job? = null

    /** Who the call is with, as the ongoing notification names them ([describe]). */
    private var peerName: String = ""
    private var peerAvatarUrl: String? = null

    /** The call's foreground service is up, from the dial or the answer to the end. */
    private var inForeground = false

    /**
     * This call's key on this phone: what its ongoing notification is for,
     * from the dial — before the server has made a session for it.
     */
    internal val key: String = "call-" + UUID.randomUUID()

    /**
     * The work that gets the call INTO the room: the invitation and its wait,
     * or the answer — and, after either, the join.
     *
     * Held so that ending the call can stop it. Without that, a hang-up
     * pressed while the answer, the token or the last poll is still on its
     * way ends the call on screen only for it to come back: the join goes
     * on, sets the phase to connecting over "call ended", enters the room
     * and switches the microphone on — for an operator who has pressed the
     * red button and put the phone down.
     */
    private var callJob: Job? = null

    /**
     * Where the end of a call is told to the room and the server.
     *
     * Not [viewModelScope]: that ends the moment this screen does, and the
     * red button is also the Done button — the operator's second tap on it
     * closes the screen, which would cancel the hang-up request still in
     * flight, so the server would never hear the call was over (and a
     * call-centre call would keep this operator's line busy). One request,
     * then nothing holds it.
     */
    private val teardown by lazy { CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate) }

    /**
     * Invites the visitor, then waits for them.
     *
     * The invitation is created HERE, on the session's own scope, and not by
     * the screen that shows the call. A composition is a fragile place to put
     * a request: an effect is cancelled whenever one of its keys changes, and
     * the screen's own permission flag is one of those keys. An invitation
     * POST cancelled mid-flight that way reads as a failed call, while the
     * retry's invitation goes on to ring, be answered and connect — behind a
     * screen latched on "the call could not connect". A view model's scope
     * outlives every recomposition, so there is nothing left to cancel it
     * but the call ending.
     *
     * Idempotent, which matters for the same reason: however many times the
     * screen recomposes and asks again, one call means one invitation. A
     * spare one would go on ringing the visitor's widget until it expired.
     */
    fun start(
        workspaceId: String,
        conversationId: String,
        channel: CallChannel,
        language: Language,
    ) {
        if (started) return
        started = true
        this.channel = channel
        this.language = language
        _cameraOn.value = channel == CallChannel.VIDEO
        // Now, with the operator on this screen and the permissions just
        // asked: Android 14 lets a microphone service start only from the
        // foreground, and the visitor may take a while to answer — time
        // enough for the operator to go to another app.
        showForeground()

        callJob = viewModelScope.launch {
            // On the teardown's scope, not this job's: a hang-up while the
            // POST is on its way cancels this job, and the invitation the
            // server made meanwhile would be left ringing the visitor's widget
            // for its five minutes, its id never known here. Settled there
            // instead — kept for the teardown, or withdrawn at once when the
            // call already ended.
            val created = teardown.async {
                runCatchingUnlessCancelled {
                    // Named, because the two ids are both UUID strings and
                    // transposing them fails every call with a 403.
                    api.inviteToCall(
                        workspaceId = workspaceId,
                        conversationId = conversationId,
                        channel = channel,
                    )
                }.onSuccess { made ->
                    invitationId = made.id
                    if (!_phase.value.isLive) withdraw(made.id)
                }
            }
            val invitation = created.await().getOrElse { error ->
                // The reason, not a shrug. "Could not connect" over a 403
                // would send the operator looking at their network while the
                // server is telling them something specific.
                _phase.value = CallPhase.Ended(CallOutcome.Failed(error.displayText(language)))
                return@launch
            }
            invitationId = invitation.id
            waitForVisitor()
        }
        follow()
    }

    /**
     * A call-centre call ringing this phone: nothing is sent until the
     * operator answers. Idempotent, like [start].
     */
    fun ring(
        workspaceId: String,
        callSessionId: String,
        channel: CallChannel,
        language: Language,
    ) {
        if (started) return
        started = true
        this.channel = channel
        this.language = language
        this.centerWorkspaceId = workspaceId
        this.callSessionId = callSessionId
        _cameraOn.value = channel == CallChannel.VIDEO
        _phase.value = CallPhase.Ringing
        follow()
    }

    /** The room's news, and End on the call's ongoing notification. */
    private fun follow() {
        viewModelScope.launch {
            room.events.collect { event -> onRoomEvent(event) }
        }
        viewModelScope.launch {
            hangUps.collect { id -> if (id == key && _phase.value.isLive) hangUp() }
        }
        // However the call ended — the visitor said no, the offer ran out,
        // the call centre would not give it — its notification goes with it.
        viewModelScope.launch {
            _phase.collect { phase -> if (!phase.isLive) stopForeground() }
        }
    }

    /**
     * Who the call is with, for its ongoing notification: the name the
     * screen shows (it can resolve after the call started) and their photo,
     * if any — the silhouette otherwise, never a letter.
     */
    fun describe(name: String, avatarUrl: String?) {
        if (name == peerName && avatarUrl == peerAvatarUrl) return
        peerName = name
        peerAvatarUrl = avatarUrl
        if (inForeground) showForeground()
    }

    /**
     * Answers the ringing call: the call centre gives it to this operator —
     * and stops every other phone — and then the room is joined like any
     * other. A call somebody else took first, or that the caller has given
     * up on, is said to be exactly that.
     *
     * The accept is the teardown's, not the screen's: once sent it may have
     * given this operator the call whatever this screen does next, and the
     * end of the call waits for what it did.
     */
    fun answer() {
        if (_phase.value != CallPhase.Ringing) return
        val workspaceId = centerWorkspaceId ?: return
        val sessionId = callSessionId ?: return
        _phase.value = CallPhase.Connecting
        // As for a dial: while Answer has the app in front.
        showForeground()
        val sending = teardown.async { accept(workspaceId, sessionId) }
        accepting = sending
        callJob = viewModelScope.launch {
            val error = sending.await().exceptionOrNull()
            when {
                error == null -> join(sessionId)
                isTakenOrGone(error) -> _phase.value = CallPhase.Ended(CallOutcome.NoLongerWaiting)
                isRefusal(error) -> _phase.value = CallPhase.Ended(CallOutcome.Failed(error.displayText(language)))
                // No word on what the accept did: ended as any call ends, so
                // a call it did give this operator is not left standing.
                else -> finish(CallOutcome.Failed(error.displayText(language)))
            }
        }
    }

    /**
     * Asks the call centre for the call, and asks again when no answer came
     * back: the accept may have gone through, and one repeated by the
     * operator who has the call is answered as the first was. A refusal is
     * an answer, and is asked once.
     */
    private suspend fun accept(workspaceId: String, sessionId: String): Result<Unit> {
        var asked = 0
        while (true) {
            val answer = runCatchingUnlessCancelled {
                api.acceptCenterCall(workspaceId = workspaceId, callSessionId = sessionId)
            }
            asked++
            val error = answer.exceptionOrNull()
            if (error == null || isRefusal(error) || asked == ACCEPT_TRIES) return answer
            delay(ACCEPT_RETRY_MILLIS)
            // Hung up meanwhile: the end settles it.
            if (!_phase.value.isLive) return answer
        }
    }

    /** The server said no, rather than nothing, or that it failed. */
    private fun isRefusal(error: Throwable): Boolean =
        error is ApiError.Unauthorized || (error as? ApiError.Server)?.status in 400..499

    /** The call is not there to answer any more: over, or a colleague's. */
    private fun isTakenOrGone(error: Throwable): Boolean =
        error is ApiError.Server && (error.status in GONE_STATUSES || error.serverMessage == TAKEN_BY_ANOTHER)

    /**
     * Declined here: this phone is done with the call, which stays on offer
     * to everybody else. Nothing is sent — the call centre's reject would
     * hang up on the caller for all of them.
     */
    fun decline() {
        if (_phase.value != CallPhase.Ringing) return
        _phase.value = CallPhase.Ended(CallOutcome.HungUp)
    }

    /** The server stopped the ring before this phone answered. */
    fun noLongerRinging() {
        if (_phase.value != CallPhase.Ringing) return
        _phase.value = CallPhase.Ended(CallOutcome.NoLongerWaiting)
    }

    /** Answer pressed here: whatever happens to the ring now, the answer decides. */
    private var answerAsked = false
    private var ringWatch: Job? = null

    /**
     * Answer was pressed — the permissions may still be being asked for, with
     * the ring already silenced: the ring's watch ([watchRing]) stands down,
     * and the server's answer to the accept says whether the call is still
     * there.
     */
    fun answerAsked() {
        answerAsked = true
    }

    /**
     * Ends the ring on screen when nothing else does: at its expiry
     * ([expiresAtMillis], 0 when unknown), or once [ringGone] says this
     * phone's ring for it is no longer up — stopped by a cancel this screen
     * never heard (it came before the screen was there to listen, as on a
     * cold start from the full-screen ring), declined on the notification, or
     * run out. Only while ringing, and not once Answer was pressed.
     * Idempotent.
     */
    fun watchRing(
        expiresAtMillis: Long,
        ringGone: () -> Boolean,
        nowMillis: () -> Long = System::currentTimeMillis,
    ) {
        if (ringWatch != null) return
        ringWatch = viewModelScope.launch {
            while (_phase.value == CallPhase.Ringing && !answerAsked) {
                if ((expiresAtMillis > 0 && nowMillis() >= expiresAtMillis) || ringGone()) {
                    noLongerRinging()
                    return@launch
                }
                delay(RING_WATCH_MILLIS)
            }
        }
    }

    /**
     * Polling rather than realtime, on purpose.
     *
     * The app has no realtime transport, an invitation lives for five minutes,
     * and a request every two seconds for at most that long is cheaper to
     * build and to reason about than a socket that exists for this one screen.
     */
    private suspend fun waitForVisitor() {
        val id = invitationId ?: return
        while (_phase.value == CallPhase.Waiting) {
            runCatchingUnlessCancelled { api.invitation(id) }.onSuccess { invitation ->
                val sessionId = invitation.callSessionId
                if (sessionId != null && invitation.isJoined) {
                    callSessionId = sessionId
                    join(sessionId)
                    return
                }
                if (invitation.isTerminal) {
                    _phase.value = CallPhase.Ended(
                        if (invitation.status == "declined") {
                            CallOutcome.Declined
                        } else {
                            CallOutcome.Expired
                        }
                    )
                    return
                }
            }
            // A single failed poll is a blip, not an answer. Only a terminal
            // invitation or the operator ends the wait.
            delay(POLL_MILLIS)
        }
    }

    private suspend fun join(callSessionId: String) {
        this.callSessionId = callSessionId
        _phase.value = CallPhase.Connecting
        // Now with the session, for End to reach the server without this screen.
        showForeground()

        val credentials = runCatchingUnlessCancelled {
            api.callToken(callSessionId, displayName = null)
        }.getOrElse { error ->
            // Ended as any call ends, so the server hears: the call centre
            // already gave this call to this operator (or the visitor is in
            // the room), and a call left standing keeps the caller waiting
            // for somebody who never comes, and this operator's line busy.
            finish(CallOutcome.Failed(error.displayText(language)))
            return
        }
        _relayWarning.value = credentials.warnings?.contains("turn_missing") == true

        val url = credentials.signallingUrl
        if (url.isNullOrEmpty()) {
            finish(CallOutcome.Failed("no_server_url"))
            return
        }

        // The camera as the operator left it, which they may have turned off
        // while this connected.
        val wantsVideo = channel == CallChannel.VIDEO && _cameraOn.value
        val result = room.connect(url, credentials, wantsVideo = wantsVideo)
        when (result) {
            is CallRoom.Result.Failed -> {
                // Ended as any call ends — the room left, the server told —
                // with the reason where a hang-up would be. The server hears
                // of it here rather than from the room's own disconnect,
                // which arrives with a failed join and is not acted on while
                // connecting (see [onRoomEvent]).
                finish(CallOutcome.Failed(result.reason))
                return
            }
            is CallRoom.Result.Joined -> {
                joined = true
                // Publishing is best-effort, deliberately. A camera that will
                // not start — none at all on an emulator, permission refused,
                // another app holding it — is a reason to carry on without
                // video, not a reason to drop a call the visitor has already
                // answered.
                if (!result.microphone) {
                    _muted.value = true
                    _degraded.value = CallDegradation.NO_MICROPHONE
                } else if (_muted.value) {
                    // Muted before the call connected (from the small window):
                    // the room joins with the microphone on, so the choice
                    // made then is applied now — never shown muted and sending.
                    room.setMicrophone(enabled = false)
                }
                if (wantsVideo && !result.camera) {
                    _cameraOn.value = false
                    if (_degraded.value == null) _degraded.value = CallDegradation.NO_CAMERA
                } else if (_cameraOn.value != wantsVideo) {
                    // Pressed while the room was being joined.
                    if (!room.setCamera(enabled = _cameraOn.value)) _cameraOn.value = false
                }
                room.setSpeaker(_speakerOn.value)
                when {
                    // Whoever joins second finds the other already there,
                    // which no event will say.
                    room.hasRemoteParticipant -> goLive()
                    // They were here, and left while this phone was still
                    // switching its microphone on.
                    visitorSeen -> finish(CallOutcome.VisitorLeft)
                    else -> waitInTheRoom()
                }
            }
        }
    }

    /** Both sides are in: the call is on, and its timer starts. */
    private fun goLive() {
        if (_phase.value != CallPhase.Connecting || !joined) return
        visitorWait?.cancel()
        _visitorPresent.value = true
        _phase.value = CallPhase.Connected
        _connectedAt.value = Instant.now()
        // Its timer, and the camera as it came up.
        showForeground()
    }

    /**
     * In the room, and the visitor is not: their page may still be joining.
     * It may also have been closed, which nothing will ever say, so the wait
     * has an end.
     */
    private fun waitInTheRoom() {
        if (_phase.value != CallPhase.Connecting) return
        // The camera as it came up.
        showForeground()
        visitorWait = viewModelScope.launch {
            delay(VISITOR_WAIT_MILLIS)
            if (_phase.value == CallPhase.Connecting) finish(CallOutcome.VisitorLeft)
        }
    }

    private fun onRoomEvent(event: CallRoom.Event) {
        when (event) {
            is CallRoom.Event.VisitorPresenceChanged -> {
                _visitorPresent.value = event.present
                // A leave says so too: one who was in the room first is
                // announced by nothing else.
                visitorSeen = true
                if (event.present) goLive()
                // The visitor leaving the room IS the call ending. Waiting for
                // the server to notice would leave the operator looking at a
                // live-looking screen with nobody on the other end.
                if (!event.present && _phase.value == CallPhase.Connected) {
                    finish(CallOutcome.VisitorLeft)
                }
            }
            is CallRoom.Event.Disconnected -> {
                // Only once in. Before that, the join itself says how it
                // went — a room that refuses us disconnects on the way out,
                // and ending the call here would stop the join before it
                // could say why, leaving "call ended" where the reason goes.
                if (joined) finish(CallOutcome.VisitorLeft)
            }
        }
    }

    // MARK: - Controls

    /**
     * The latest mute and camera presses: a late answer from the room for an
     * earlier press (on, off, on in quick succession) changes nothing.
     */
    private var micPress = 0
    private var cameraPress = 0

    fun toggleMute() {
        // Over: a microphone grant that arrives after the end changes nothing.
        if (!_phase.value.isLive) return
        val next = !_muted.value
        _muted.value = next
        val press = ++micPress
        viewModelScope.launch {
            val ok = room.setMicrophone(enabled = !next)
            // Before the room is joined there is no microphone in it yet:
            // the choice is applied when it joins.
            if (press != micPress || !joined || !_phase.value.isLive || next) return@launch
            if (!ok) {
                // A microphone that would not start: shown muted, never live
                // and silent.
                _muted.value = true
            } else {
                if (_degraded.value == CallDegradation.NO_MICROPHONE) _degraded.value = null
                // The service gains the microphone type it may not have had.
                if (inForeground) showForeground()
            }
        }
    }

    fun toggleCamera() {
        if (channel != CallChannel.VIDEO) return
        if (_phase.value != CallPhase.Connecting && _phase.value != CallPhase.Connected) return
        val next = !_cameraOn.value
        _cameraOn.value = next
        // The service holds the camera only while it is on.
        if (inForeground) showForeground()
        // Applied when the room is joined.
        if (!joined) return
        val press = ++cameraPress
        viewModelScope.launch {
            val ok = room.setCamera(enabled = next)
            if (press != cameraPress || !_phase.value.isLive || !next) return@launch
            if (!ok) {
                // A camera that would not start (no permission, another app
                // has it): the button and the service say so, rather than
                // showing a camera on that nobody sees.
                _cameraOn.value = false
                if (inForeground) showForeground()
            } else if (_degraded.value == CallDegradation.NO_CAMERA) {
                // Turned on after all (asked for and granted mid-call).
                _degraded.value = null
            }
        }
    }

    fun toggleSpeaker() {
        val next = !_speakerOn.value
        _speakerOn.value = next
        room.setSpeaker(next)
    }

    /**
     * Ends the call for both sides. An invitation the visitor has not
     * answered, as far as this phone knows, is taken back first
     * ([takeBack]); pressed again meanwhile, the call ends here at once.
     */
    fun hangUp() {
        val invitation = invitationId
        if (_phase.value == CallPhase.Waiting && invitation != null && !takingBack) {
            takeBack(invitation)
        } else {
            finish(CallOutcome.HungUp)
        }
    }

    /**
     * Ends the call for good — an answer that crossed it included — and
     * returns once the server has been told: for a sign-out, after which
     * there is no session left to tell it with. The caller bounds the wait.
     */
    suspend fun endAndTellServer() {
        finish(CallOutcome.HungUp)
        teardown.settle()
    }

    /**
     * Cancels the invitation, and goes by what the server says it is: the
     * visitor's answer can be up to a poll old before this phone hears it,
     * and a visitor who has joined is in a call. That call is joined, not
     * shown as ended. The server gets a moment to say so; past it, or on a
     * failure, the call ends here, and one that turns out joined is hung up.
     */
    private fun takeBack(invitation: String) {
        takingBack = true
        callJob?.cancel()
        // The teardown's: a closed screen must not lose the answer.
        val asking = teardown.async {
            val sessionId = runCatchingUnlessCancelled { api.cancelInvitation(invitation) }
                .getOrNull()?.liveSession ?: return@async null
            if (_phase.value.isLive) {
                // From here on, ending the call hangs up on this session.
                callSessionId = sessionId
            } else {
                runCatchingUnlessCancelled { api.hangUp(sessionId) }
            }
            sessionId
        }
        callJob = viewModelScope.launch {
            val sessionId = withTimeoutOrNull(TAKE_BACK_WAIT_MILLIS) { asking.await() }
            if (sessionId != null) join(sessionId) else finish(CallOutcome.HungUp)
        }
    }

    /**
     * Cancels an invitation whose call is already over here. A visitor who
     * accepted it first is in a call nobody will come to, so it is hung up.
     */
    private suspend fun withdraw(invitation: String) {
        runCatchingUnlessCancelled {
            api.cancelInvitation(invitation).liveSession?.let { api.hangUp(it) }
        }
    }

    /** The call this invitation became, if the visitor joined it. */
    private val CallInvitation.liveSession: String? get() = callSessionId?.takeIf { isJoined }

    private fun finish(outcome: CallOutcome) {
        if (!_phase.value.isLive) return
        stopForeground()
        // Never answered: there is nothing of ours to end.
        if (_phase.value == CallPhase.Ringing) {
            _phase.value = CallPhase.Ended(outcome)
            return
        }
        _phase.value = CallPhase.Ended(outcome)
        // Whatever was still getting the call into the room stops here, so
        // nothing afterwards can join it, or say it failed. A join already
        // inside the room is cancelled with it and left by the disconnect
        // below.
        callJob?.cancel()
        visitorWait?.cancel()
        val sessionId = callSessionId
        val invitation = invitationId.takeUnless { takingBack }
        val center = centerWorkspaceId
        val accept = accepting
        teardown.launch {
            room.disconnect()
            // Told to the server last and best-effort: the local side is
            // already over, and a failed request must not leave the operator
            // staring at a call they have finished with.
            when {
                // A call-centre call ends through the call centre, which also
                // frees this operator's line for the next caller. After the
                // accept has had its answer: an end that overtook it would
                // find a call not yet this operator's, and one that was
                // refused leaves nothing of theirs to end.
                center != null && sessionId != null ->
                    if (accept?.await()?.exceptionOrNull()?.let(::isRefusal) != true) {
                        runCatchingUnlessCancelled { api.endCenterCall(workspaceId = center, callSessionId = sessionId) }
                    }
                // Idempotent server-side, which is what makes it safe to send
                // even when the visitor hung up first and the call is already
                // over as far as the server is concerned.
                sessionId != null -> runCatchingUnlessCancelled { api.hangUp(sessionId) }
                // Never answered: there is no session to end, only an offer to
                // withdraw. Leaving it standing is not harmless — the offer
                // lives five minutes, so a visitor whose widget the operator
                // has already given up on goes on being rung by it.
                invitation != null -> withdraw(invitation)
            }
        }
    }

    override fun onCleared() {
        // Gone from the screen with the call still on is a hang-up, and the
        // server is told so like any other (a sign-out tells it first, while
        // it still can: [endAndTellServer]). Leaving it to the room's
        // release alone would leave an invitation ringing the visitor's
        // widget for its five minutes, and a call-centre call open with this
        // operator's line still busy.
        finish(CallOutcome.HungUp)
        stopForeground()
        // Whatever happened, the microphone and camera go back. A room left
        // open is a device the next app to ask for it is told no about.
        room.release()
        super.onCleared()
    }

    // MARK: - The foreground service

    /** What the ongoing notification shows of this call. */
    internal fun ongoing(): OngoingCall {
        val center = centerWorkspaceId
        return OngoingCall(
            callId = key,
            peerName = peerName,
            peerAvatarUrl = peerAvatarUrl,
            video = channel == CallChannel.VIDEO && _cameraOn.value,
            language = language,
            since = _connectedAt.value,
            kind = if (center != null) OngoingCallKind.CENTER else OngoingCallKind.VISITOR,
            workspaceId = center,
            sessionId = callSessionId,
        )
    }

    private fun showForeground() {
        if (!_phase.value.isLive) return
        inForeground = true
        foreground.show(ongoing())
    }

    /** Once per call, on every way it ends; the notification never outlives it. */
    private fun stopForeground() {
        if (!inForeground) return
        inForeground = false
        foreground.stop()
    }

    private companion object {
        const val POLL_MILLIS = 2_000L

        /** How often a ring on screen checks that it still rings. */
        const val RING_WATCH_MILLIS = 1_000L

        /** The call centre's "not there to answer any more": gone, taken, or no longer active. */
        val GONE_STATUSES = setOf(404, 409)

        /** The 403 an operator gets for a call that is already a colleague's. */
        const val TAKEN_BY_ANOTHER = "call_assigned_to_another_operator"

        /** How often an accept nobody answered is asked, and how far apart. */
        const val ACCEPT_TRIES = 3
        const val ACCEPT_RETRY_MILLIS = 1_500L

        /** How long End waits for the server's word on the invitation. */
        const val TAKE_BACK_WAIT_MILLIS = 3_000L

        /**
         * How long the visitor has to come into the room: longer than a
         * colleague's 30 s, as their page may still be loading the call and
         * connecting through a relay. The iPhone waits the same.
         */
        const val VISITOR_WAIT_MILLIS = 45_000L
    }
}
