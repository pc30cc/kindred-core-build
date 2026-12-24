package com.platform.app.feature.call

import com.platform.app.core.model.CallChannel
import com.platform.app.core.model.CallToken
import com.platform.app.core.net.ApiError
import com.platform.app.core.net.SampleApi
import com.platform.app.core.net.ServerApi
import com.platform.app.i18n.Language
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * A call-centre call that rang this phone: ringing, answered, declined, or
 * gone before anybody picked up.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class IncomingCallSessionTest {

    private val dispatcher = StandardTestDispatcher()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)
    @After fun tearDown() = Dispatchers.resetMain()

    private class Room : CallRoom {
        override val events: Flow<CallRoom.Event> = emptyFlow()
        var connected = false; private set
        override suspend fun connect(url: String, credentials: CallToken, wantsVideo: Boolean): CallRoom.Result {
            connected = true
            return CallRoom.Result.Joined(microphone = true, camera = true)
        }
        override suspend fun setMicrophone(enabled: Boolean) = true
        override suspend fun setCamera(enabled: Boolean) = true
        override fun setSpeaker(on: Boolean) {}
        override suspend fun switchCamera(front: Boolean) = true
        override val hasRemoteParticipant = true
        override suspend fun disconnect() {}
        override fun release() {}
    }

    private class CenterApi(
        private val acceptFailure: Throwable? = null,
        /** How many accepts fail with [acceptFailure] before one goes through. */
        private val failures: Int = Int.MAX_VALUE,
        /** How long the call centre takes to answer the accept. */
        private val acceptMillis: Long = 0,
        private val real: SampleApi = SampleApi(),
    ) : ServerApi by real {
        val accepted = mutableListOf<Pair<String, String>>()
        val ended = mutableListOf<Pair<String, String>>()
        var hungUp: String? = null; private set

        override suspend fun acceptCenterCall(workspaceId: String, callSessionId: String) {
            accepted += workspaceId to callSessionId
            if (acceptMillis > 0) delay(acceptMillis)
            if (accepted.size <= failures) acceptFailure?.let { throw it }
        }

        override suspend fun endCenterCall(workspaceId: String, callSessionId: String) {
            ended += workspaceId to callSessionId
        }

        override suspend fun hangUp(callSessionId: String) { hungUp = callSessionId }

        override suspend fun callToken(callSessionId: String, displayName: String?): CallToken =
            CallToken(token = "t", wsUrl = "wss://example.invalid")
    }

    private fun CallSession.ringing(channel: CallChannel = CallChannel.AUDIO) = ring(
        workspaceId = "ws-1",
        callSessionId = "call-1",
        channel = channel,
        language = Language.FA,
    )

    @Test
    fun `a ring asks nothing of the server until it is answered`() = runTest(dispatcher) {
        val api = CenterApi()
        val call = CallSession(api, Room())

        call.ringing()
        testScheduler.advanceUntilIdle()

        assertEquals(CallPhase.Ringing, call.phase.value)
        assertTrue(api.accepted.isEmpty())
    }

    @Test
    fun `answering takes the call through the call centre, then joins its room`() = runTest(dispatcher) {
        val api = CenterApi()
        val room = Room()
        val call = CallSession(api, room)

        call.ringing()
        call.answer()
        call.answer() // A second press is not a second accept.
        testScheduler.advanceUntilIdle()

        assertEquals(listOf("ws-1" to "call-1"), api.accepted)
        assertTrue(room.connected)
        assertEquals(CallPhase.Connected, call.phase.value)
    }

    @Test
    fun `hanging up an answered call ends it through the call centre`() = runTest(dispatcher) {
        val api = CenterApi()
        val call = CallSession(api, Room())
        call.ringing()
        call.answer()
        testScheduler.advanceUntilIdle()

        call.hangUp()
        testScheduler.advanceUntilIdle()

        assertEquals(listOf("ws-1" to "call-1"), api.ended)
        assertNull(api.hungUp)
    }

    /**
     * Answer, then the red button before the call centre has replied. The
     * call ended on screen stays ended: an answer that lands late must not
     * join the room and put the microphone live for somebody who hung up.
     */
    @Test
    fun `hanging up while the answer is on its way never joins the room`() = runTest(dispatcher) {
        val api = CenterApi(acceptMillis = 1_000)
        val room = Room()
        val call = CallSession(api, room)
        call.ringing()
        call.answer()
        testScheduler.advanceTimeBy(1)
        assertEquals(CallPhase.Connecting, call.phase.value)

        call.hangUp()
        testScheduler.advanceUntilIdle()

        assertEquals(CallPhase.Ended(CallOutcome.HungUp), call.phase.value)
        assertFalse(room.connected)
        // The accept may have landed; the call centre is told it is over.
        assertEquals(listOf("ws-1" to "call-1"), api.ended)
    }

    /**
     * The call centre's reject hangs up on the caller for everybody. A phone
     * declining a ring must not: the call stays on offer to the others.
     */
    @Test
    fun `declining tells the server nothing`() = runTest(dispatcher) {
        val api = CenterApi()
        val call = CallSession(api, Room())
        call.ringing()

        call.decline()
        testScheduler.advanceUntilIdle()

        assertEquals(CallPhase.Ended(CallOutcome.HungUp), call.phase.value)
        assertTrue(api.accepted.isEmpty())
        assertTrue(api.ended.isEmpty())
        assertNull(api.hungUp)
    }

    @Test
    fun `a call somebody else took first says so, not that it failed`() = runTest(dispatcher) {
        val api = CenterApi(acceptFailure = ApiError.Server(status = 409, serverMessage = "call_not_active"))
        val call = CallSession(api, Room())
        call.ringing()

        call.answer()
        testScheduler.advanceUntilIdle()

        assertEquals(CallPhase.Ended(CallOutcome.NoLongerWaiting), call.phase.value)
        // An answer, not a silence: asked once, and nothing of ours to end.
        assertEquals(1, api.accepted.size)
        assertTrue(api.ended.isEmpty())
    }

    /** The same news as a server that does not know `takeover: false` tells it to a plain operator. */
    @Test
    fun `a call that is a colleague's already says so, not that it failed`() = runTest(dispatcher) {
        val api = CenterApi(acceptFailure = ApiError.Server(status = 403, serverMessage = "call_assigned_to_another_operator"))
        val call = CallSession(api, Room())
        call.ringing()

        call.answer()
        testScheduler.advanceUntilIdle()

        assertEquals(CallPhase.Ended(CallOutcome.NoLongerWaiting), call.phase.value)
        assertTrue(api.ended.isEmpty())
    }

    /**
     * The accept went through and its answer was lost on the way back: asked
     * again, the call centre gives this operator the call they have, and the
     * caller is not left with nobody.
     */
    @Test
    fun `an accept nobody answered is asked again, and the call joined`() = runTest(dispatcher) {
        for (lost in listOf(ApiError.Transport(), ApiError.Server(status = 500, serverMessage = "accept_failed"))) {
            val api = CenterApi(acceptFailure = lost, failures = 1)
            val room = Room()
            val call = CallSession(api, room)
            call.ringing()
            call.answer()
            testScheduler.advanceUntilIdle()

            assertEquals(2, api.accepted.size)
            assertTrue(room.connected)
            assertEquals(CallPhase.Connected, call.phase.value)
            assertTrue(api.ended.isEmpty())
        }
    }

    @Test
    fun `an accept that never gets an answer ends the call with the call centre`() = runTest(dispatcher) {
        val api = CenterApi(acceptFailure = ApiError.Transport())
        val call = CallSession(api, Room())
        call.ringing()
        call.answer()
        testScheduler.advanceUntilIdle()

        assertTrue((call.phase.value as CallPhase.Ended).outcome is CallOutcome.Failed)
        assertEquals(3, api.accepted.size)
        assertEquals(listOf("ws-1" to "call-1"), api.ended)
    }

    /** Hung up between two tries: the accept is not sent again, and what it may have done is ended. */
    @Test
    fun `hanging up stops asking for the call`() = runTest(dispatcher) {
        val api = CenterApi(acceptFailure = ApiError.Transport())
        val call = CallSession(api, Room())
        call.ringing()
        call.answer()
        testScheduler.advanceTimeBy(500)

        call.hangUp()
        testScheduler.advanceUntilIdle()

        assertEquals(1, api.accepted.size)
        assertEquals(listOf("ws-1" to "call-1"), api.ended)
    }

    @Test
    fun `any other refusal is a failure with the reason`() = runTest(dispatcher) {
        val api = CenterApi(acceptFailure = ApiError.Server(status = 403, serverMessage = "operator_permission_required"))
        val call = CallSession(api, Room())
        call.ringing()

        call.answer()
        testScheduler.advanceUntilIdle()

        assertTrue((call.phase.value as CallPhase.Ended).outcome is CallOutcome.Failed)
        assertEquals(1, api.accepted.size)
        assertTrue(api.ended.isEmpty())
    }

    @Test
    fun `a ring the server stopped ends as no longer waiting, and only while it rings`() = runTest(dispatcher) {
        val call = CallSession(CenterApi(), Room())
        call.ringing()

        call.noLongerRinging()
        assertEquals(CallPhase.Ended(CallOutcome.NoLongerWaiting), call.phase.value)

        val answered = CallSession(CenterApi(), Room())
        answered.ringing()
        answered.answer()
        testScheduler.advanceUntilIdle()
        answered.noLongerRinging()
        assertEquals(CallPhase.Connected, answered.phase.value)
    }

    /**
     * Nothing stops the ring on screen — its cancel came before the screen
     * was there to hear it, or never came: it ends once its ring is no longer
     * up on this phone, and at its expiry whatever the notification says.
     */
    @Test
    fun `a ring on screen ends once its ring is gone, or at its expiry`() = runTest(dispatcher) {
        val gone = CallSession(CenterApi(), Room())
        gone.ringing()
        var ringUp = true
        gone.watchRing(expiresAtMillis = 0, ringGone = { !ringUp })
        dispatcher.scheduler.advanceTimeBy(5_000)
        dispatcher.scheduler.runCurrent()
        assertEquals(CallPhase.Ringing, gone.phase.value)
        ringUp = false
        dispatcher.scheduler.advanceTimeBy(1_500)
        dispatcher.scheduler.runCurrent()
        assertEquals(CallPhase.Ended(CallOutcome.NoLongerWaiting), gone.phase.value)

        var clock = 1_000_000L
        val expiring = CallSession(CenterApi(), Room())
        expiring.ringing()
        expiring.watchRing(expiresAtMillis = clock + 30_000, ringGone = { false }, nowMillis = { clock })
        dispatcher.scheduler.advanceTimeBy(2_000)
        dispatcher.scheduler.runCurrent()
        assertEquals(CallPhase.Ringing, expiring.phase.value)
        clock += 30_000
        dispatcher.scheduler.advanceTimeBy(1_500)
        dispatcher.scheduler.runCurrent()
        assertEquals(CallPhase.Ended(CallOutcome.NoLongerWaiting), expiring.phase.value)
    }

    /**
     * Answer pressed, the permissions still being asked for: the ring is
     * already silenced, and that is not the call gone — the accept decides.
     */
    @Test
    fun `a ring answered here is not ended by its silenced notification`() = runTest(dispatcher) {
        val api = CenterApi()
        val call = CallSession(api, Room())
        call.ringing()
        call.answerAsked()
        call.watchRing(expiresAtMillis = 0, ringGone = { true })
        dispatcher.scheduler.advanceTimeBy(3_000)
        dispatcher.scheduler.runCurrent()
        assertEquals(CallPhase.Ringing, call.phase.value)
        call.answer()
        dispatcher.scheduler.advanceUntilIdle()
        assertEquals(listOf("ws-1" to "call-1"), api.accepted)
    }

    /**
     * Accepted, and then the room's token could not be had: the call centre
     * holds the call for this operator, so it is told the call is over —
     * the caller is not left waiting, nor this operator's line busy.
     */
    @Test
    fun `an accepted call whose join fails is ended with the call centre`() = runTest(dispatcher) {
        val api = object : ServerApi by CenterApi() {
            val ended = mutableListOf<Pair<String, String>>()
            override suspend fun acceptCenterCall(workspaceId: String, callSessionId: String) {}
            override suspend fun endCenterCall(workspaceId: String, callSessionId: String) {
                ended += workspaceId to callSessionId
            }
            override suspend fun callToken(callSessionId: String, displayName: String?): CallToken =
                throw IllegalStateException("no token")
        }
        val call = CallSession(api, Room())
        call.ringing()
        call.answer()
        testScheduler.advanceUntilIdle()

        assertTrue(call.phase.value is CallPhase.Ended)
        assertEquals(listOf("ws-1" to "call-1"), api.ended)
    }
}
