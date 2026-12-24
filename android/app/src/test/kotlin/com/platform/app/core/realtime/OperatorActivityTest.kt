package com.platform.app.core.realtime

import com.platform.app.core.Diag
import com.platform.app.core.net.ApiError
import com.platform.app.testing.ScriptedApi
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

/** The operator's beats: chat routing counts them as here by these alone. */
@OptIn(ExperimentalCoroutinesApi::class)
class OperatorActivityTest {

    private val api = ScriptedApi()

    private fun TestScope.beat() {
        advanceTimeBy(OperatorActivity.BEAT_MS)
        runCurrent()
    }

    @Test
    fun `a beat every two minutes says whether the screen was touched since the last`() = runTest {
        val activity = OperatorActivity(api, backgroundScope, Diag.Silent)
        backgroundScope.launch { activity.run("ws-1") }
        runCurrent()
        // Coming to the front counts; then only a touch does.
        assertEquals(listOf("ws-1 touched"), api.activity)
        beat()
        activity.noteInteraction()
        beat()
        beat()
        assertEquals(listOf("ws-1 touched", "ws-1 idle", "ws-1 touched", "ws-1 idle"), api.activity)
    }

    @Test
    fun `leaving the front ends this stretch, and the next one has a name of its own`() = runTest {
        val activity = OperatorActivity(api, backgroundScope, Diag.Silent)
        val first = backgroundScope.launch { activity.run("ws-1") }
        runCurrent()
        first.cancel()
        runCurrent()
        backgroundScope.launch { activity.run("ws-1") }
        runCurrent()

        assertEquals(listOf("ws-1 touched", "ws-1 left", "ws-1 touched"), api.activity)
        val (beat, leave, next) = api.activitySources
        assertEquals(beat, leave)
        assertTrue(next != beat)
        // The shape the server takes for a source (operatorPresence.ts).
        assertTrue(Regex("^[A-Za-z0-9_-]{8,64}$").matches(beat))
    }

    @Test
    fun `a failed beat keeps the touch for the next`() = runTest {
        val activity = OperatorActivity(api, backgroundScope, Diag.Silent)
        api.failBeats = ApiError.Transport(IOException("offline"))
        backgroundScope.launch { activity.run("ws-1") }
        runCurrent()
        api.failBeats = null
        beat()
        assertEquals(listOf("ws-1 touched", "ws-1 touched"), api.activity)
    }
}
