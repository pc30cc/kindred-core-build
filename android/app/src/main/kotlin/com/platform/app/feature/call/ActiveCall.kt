package com.platform.app.feature.call

import androidx.lifecycle.ViewModel
import androidx.navigation3.runtime.NavKey
import com.platform.app.core.model.VisitorProfile
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.job
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import java.time.Instant

/**
 * Where a call on this phone stands, in the few words the small views of it
 * need — the picture-in-picture window, the bubble inside the app — whichever
 * kind of call it is.
 */
enum class ActiveCallStage {
    /** Placed from here, not answered yet: "Calling…", an invitation out. */
    OUTGOING,

    /** Placed from here, and the colleague's phone said it rings (`rang_at`): "Ringing…". */
    RINGING_OUT,

    /** Ringing THIS phone: only its own full screen shows it, never a small view. */
    RINGING_HERE,

    /** Answered, the room being joined. */
    CONNECTING,

    /** Both on the line. */
    LIVE,

    /** Over. */
    OVER;

    /** A call that can go on in a small window: placed or answered, and not over. */
    val minimisable: Boolean get() = this == OUTGOING || this == RINGING_OUT || this == CONNECTING || this == LIVE
}

/** What the small views draw, as the call's session says it now. */
data class ActiveCallState(
    val stage: ActiveCallStage,
    /** When the two met: what the timer counts from. */
    val since: Instant? = null,
    val muted: Boolean = false,
    /** A video call (whatever the camera is doing now). */
    val video: Boolean = false,
)

/** Who is on the other end, as the call screen names them. */
data class ActiveCallIdentity(
    val name: String = "",
    val avatarUrl: String? = null,
    val visitor: VisitorProfile? = null,
)

/**
 * One call in progress, for the views of it that are not its own screen.
 *
 * Published by the call's screen and owned by its session ([owner], a view
 * model): it lives exactly as long as the session does — the session stays
 * while its screen is off the display (minimised, another tab) — and goes
 * with it ([ActiveCalls.publish] ties the two). Nothing in it is an identity
 * beyond what the call's own screen already shows.
 */
class ActiveCall(
    val owner: ViewModel,
    /** The call's screen on the back stack, to bring it back. */
    val screen: NavKey,
    /** A colleague (silhouette or photo) rather than a visitor (the inbox's look). */
    val colleague: Boolean,
    val state: StateFlow<ActiveCallState>,
    /** The call's media: the other side's picture. Null only where there is no room at all (a test). */
    val room: LiveKitRoom?,
    val toggleMute: () -> Unit,
    val hangUp: () -> Unit,
    /** Ends the call, whatever it is doing, and returns once the server has been told. */
    val endAndTellServer: suspend () -> Unit,
    /** It rang this phone, rather than being placed from it. */
    val incoming: Boolean = false,
) {
    /** Kept up to date by the call's screen while it is composed; the last name it showed stays. */
    val identity: MutableStateFlow<ActiveCallIdentity> = MutableStateFlow(ActiveCallIdentity())
}

/** A colleague call's phase, as the small views see it. */
fun TeamCallPhase.activeStage(incoming: Boolean): ActiveCallStage = when (this) {
    TeamCallPhase.Calling -> ActiveCallStage.OUTGOING
    TeamCallPhase.Ringing -> if (incoming) ActiveCallStage.RINGING_HERE else ActiveCallStage.RINGING_OUT
    TeamCallPhase.Connecting -> ActiveCallStage.CONNECTING
    is TeamCallPhase.Live -> ActiveCallStage.LIVE
    is TeamCallPhase.Ended -> ActiveCallStage.OVER
}

/** A visitor's or a call-centre call's phase, as the small views see it. */
fun CallPhase.activeStage(): ActiveCallStage = when (this) {
    CallPhase.Ringing -> ActiveCallStage.RINGING_HERE
    CallPhase.Waiting -> ActiveCallStage.OUTGOING
    CallPhase.Connecting -> ActiveCallStage.CONNECTING
    CallPhase.Connected -> ActiveCallStage.LIVE
    is CallPhase.Ended -> ActiveCallStage.OVER
}

/**
 * The calls this process has on, newest last. One app-wide list
 * ([com.platform.app.AppGraph.activeCalls]): the activity reads it for
 * picture-in-picture, the shell for the bubble.
 */
class ActiveCalls {
    private val _calls = MutableStateFlow<List<ActiveCall>>(emptyList())
    val calls: StateFlow<List<ActiveCall>> = _calls.asStateFlow()

