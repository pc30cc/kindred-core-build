package com.platform.app.feature.chat

import com.platform.app.core.cache.MemoryCacheStore
import com.platform.app.core.model.AiState
import com.platform.app.core.model.InboxFilter
import com.platform.app.core.model.SayNowVoice
import com.platform.app.core.net.ApiError
import com.platform.app.core.sync.SyncGraph
import com.platform.app.i18n.Language
import com.platform.app.i18n.StrAndroid
import com.platform.app.testing.ScriptedApi
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * "Send with AI": one dictation is one message for the visitor and one
 * charge, however many times its answer is lost on the way back.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class SayNowTest {

    private val dispatcher = StandardTestDispatcher()
    private val appScope = CoroutineScope(SupervisorJob() + dispatcher)

    private class DictationApi : ScriptedApi() {
        val ids = mutableListOf<String>()
        var failure: Throwable? = null
        var whileWriting: () -> Unit = {}

        override suspend fun aiSayNow(conversationId: String, body: String, voice: SayNowVoice, clientMessageId: String) {
            ids += clientMessageId
            whileWriting()
            failure?.let { throw it }
        }
    }

    private val api = DictationApi().apply {
        threads["c-1"] = mutableListOf()
        put(InboxFilter.AI, row("c-1").copy(aiState = AiState.AI_MANAGED.wire))
    }

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() {
        appScope.cancel()
        Dispatchers.resetMain()
    }

    private fun TestScope.chat() =
        ChatViewModel(api, SyncGraph.inMemory(api, MemoryCacheStore(), appScope, clock = { api.now })) { Language.EN }.also {
            it.open("c-1", "ws-1")
            testScheduler.advanceUntilIdle()
        }

    private fun TestScope.dictate(chat: ChatViewModel, text: String) {
        chat.setDraft(text)
        chat.sayNow()
        testScheduler.advanceUntilIdle()
    }

    @Test
    fun `a dictation repeated after a lost answer keeps its id`() = runTest(dispatcher) {
        val chat = chat()
        api.failure = ApiError.Transport()
        dictate(chat, "We ship on Monday")
        assertEquals("We ship on Monday", chat.draft.value)

        api.failure = null
        chat.sayNow()
        testScheduler.advanceUntilIdle()

        assertEquals(2, api.ids.size)
        assertEquals(1, api.ids.toSet().size)
        assertTrue(api.ids[0].length in 8..64)
        assertEquals("", chat.draft.value)
    }

    @Test
    fun `other words, another voice or a second dictation is a new one`() = runTest(dispatcher) {
        val chat = chat()
        api.failure = ApiError.Transport()
        dictate(chat, "We ship on Monday")
        dictate(chat, "We ship on Tuesday")
        chat.setSayNowVoice(SayNowVoice.ASSISTANT)
        api.failure = null
        dictate(chat, "We ship on Tuesday")
        // Delivered: the same words again are said again.
        dictate(chat, "We ship on Tuesday")

        assertEquals(4, api.ids.size)
        assertEquals(4, api.ids.toSet().size)
    }

    /** The AI takes a while, and the box stays open: only the words it was given leave it. */
    @Test
    fun `words added while the AI writes are the next message, without the ones it was given`() = runTest(dispatcher) {
        val chat = chat()
        api.whileWriting = { chat.setDraft("We ship on Monday and ask for their number") }
        dictate(chat, "We ship on Monday")
        assertEquals("and ask for their number", chat.draft.value)
    }

    /**
     * The answer was lost and the message showed up in the thread anyway, so
     * the operator empties the box. Later the same words are wanted again.
     */
    @Test
    fun `the same words after the box was emptied are said again`() = runTest(dispatcher) {
        val chat = chat()
        api.failure = ApiError.Transport()
        dictate(chat, "One moment, please")
        chat.setDraft("")
        api.failure = null
        dictate(chat, "One moment, please")

        assertEquals(2, api.ids.toSet().size)
    }

    /**
     * The AI handed the conversation over in the meantime. Nothing was sent:
     * the words stay, and the row is read again so that the composer becomes
     * the operator's own.
     */
    @Test
    fun `a conversation the AI no longer holds keeps the words and turns into the operator's`() = runTest(dispatcher) {
        val chat = chat()
        assertTrue(ComposerCapabilities.resolve(chat.conversation.value).isAiManaged)

        api.remove(InboxFilter.AI, "c-1")
        api.put(InboxFilter.OPEN, api.row("c-1").copy(aiState = AiState.HUMAN_ACTIVE.wire))
        api.failure = ApiError.Server(409, "not_ai_managed")
        dictate(chat, "We ship on Monday")

        assertEquals("We ship on Monday", chat.draft.value)
        assertEquals(StrAndroid.notAiManaged(Language.EN), chat.notice.value)
        assertEquals(false, ComposerCapabilities.resolve(chat.conversation.value).isAiManaged)
        assertEquals(false, chat.sending.value)
    }
}
