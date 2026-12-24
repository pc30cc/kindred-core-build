package com.platform.app.feature.call

import androidx.lifecycle.ViewModel
import androidx.navigation3.runtime.NavKey
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.Instant

/**
 * Which calls a small window (picture-in-picture, the in-app bubble) is for,
 * and the window's shape.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ActiveCallTest {

    @Test
    fun `only a call placed or answered, and not over, goes into a small window`() {
        assertTrue(ActiveCallStage.OUTGOING.minimisable)
        assertTrue(ActiveCallStage.RINGING_OUT.minimisable)
        assertTrue(ActiveCallStage.CONNECTING.minimisable)
        assertTrue(ActiveCallStage.LIVE.minimisable)
        // A ring is answered on its own full screen; a finished call has nothing to show.
        assertFalse(ActiveCallStage.RINGING_HERE.minimisable)
        assertFalse(ActiveCallStage.OVER.minimisable)
    }

    @Test
    fun `a colleague call's phases, as the small views see them`() {
        assertEquals(ActiveCallStage.OUTGOING, TeamCallPhase.Calling.activeStage(incoming = false))
        // The colleague's phone rang: "Ringing…", as the full screen says it.
        assertEquals(ActiveCallStage.RINGING_OUT, TeamCallPhase.Ringing.activeStage(incoming = false))
        assertEquals(ActiveCallStage.RINGING_HERE, TeamCallPhase.Ringing.activeStage(incoming = true))
        assertEquals(ActiveCallStage.CONNECTING, TeamCallPhase.Connecting.activeStage(incoming = true))
        assertEquals(ActiveCallStage.LIVE, TeamCallPhase.Live(Instant.EPOCH).activeStage(incoming = false))
        assertEquals(ActiveCallStage.OVER, TeamCallPhase.Ended(TeamCallEnd.HUNG_UP).activeStage(incoming = false))
    }

    @Test
    fun `a visitor's or a call-centre call's phases, as the small views see them`() {
        assertEquals(ActiveCallStage.RINGING_HERE, CallPhase.Ringing.activeStage())
        assertEquals(ActiveCallStage.OUTGOING, CallPhase.Waiting.activeStage())
        assertEquals(ActiveCallStage.CONNECTING, CallPhase.Connecting.activeStage())
        assertEquals(ActiveCallStage.LIVE, CallPhase.Connected.activeStage())
        assertEquals(ActiveCallStage.OVER, CallPhase.Ended(CallOutcome.HungUp).activeStage())
    }

    @Test
    fun `the window's shape stays inside what the system accepts`() {
        assertEquals(1.777, pipAspect(1280, 720).toDouble(), 0.01)
        assertEquals(0.5625, pipAspect(720, 1280).toDouble(), 0.01)
        // A sliver of a picture is refused by the system; it is clamped instead.
        assertTrue(pipAspect(4000, 100).toDouble() <= 2.39)
        assertTrue(pipAspect(100, 4000).toDouble() >= 1 / 2.39)
        // No picture yet: a voice call's shape.
        assertEquals(VOICE_PIP_ASPECT, pipAspect(0, 0))
    }

    private fun call(end: suspend () -> Unit) = ActiveCall(
        owner = Owner(),
        screen = object : NavKey {},
        colleague = true,
        state = MutableStateFlow(ActiveCallState(ActiveCallStage.LIVE)),
        room = null,
        toggleMute = {},
        hangUp = {},
        endAndTellServer = end,
    )

    /** A sign-out ends every call before the session goes, and is not held by a server that is silent. */
    @Test
    fun `ending all calls waits for each to be told, within a bound`() = runTest {
        val calls = ActiveCalls()
        val told = mutableListOf<String>()
        calls.publish(call { kotlinx.coroutines.delay(60_000); told += "slow" })
        calls.publish(call { kotlinx.coroutines.delay(2_000); told += "quick" })

        calls.endAll()

        assertEquals(listOf("quick"), told)
        assertEquals(5_000L, testScheduler.currentTime)
        ActiveCalls().endAll()
        assertEquals(5_000L, testScheduler.currentTime)
    }

    private class Owner : ViewModel()

    /** A call as its session publishes it, its Mute the session's own. */
    private fun ActiveCalls.publish(incoming: Boolean, state: MutableStateFlow<ActiveCallState>): MutableStateFlow<ActiveCallState> {
        publish(
            ActiveCall(
                owner = Owner(),
                screen = object : NavKey {},
                colleague = false,
                state = state,
                room = null,
                toggleMute = { state.value = state.value.copy(muted = !state.value.muted) },
                hangUp = {},
                endAndTellServer = {},
                incoming = incoming,
            ),
        )
        return state
    }

    private fun at(stage: ActiveCallStage) = MutableStateFlow(ActiveCallState(stage))

    @Test
    fun `a ring answered during a call mutes that call, and a ring alone does not`() = runTest(UnconfinedTestDispatcher()) {
        val calls = ActiveCalls()
        backgroundScope.launch { calls.keepOneMicrophone() }
        val first = calls.publish(incoming = true, at(ActiveCallStage.LIVE))
        val second = calls.publish(incoming = true, at(ActiveCallStage.RINGING_HERE))
        assertFalse(first.value.muted)

        second.value = ActiveCallState(ActiveCallStage.CONNECTING)
        assertTrue(first.value.muted)
        assertFalse(second.value.muted)

        // Back to the first caller: unmuted there, muted here.
        first.value = first.value.copy(muted = false)
        assertFalse(first.value.muted)
        assertTrue(second.value.muted)

        // The other over, nothing is unmuted by itself.
        first.value = first.value.copy(stage = ActiveCallStage.OVER)
        assertTrue(second.value.muted)
    }

    @Test
    fun `a call placed earlier and taken during another joins muted`() = runTest(UnconfinedTestDispatcher()) {
        val calls = ActiveCalls()
        backgroundScope.launch { calls.keepOneMicrophone() }
        val placed = calls.publish(incoming = false, at(ActiveCallStage.OUTGOING))
        val answered = calls.publish(incoming = true, at(ActiveCallStage.LIVE))
        assertFalse(placed.value.muted)

        placed.value = ActiveCallState(ActiveCallStage.CONNECTING)
        assertTrue(placed.value.muted)
        assertFalse(answered.value.muted)
    }

    @Test
    fun `a call placed during another is the one spoken on once it is taken`() = runTest(UnconfinedTestDispatcher()) {
        val calls = ActiveCalls()
        backgroundScope.launch { calls.keepOneMicrophone() }
        val first = calls.publish(incoming = true, at(ActiveCallStage.LIVE))
        val placed = calls.publish(incoming = false, at(ActiveCallStage.OUTGOING))
        assertFalse(first.value.muted)

        placed.value = ActiveCallState(ActiveCallStage.CONNECTING)
        assertTrue(first.value.muted)
        assertFalse(placed.value.muted)
    }

    @Test
    fun `an answer that never connected gives the first call its microphone back`() = runTest(UnconfinedTestDispatcher()) {
        val calls = ActiveCalls()
        backgroundScope.launch { calls.keepOneMicrophone() }
        val first = calls.publish(incoming = true, at(ActiveCallStage.LIVE))
        val taken = calls.publish(incoming = true, at(ActiveCallStage.CONNECTING))
        assertTrue(first.value.muted)
        taken.value = ActiveCallState(ActiveCallStage.OVER)
        assertFalse(first.value.muted)

        // One that did connect does not: it is unmuted by hand.
        val second = calls.publish(incoming = true, at(ActiveCallStage.CONNECTING))
        second.value = ActiveCallState(ActiveCallStage.LIVE)
        second.value = ActiveCallState(ActiveCallStage.OVER)
        assertTrue(first.value.muted)

        // Nor a call its own member had muted.
        val third = calls.publish(incoming = true, at(ActiveCallStage.CONNECTING))
        third.value = ActiveCallState(ActiveCallStage.OVER)
        assertTrue(first.value.muted)
    }

    @Test
    fun `one call alone keeps its microphone as the member left it`() = runTest(UnconfinedTestDispatcher()) {
        val calls = ActiveCalls()
        backgroundScope.launch { calls.keepOneMicrophone() }
        val only = calls.publish(incoming = false, at(ActiveCallStage.LIVE))
        only.value = only.value.copy(muted = true)
        assertTrue(only.value.muted)
        only.value = only.value.copy(muted = false)
        assertFalse(only.value.muted)
    }
}