    /** The call [owner] published, if it did. */
    fun of(owner: ViewModel): ActiveCall? = _calls.value.firstOrNull { it.owner === owner }

    /**
     * Adds [call], once per session: withdrawn when its session is cleared,
     * whatever the screen is doing then.
     */
    fun publish(call: ActiveCall): ActiveCall {
        of(call.owner)?.let { return it }
        _calls.update { it + call }
        call.owner.addCloseable(AutoCloseable { withdraw(call.owner) })
        return call
    }

    /** Where the call of [screen] stands now; null while its session has not published it. */
    fun stageOf(screen: NavKey): ActiveCallStage? =
        _calls.value.lastOrNull { it.screen == screen }?.state?.value?.stage

    /**
     * One open microphone at a time. A ring answered during a call leaves
     * the first call on, and its caller must not hear what is said to the
     * second. The call the member turned to last — answered here, placed
     * during the other, or unmuted — keeps its microphone and the others are
     * muted; a call placed earlier that is taken while another is spoken on
     * joins muted. Each says so on its own screen, and is unmuted there —
     * but a call muted for one that never connected (somebody else took it
     * first) has its microphone back at once. Runs for as long as the app
     * does ([com.platform.app.AppGraph]).
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    suspend fun keepOneMicrophone() {
        var on = emptyList<ActiveCall>()
        var open = emptyList<ActiveCall>()
        var spokenOn: ActiveCall? = null
        // The call muted, and the one still connecting that it was muted for.
        var lent: Pair<ActiveCall, ActiveCall>? = null
        calls.flatMapLatest { list ->
            if (list.isEmpty()) flowOf(emptyList()) else combine(list.map { call -> call.state.map { call to it } }) { it.toList() }
        }.collect { states ->
            val live = states.filter { it.second.stage == ActiveCallStage.LIVE }.map { it.first }
            val joined = states.filter { it.second.stage == ActiveCallStage.CONNECTING || it.first in live }
            val unmuted = joined.filterNot { it.second.muted }.map { it.first }
            val order = states.map { it.first }
            val before = spokenOn
            spokenOn = unmuted.lastOrNull { it !in open && (it.incoming || it in on || order.indexOf(it) > order.indexOf(before)) }
                ?: before?.takeIf { it in unmuted }
                ?: unmuted.lastOrNull()
            on = joined.map { it.first }
            open = unmuted
            val back = lent?.takeIf { (_, other) -> other !in on }?.first?.takeIf { it in on && unmuted.isEmpty() }
            lent = lent?.takeIf { (call, other) -> call in on && call !in unmuted && other in on && other !in live }
            unmuted.filter { it !== spokenOn && !it.state.value.muted }.forEach { call ->
                spokenOn?.takeIf { it !in live }?.let { lent = call to it }
                call.toggleMute()
            }
            back?.toggleMute?.invoke()
        }
    }

    fun withdraw(owner: ViewModel) {
        _calls.update { list -> list.filterNot { it.owner === owner } }
    }

    /**
     * Ends every call this phone has on, with the server told of each while
     * there is still a session to tell it with: a sign-out's first step.
     * Bounded, so a server that does not answer cannot hold the sign-out.
     */
    suspend fun endAll() {
        withTimeoutOrNull(END_ALL_WAIT_MILLIS) {
            coroutineScope { _calls.value.forEach { call -> launch { call.endAndTellServer() } } }
        }
    }

    private val _showRequests = MutableSharedFlow<NavKey>(extraBufferCapacity = 4)

    /**
     * A call's screen to bring back to the front: the picture-in-picture
     * window was tapped back to full size. The shell raises it.
     */
    val showRequests: SharedFlow<NavKey> = _showRequests.asSharedFlow()

    fun requestShow(call: ActiveCall) {
        _showRequests.tryEmit(call.screen)
    }

    companion object {
        private const val END_ALL_WAIT_MILLIS = 5_000L

        /**
         * The call a small window is for: the newest one that can be in one
         * ([ActiveCallStage.minimisable]) — never a ring, never a call over.
         */
        fun pick(calls: List<Pair<ActiveCall, ActiveCallState>>): Pair<ActiveCall, ActiveCallState>? =
            calls.lastOrNull { it.second.stage.minimisable }
    }
}

/** Waits for what is still being told to the room and the server in this scope. */
internal suspend fun CoroutineScope.settle() = coroutineContext.job.children.toList().joinAll()
