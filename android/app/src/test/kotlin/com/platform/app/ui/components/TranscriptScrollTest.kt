package com.platform.app.ui.components

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.isDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.unit.dp
import com.platform.app.core.model.Message
import com.platform.app.core.model.SenderType
import com.platform.app.core.model.SupportConversation
import com.platform.app.core.model.SupportItem
import com.platform.app.core.model.TeamMessage
import com.platform.app.feature.chat.ChatScreen
import com.platform.app.feature.chat.ChatState
import com.platform.app.feature.support.SupportTranscript
import com.platform.app.feature.team.TeamThreadScreen
import com.platform.app.feature.team.TeamThreadState
import com.platform.app.i18n.Language
import com.platform.app.ui.A11y
import org.junit.Assert.assertFalse
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.Instant

/**
 * The three transcripts — a visitor's, a colleague's and the support team's —
 * follow the newest message, and let go when the operator reads back.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class TranscriptScrollTest {

    @get:Rule val compose = createComposeRule()

    private val start = Instant.parse("2026-01-05T09:00:00Z")

    private fun teamWindow(from: Int, size: Int = 40) = TeamThreadState.Loaded(
        (from until from + size).map {
            TeamMessage(id = "m-$it", senderId = if (it % 2 == 0) "me" else "u-2", body = "message $it", createdAt = start.plusSeconds(it * 60L))
        },
    )

    private fun supportWindow(from: Int, size: Int = 40) = (from until from + size).map {
        SupportItem(id = "m-$it", conversationId = "s-1", body = "message $it", createdAt = start.plusSeconds(it * 60L))
    }

    private fun row(index: Int) = compose.onNodeWithTag(A11y.messageRow("m-$index"))

    /** What a finger does; the transcript is the operator's until something new arrives. */
    private fun dragBack(transcript: String) {
        compose.onNodeWithTag(transcript).performTouchInput { swipeDown() }
        compose.waitForIdle()
    }

    /** What a screen reader does: the list's own scroll action, no finger involved. */
    private fun scrollBackByAction(transcript: String) {
        compose.onNodeWithTag(transcript).performSemanticsAction(SemanticsActions.ScrollBy) { it(0f, -900f) }
        compose.waitForIdle()
    }

    /**
     * The server answers with the newest messages up to a limit, so in a long
     * thread each new one pushes the oldest out and the count never changes.
     */
    @Test
    fun `a new message in a full colleague thread comes into view after a drag`() {
        var state by mutableStateOf(teamWindow(from = 0))
        compose.setContent { Box(Modifier.size(320.dp, 480.dp)) { TeamThreadScreen(state, me = "me", language = Language.EN) } }
        compose.waitForIdle()
        dragBack(A11y.TEAM_TRANSCRIPT)
        assertFalse(row(39).isDisplayed())

        state = teamWindow(from = 1)
        compose.waitForIdle()

        row(40).assertIsDisplayed()
    }

    @Test
    fun `a new message in a full support thread comes into view after a drag`() {
        var items by mutableStateOf(supportWindow(from = 0))
        compose.setContent { Support(items) }
        compose.waitForIdle()
        dragBack(A11y.SUPPORT_TRANSCRIPT)
        assertFalse(row(39).isDisplayed())

        items = supportWindow(from = 1)
        compose.waitForIdle()

        row(40).assertIsDisplayed()
    }

    @Test
    fun `a screen reader can read back through a visitor chat`() {
        val messages = (0 until 40).map {
            Message(
                id = "m-$it", conversationId = "c-1", senderType = SenderType.CONTACT,
                body = "message $it", createdAt = start.plusSeconds(it * 60L),
            )
        }
        compose.setContent {
            Box(Modifier.size(320.dp, 480.dp)) { ChatScreen(ChatState.Loaded(messages), Language.EN, {}) }
        }
        compose.waitForIdle()
        row(39).assertIsDisplayed()

        scrollBackByAction(A11y.CHAT_TRANSCRIPT)

        assertFalse(row(39).isDisplayed())
    }

    @Test
    fun `a screen reader can read back through a colleague thread`() {
        compose.setContent {
            Box(Modifier.size(320.dp, 480.dp)) { TeamThreadScreen(teamWindow(from = 0), me = "me", language = Language.EN) }
        }
        compose.waitForIdle()
        row(39).assertIsDisplayed()

        scrollBackByAction(A11y.TEAM_TRANSCRIPT)

        assertFalse(row(39).isDisplayed())
    }

    @Test
    fun `a screen reader can read back through a support thread`() {
        val items = supportWindow(from = 0)
        compose.setContent { Support(items) }
        compose.waitForIdle()
        row(39).assertIsDisplayed()

        scrollBackByAction(A11y.SUPPORT_TRANSCRIPT)

        assertFalse(row(39).isDisplayed())
    }

    @androidx.compose.runtime.Composable
    private fun Support(items: List<SupportItem>) {
        Box(Modifier.size(320.dp, 480.dp)) {
            SupportTranscript(
                conversations = listOf(SupportConversation(id = "s-1", createdAt = start)),
                items = items,
                pending = emptyList(),
                language = Language.EN,
                ratingBusy = emptySet(),
                loadAttachment = null,
                myAvatarUrl = null,
                onRetryMessage = {},
                onRate = { _, _, _ -> },
            )
        }
    }
}
