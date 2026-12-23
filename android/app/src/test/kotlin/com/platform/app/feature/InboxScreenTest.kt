package com.platform.app.feature

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.platform.app.core.net.SampleApi
import com.platform.app.core.model.InboxFilter
import com.platform.app.core.model.MessagePreview
import com.platform.app.feature.inbox.InboxScreen
import com.platform.app.feature.inbox.InboxState
import com.platform.app.feature.inbox.preview
import com.platform.app.i18n.Language
import com.platform.app.i18n.Str
import com.platform.app.ui.A11y
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The inbox, on the JVM.
 *
 * Robolectric rather than an emulator, deliberately: ADR-003 §5 keeps the
 * majority of this suite off a device so CI fits inside a host that is also
 * serving the database. What genuinely needs a real IME — the keyboard tests
 * that are the hardest part of the iOS suite — is a separate job on a
 * schedule.
 *
 * The sample backend is what makes this possible with no account, no network
 * and no credentials anywhere in the test target.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class InboxScreenTest {

    @get:Rule val compose = createComposeRule()

    @Test
    fun `the open queue lists the sample conversations`() = runTest {
        val conversations = SampleApi().conversations("ws-1", InboxFilter.OPEN)
        compose.setContent {
            InboxScreen(InboxState.Loaded(conversations), Language.EN, {})
        }
        compose.onNodeWithTag(A11y.INBOX_LIST).assertIsDisplayed()
        compose.onNodeWithTag(A11y.conversationRow("c-1")).assertIsDisplayed()
    }

    @Test
    fun `a visitor who never gave a name still gets a row`() = runTest {
        val conversations = SampleApi().conversations("ws-1", InboxFilter.OPEN)
        val anonymous = conversations.first { it.id == "c-3" }
        assertEquals(null, anonymous.contact?.name)

        compose.setContent { InboxScreen(InboxState.Loaded(conversations), Language.EN, {}) }
        compose.onNodeWithTag(A11y.conversationRow("c-3")).assertIsDisplayed()
    }

    /**
     * A message that is only a photo has no body, and a preview line built
     * from the body alone comes out blank. The list endpoint ships
     * `attachment_kind` so the sentence can be rebuilt instead.
     */
    @Test
    fun `an attachment-only message previews as a sentence, not as nothing`() = runTest {
        val resolved = SampleApi().conversations("ws-1", InboxFilter.RESOLVED)
        val photo = resolved.first { it.id == "c-5" }
        assertEquals(null, photo.lastMessage?.body)

        // The name is isolated (FSI…PDI) so a Persian name cannot flip an English line.
        assertEquals("\u2068علی رضایی\u2069 sent a photo", photo.preview(Language.EN))
        assertTrue(photo.preview(Language.FA).contains("تصویر"))
        assertTrue(photo.preview(Language.TR).contains("fotoğraf"))
    }

    /** As the web panel's list: "you" is the reader alone, and everyone else is named. */
    @Test
    fun `a file is said to be yours only when you sent it`() = runTest {
        val sample = SampleApi().conversations("ws-1", InboxFilter.RESOLVED).first { it.id == "c-5" }
        fun line(message: String) = sample.copy(
            lastMessage = Json.decodeFromString(MessagePreview.serializer(), message),
        ).preview(Language.EN, myId = "u-1")

        val sara = """"sender_type":"agent","sender_id":"u-2","attachment_kind":"image""""
        assertEquals(
            "You sent a photo",
            line("""{"body":"","sender_type":"agent","sender_id":"u-1","sender_name":"Me","attachment_kind":"image"}"""),
        )
        assertEquals("\u2068Sara\u2069 sent a photo", line("""{"body":"","sender_name":"Sara",$sara}"""))
        assertEquals("\u2068Colleague\u2069 sent a photo", line("""{"body":"","sender_name":null,$sara}"""))
        assertEquals(
            "\u2068AI\u2069 sent a file",
            line("""{"body":"","sender_type":"ai","sender_id":null,"attachment_kind":"file"}"""),
        )
        // Words sent with a file are what the line says.
        assertEquals("the invoice", line("""{"body":"the invoice","sender_name":"Sara",$sara}"""))
        // The visitor's own name, which the message does not carry.
        assertEquals(
            "\u2068علی رضایی\u2069 sent a voice message",
            line("""{"body":"","sender_type":"contact","sender_id":null,"sender_name":null,"attachment_kind":"audio"}"""),
        )
    }

    /** The row says it with the operator it was handed. */
    @Test
    fun `the row knows who is signed in`() = runTest {
        val sample = SampleApi().conversations("ws-1", InboxFilter.RESOLVED).first { it.id == "c-5" }
        val mine = sample.copy(
            lastMessage = MessagePreview(senderType = "agent", senderId = "u-1", attachmentKind = "image"),
        )
        compose.setContent { InboxScreen(InboxState.Loaded(listOf(mine)), Language.EN, {}, myId = "u-1") }
        compose.onNodeWithText(Str.previewYouSentImage(Language.EN)).assertIsDisplayed()
    }

    @Test
    fun `tapping a row opens it`() = runTest {
        val conversations = SampleApi().conversations("ws-1", InboxFilter.OPEN)
        var opened: String? = null
        compose.setContent {
            InboxScreen(InboxState.Loaded(conversations), Language.EN, { opened = it.id })
        }
        compose.onNodeWithTag(A11y.conversationRow("c-2")).performClick()
        compose.waitForIdle()
        assertEquals("c-2", opened)
    }

    @Test
    fun `an empty queue says so rather than showing nothing`() {
        compose.setContent { InboxScreen(InboxState.Loaded(emptyList()), Language.FA, {}) }
        compose.onNodeWithTag(A11y.INBOX_EMPTY).assertIsDisplayed()
        // Persian, because that is the case the product ships in.
        compose.onNodeWithText(com.platform.app.i18n.Str.inboxEmptyTitle(Language.FA)).assertIsDisplayed()
    }
}
