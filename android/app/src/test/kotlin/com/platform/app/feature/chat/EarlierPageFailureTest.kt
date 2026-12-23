package com.platform.app.feature.chat

import android.os.Looper
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.test.swipeUp
import com.platform.app.core.model.MessagesPage
import com.platform.app.core.model.OlderCursor
import com.platform.app.core.net.ApiError
import com.platform.app.i18n.Language
import com.platform.app.testing.ScriptedApi
import com.platform.app.ui.A11y
import kotlinx.coroutines.delay
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.Duration

/**
 * A page of earlier messages that cannot be read is asked for once per
 * arrival at the top: the screen and its model together, because the asking
 * is the screen's and the failure the model's.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class EarlierPageFailureTest {

    @get:Rule val compose = createComposeRule()

    /** Older pages take a moment, longer than a frame, and are refused while [failing]. */
    private class SlowPages : ScriptedApi() {
        var failing = true
        var asked = 0

        override suspend fun messagesPage(conversationId: String, cursor: String?, limit: Int?, before: OlderCursor?): MessagesPage {
            if (before != null) {
                asked++
                delay(60)
                if (failing) throw ApiError.Server(503, null)
            }
            return super.messagesPage(conversationId, cursor, limit, before)
        }
    }

    private fun pass(ms: Long) = repeat((ms / 20).toInt()) {
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(20))
        compose.waitForIdle()
    }

    @Test
    fun `a page that fails is not asked for again until the operator scrolls to the top again`() {
        val api = SlowPages()
        api.seed("c-1", 150)
        val chat = ChatViewModel(api) { Language.EN }
        compose.setContent {
            val state by chat.chat.collectAsState()
            val more by chat.canLoadEarlier.collectAsState()
            val loading by chat.loadingEarlier.collectAsState()
            val failed by chat.earlierFailed.collectAsState()
            ChatScreen(
                state,
                Language.EN,
                {},
                canLoadEarlier = more,
                loadingEarlier = loading,
                onLoadEarlier = chat::loadEarlier,
                earlierFailed = failed,
                onTopMoved = chat::topMoved,
            )
        }
        compose.runOnIdle { chat.open("c-1", "ws-1") }
        pass(1_000)
        val transcript = compose.onNodeWithTag(A11y.CHAT_TRANSCRIPT)

        var swipes = 0
        while (api.asked == 0 && swipes++ < 60) {
            transcript.performTouchInput { swipeDown() }
            pass(100)
        }
        pass(2_000)
        assertEquals("one arrival at the top, one request", 1, api.asked)
        assertTrue("the failure is said", chat.notice.value != null)

        // Down and up again, with the server back: the page is read.
        api.failing = false
        repeat(2) { transcript.performTouchInput { swipeUp() }; pass(300) }
        swipes = 0
        while (api.asked == 1 && swipes++ < 20) {
            transcript.performTouchInput { swipeDown() }
            pass(300)
        }
        pass(1_000)
        assertEquals(2, api.asked)
        assertEquals(150, (chat.chat.value as ChatState.Loaded).messages.size)
    }
}
