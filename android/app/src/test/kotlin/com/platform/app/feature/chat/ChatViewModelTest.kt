package com.platform.app.feature.chat

import com.platform.app.core.model.ConversationStatus
import com.platform.app.core.model.CannedResponse
import com.platform.app.core.model.CannedText
import com.platform.app.core.model.InboxFilter
import com.platform.app.core.net.ApiError
import com.platform.app.core.net.SampleApi
import com.platform.app.core.net.ServerApi
import com.platform.app.core.sync.UnsentStore
import androidx.lifecycle.ViewModelStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import com.platform.app.i18n.Language
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * What the chat's view model decides, as against what the screen draws.
 *
 * The split matters for one of these in particular: trimming belongs here,
 * not in the composer, because the draft is hoisted so a saved reply can be
 * inserted from outside. A behaviour that sits between layers is exactly the
 * kind that gets lost, so it is pinned where it lives.
 */
@OptIn(ExperimentalCoroutinesApi::class)
// Robolectric for android.icu: the length notice formats its limit with the
// operator's digits (Format.number), which the plain JVM's stubbed android.jar
// cannot do — as TeamChatTest, which checks the same notice, already runs.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ChatViewModelTest {

    private val dispatcher = StandardTestDispatcher()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)
    @After fun tearDown() = Dispatchers.resetMain()

    private fun model(api: SampleApi = SampleApi()) =
        ChatViewModel(api) { Language.FA }

    @Test
    fun `a draft of only whitespace is never sent`() = runTest(dispatcher) {
        val api = SampleApi()
        val conversation = api.conversations("ws-1", InboxFilter.OPEN).first()
        val before = api.messages(conversation.id).size

        val chat = model(api)
        chat.open(conversation, "ws-1")
        chat.setDraft("   \n  ")
        chat.send()
        testScheduler.advanceUntilIdle()

        assertEquals(before, api.messages(conversation.id).size)
    }

    @Test
    fun `the body reaches the server trimmed`() = runTest(dispatcher) {
        val api = SampleApi()
        val conversation = api.conversations("ws-1", InboxFilter.OPEN).first()

        val chat = model(api)
        chat.open(conversation, "ws-1")
        testScheduler.advanceUntilIdle()
        chat.setDraft("  روی راهم  ")
        chat.send()
        testScheduler.advanceUntilIdle()

        assertEquals("روی راهم", api.messages(conversation.id).last().body)
    }

    /** Resolved or closed from inside, the chat hands the operator back to the list. */
    @Test
    fun `resolving or closing ends the screen and pending does not`() = runTest(dispatcher) {
        val api = SampleApi()
        val conversation = api.conversations("ws-1", InboxFilter.OPEN).first()
        val chat = model(api)
        chat.open(conversation, "ws-1")
        testScheduler.advanceUntilIdle()

        chat.setStatus(ConversationStatus.PENDING)
        testScheduler.advanceUntilIdle()
        assertEquals(false, chat.ended.value)

        for (status in listOf(ConversationStatus.RESOLVED, ConversationStatus.CLOSED)) {
            chat.setStatus(status)
            testScheduler.advanceUntilIdle()
            assertEquals(true, chat.ended.value)
            chat.endShown()
            assertEquals(false, chat.ended.value)
        }
    }

    @Test
    fun `the draft clears once the send lands`() = runTest(dispatcher) {
        val api = SampleApi()
        val conversation = api.conversations("ws-1", InboxFilter.OPEN).first()

        val chat = model(api)
        chat.open(conversation, "ws-1")
        testScheduler.advanceUntilIdle()
        chat.setDraft("first")
        chat.send()
        testScheduler.advanceUntilIdle()

        assertEquals("", chat.draft.value)
    }

    /**
     * Past the server's limit a send is refused every time, so it is never
     * made: the words stay in the box, with the reason, instead of going to
     * a bubble whose Retry could never work.
     */
    @Test
    fun `a message over the server's limit stays in the draft and is not sent`() = runTest(dispatcher) {
        val api = SampleApi()
        val conversation = api.conversations("ws-1", InboxFilter.OPEN).first()
        val before = api.messages(conversation.id).size

        val chat = model(api)
        chat.open(conversation, "ws-1")
        testScheduler.advanceUntilIdle()
        val long = "a".repeat(MAX_BODY_CHARS + 1)
        chat.setDraft(long)
        chat.send()
        testScheduler.advanceUntilIdle()

        assertEquals(before, api.messages(conversation.id).size)
        assertEquals(long, chat.draft.value)
        assertTrue(chat.notice.value != null)
    }

    @Test
    fun `a message that still holds a placeholder stays in the draft and is not sent`() = runTest(dispatcher) {
        val api = SampleApi()
        val conversation = api.conversations("ws-1", InboxFilter.OPEN).first()
        val before = api.messages(conversation.id).size

        val chat = model(api)
        chat.open(conversation, "ws-1")
        testScheduler.advanceUntilIdle()
        val typo = "Hello {{contact.nmae}}"
        chat.setDraft(typo)
        assertEquals(false, chat.draftMayGo())
        chat.send()
        chat.sendAttachment(byteArrayOf(1), "note.m4a", "audio/mp4")
        testScheduler.advanceUntilIdle()

        assertEquals(before, api.messages(conversation.id).size)
        assertEquals(typo, chat.draft.value)
        assertTrue(chat.notice.value.orEmpty().contains("{{contact.nmae}}"))

        // Put right, it goes.
        chat.setDraft("Hello")
        chat.send()
        testScheduler.advanceUntilIdle()
        assertEquals(before + 1, api.messages(conversation.id).size)
        assertEquals("", chat.draft.value)
    }

    /**
     * A saved reply is APPENDED, not substituted.
     *
     * An operator who has written half a sentence and then reaches for a
     * greeting wants both — replacing the draft would throw away what they had
     * already typed, silently.
     */
    @Test
    fun `inserting a saved reply keeps what was already written`() = runTest(dispatcher) {
        val chat = model()
        chat.setDraft("سلام،")
        chat.insertShortcut(
            CannedResponse(
                id = "cr-1", shortcut = "hi", title = "Greeting",
                body = "به {{workspace.name}} خوش آمدید.", locale = "fa",
            ),
            CannedText.Context(workspaceName = "Sample Workspace"),
        )

        val draft = chat.draft.value
        assertTrue(draft.startsWith("سلام،"))
        assertTrue(draft.contains("Sample Workspace"))
    }

    @Test
    fun `an inserted reply has its placeholders resolved on the way in`() = runTest(dispatcher) {
        val chat = model()
        chat.insertShortcut(
            CannedResponse(
                id = "cr-1", shortcut = "hi", title = "Greeting",
                body = "Hello {{contact.name}} — {{workspace.name}}", locale = "en",
            ),
            CannedText.Context(contactName = "Maryam", workspaceName = "Sample Workspace"),
        )
        assertEquals("Hello Maryam — Sample Workspace", chat.draft.value)
        // And nothing half-resolved is left behind.
        assertNotEquals(true, chat.draft.value.contains("{{"))
    }

    /**
     * The picker searches as the operator types, one request per (debounced)
     * query — and the answers do not come back in the order they were asked.
     * The list on screen is the newest query's, whichever answer is slower.
     */
    @Test
    fun `a slow answer to an older search does not replace the newer one`() = runTest(dispatcher) {
        val api = SlowSearchApi()
        val conversation = api.conversations("ws-1", InboxFilter.OPEN).first()
        val chat = ChatViewModel(api) { Language.FA }
        chat.open(conversation, "ws-1")
        testScheduler.advanceUntilIdle()

        chat.loadShortcuts("hel") // slow
        chat.loadShortcuts("hello") // fast
        testScheduler.advanceUntilIdle()

        val shown = chat.shortcuts.value as ShortcutsState.Loaded
        assertEquals(listOf("cr-hello"), shown.items.map { it.id })
    }

    /** The sample server, with a search whose shorter queries answer last. */
    private class SlowSearchApi(private val real: SampleApi = SampleApi()) : ServerApi by real {
        override suspend fun cannedResponses(workspaceId: String, locale: String, query: String): List<CannedResponse> {
            delay(if (query.length < 5) 2_000 else 10)
            return listOf(
                CannedResponse(id = "cr-$query", shortcut = query, title = query, body = query, locale = locale),
            )
        }
    }

    // MARK: - Files that did not go

    /** The scripted server, refusing every upload when told. */
    private class UploadApi : com.platform.app.testing.ScriptedApi() {
        var failing = true
        val uploads = mutableListOf<ByteArray>()

        override suspend fun uploadAttachment(
            conversationId: String?,
            workspaceId: String,
            fileName: String,
            mimeType: String,
            bytes: ByteArray,
        ): String {
            uploads += bytes
            delay(200)
            if (failing) throw ApiError.Transport()
            return "att-1"
        }
    }

    private val note = ByteArray(16) { it.toByte() }

    @Test
    fun `a voice note whose upload failed is kept whole, and Retry sends it`() = runTest(dispatcher) {
        val api = UploadApi()
        api.seed("c-1", 3)
        val chat = ChatViewModel(api) { Language.EN }
        chat.open("c-1", "ws-1")
        testScheduler.advanceUntilIdle()

        chat.sendAttachment(note, "voice-note.m4a", "audio/mp4")
        testScheduler.advanceUntilIdle()
        assertTrue(chat.unsentFile.value?.bytes.contentEquals(note))
        assertEquals(false, chat.sending.value)
        assertTrue(chat.notice.value != null)

        api.failing = false
        chat.retryFile()
        testScheduler.advanceUntilIdle()
        assertEquals(null, chat.unsentFile.value)
        assertEquals(2, api.uploads.size)
        assertEquals("att-1", (chat.chat.value as ChatState.Loaded).messages.last().attachments?.single()?.id)
    }

    @Test
    fun `a file refused for the length of its caption is kept too, and can be thrown away`() = runTest(dispatcher) {
        val api = UploadApi()
        api.seed("c-1", 3)
        val chat = ChatViewModel(api) { Language.EN }
        chat.open("c-1", "ws-1")
        testScheduler.advanceUntilIdle()

        chat.setDraft("a".repeat(MAX_BODY_CHARS + 1))
        chat.sendAttachment(note, "voice-note.m4a", "audio/mp4")
        testScheduler.advanceUntilIdle()
        assertEquals(0, api.uploads.size)
        assertTrue(chat.unsentFile.value != null)

        chat.discardFile()
        testScheduler.advanceUntilIdle()
        assertEquals(null, chat.unsentFile.value)
    }

    @Test
    fun `an upload that fails after the chat was left is offered at its next opening`() = runTest(dispatcher) {
        val api = UploadApi()
        api.seed("c-1", 3)
        api.seed("c-2", 3)
        val appScope = CoroutineScope(SupervisorJob() + dispatcher)
        val unsent = UnsentStore()
        fun visit(id: String) = ChatViewModel(api, outlive = appScope, unsent = unsent) { Language.EN }.also {
            it.open(id, "ws-1")
            testScheduler.advanceUntilIdle()
        }

        val chat = visit("c-1")
        val owner = ViewModelStore().apply { put("chat", chat) }
        chat.sendAttachment(note, "voice-note.m4a", "audio/mp4")
        testScheduler.advanceTimeBy(50)
        owner.clear()
        testScheduler.advanceUntilIdle()

        assertEquals(null, visit("c-2").unsentFile.value)
        assertTrue(visit("c-1").unsentFile.value?.bytes.contentEquals(note))
    }

    // MARK: - Pages (docs/operations/THREAD_PAGING_APPS.md)

    @Test
    fun `a long thread opens on its newest page and loads earlier pages on request`() = runTest(dispatcher) {
        val api = com.platform.app.testing.ScriptedApi()
        val rows = api.seed("c-1", 250)
        val chat = ChatViewModel(api) { Language.FA }
        chat.open("c-1", "ws-1")
        testScheduler.advanceUntilIdle()
        assertEquals(rows.takeLast(100).map { it.id }, (chat.chat.value as ChatState.Loaded).messages.map { it.id })
        assertTrue(chat.canLoadEarlier.value)

        chat.loadEarlier()
        testScheduler.advanceUntilIdle()
        assertEquals(200, (chat.chat.value as ChatState.Loaded).messages.size)
        assertTrue(chat.canLoadEarlier.value)
        assertEquals(false, chat.loadingEarlier.value)

        chat.loadEarlier()
        testScheduler.advanceUntilIdle()
        assertEquals(rows.map { it.id }, (chat.chat.value as ChatState.Loaded).messages.map { it.id })
        assertEquals(false, chat.canLoadEarlier.value)
        // At the start, asking again asks the server nothing.
        val asked = api.olderReads.size
        chat.loadEarlier()
        testScheduler.advanceUntilIdle()
        assertEquals(asked, api.olderReads.size)
    }
}
