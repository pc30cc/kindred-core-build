package com.platform.app.feature.team

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.platform.app.core.net.SampleApi
import com.platform.app.i18n.Language
import com.platform.app.i18n.Str
import com.platform.app.i18n.StrAndroid
import com.platform.app.ui.A11y
import kotlinx.coroutines.Dispatchers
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
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import com.platform.app.core.model.ColleaguesResponse
import com.platform.app.core.model.TeamMessage
import com.platform.app.core.model.TeamThreadResponse
import com.platform.app.core.net.ApiError
import com.platform.app.core.net.ServerApi
import com.platform.app.core.sync.UnsentStore
import androidx.lifecycle.ViewModelStore
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import org.junit.Assert.assertFalse
import com.platform.app.core.sync.TeamSignal
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import java.time.Instant

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class TeamChatTest {

    @get:Rule val compose = createComposeRule()

    private val dispatcher = StandardTestDispatcher()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)
    @After fun tearDown() = Dispatchers.resetMain()

    private fun list(api: SampleApi = SampleApi()) = ColleaguesViewModel(api) { Language.FA }
    private fun thread(api: SampleApi = SampleApi()) = TeamThreadViewModel(api) { Language.FA }

    private fun ids(state: ColleaguesState) =
        (state as ColleaguesState.Loaded).colleagues.map { it.userId }

    // MARK: - The list

    @Test
    fun `binding loads the team`() = runTest(dispatcher) {
        val colleagues = list()
        colleagues.bind("ws-1")
        testScheduler.advanceUntilIdle()

        assertEquals(listOf("u-2", "u-3", "u-4", "u-9"), ids(colleagues.state.value))
    }

    @Test
    fun `search reaches the name and the address`() = runTest(dispatcher) {
        val colleagues = list()
        colleagues.bind("ws-1")
        testScheduler.advanceUntilIdle()

        colleagues.setQuery("reza")
        assertEquals(listOf("u-2"), ids(colleagues.state.value))

        // The colleague with no name at all, findable only by address.
        colleagues.setQuery("NEWCOMER@")
        assertEquals(listOf("u-9"), ids(colleagues.state.value))
    }

    /** As for the contacts: a team never read is not an empty team. */
    @Test
    fun `a search or a badge over a team never read leaves the failure alone`() = runTest(dispatcher) {
        val real = SampleApi()
        val colleagues = ColleaguesViewModel(
            object : ServerApi by real {
                override suspend fun colleagues(workspaceId: String): ColleaguesResponse = throw ApiError.Transport()
            },
        ) { Language.FA }
        colleagues.bind("ws-1")
        testScheduler.advanceUntilIdle()
        assertTrue(colleagues.state.value is ColleaguesState.Failed)

        colleagues.setQuery("")
        colleagues.markRead("u-2")
        assertTrue(colleagues.state.value is ColleaguesState.Failed)
    }

    /**
     * The badge goes as the thread opens, not one refresh later. The server is
     * told separately; this is only so an operator does not watch a count they
     * have just read sit there.
     */
    @Test
    fun `opening a thread clears its badge straight away`() = runTest(dispatcher) {
        val colleagues = list()
        colleagues.bind("ws-1")
        testScheduler.advanceUntilIdle()
        assertEquals(2, colleagues.colleague("u-2")?.unread)

        colleagues.markRead("u-2")
        assertEquals(0, colleagues.colleague("u-2")?.unread)
        // And nobody else was touched.
        assertEquals(4, ids(colleagues.state.value).size)
        assertEquals(1, colleagues.colleague("u-4")?.unread)
    }

    /** A colleague who sent a photo has not sent you nothing. */
    @Test
    fun `an attachment-only message previews as what it is`() = runTest {
        val team = SampleApi().colleagues("ws-1").colleagues
        val photo = team.first { it.userId == "u-3" }
        assertEquals(null, photo.lastMessage?.body)

        assertEquals(Str.photo(Language.FA), photo.preview(Language.FA))
        assertEquals(Str.photo(Language.EN), photo.preview(Language.EN))
    }

    /** No name at all: `displayName` falls through to the address. */
    @Test
    fun `a colleague with no name is shown by their address`() = runTest {
        val newcomer = SampleApi().colleagues("ws-1").colleagues.first { it.userId == "u-9" }
        assertEquals(null, newcomer.fullName)
        assertEquals("newcomer@example.org", newcomer.displayName)
    }

    // MARK: - The thread

    @Test
    fun `opening a thread loads it and learns who we are`() = runTest(dispatcher) {
        val api = SampleApi()
        val team = thread(api)
        team.open("ws-1", "u-2")
        testScheduler.advanceUntilIdle()

        assertTrue(team.state.value is TeamThreadState.Loaded)
        // From the server, not from the session: it is how a message is known
        // to be ours, and two sources for that is one drift.
        assertNotEquals(null, team.me.value)
    }

    @Test
    fun `a draft of only whitespace is never sent`() = runTest(dispatcher) {
        val api = SampleApi()
        val team = thread(api)
        team.open("ws-1", "u-2")
        testScheduler.advanceUntilIdle()
        val before = (team.state.value as TeamThreadState.Loaded).messages.size

        team.setDraft("   \n ")
        team.send()
        testScheduler.advanceUntilIdle()

        assertEquals(before, (team.state.value as TeamThreadState.Loaded).messages.size)
    }

    @Test
    fun `the body reaches the server trimmed, and the draft clears`() = runTest(dispatcher) {
        val api = SampleApi()
        val team = thread(api)
        team.open("ws-1", "u-2")
        testScheduler.advanceUntilIdle()

        team.setDraft("  بررسی می‌کنم  ")
        team.send()
        testScheduler.advanceUntilIdle()

        val sent = (team.state.value as TeamThreadState.Loaded).messages.last()
        assertEquals("بررسی می‌کنم", sent.body)
        assertEquals("", team.draft.value)
    }

    /**
     * A send must not blank the transcript.
     *
     * Reloading through `Loading` would throw the thread away and put a
     * placeholder where the operator's own message had just appeared — which
     * is the difference between `load` and `reload` in the model.
     */
    @Test
    fun `sending never puts the thread back into loading`() = runTest(dispatcher) {
        val api = SampleApi()
        val team = thread(api)
        team.open("ws-1", "u-2")
        testScheduler.advanceUntilIdle()

        team.setDraft("سلام")
        team.send()
        // Mid-flight, before the reload has landed.
        assertTrue(team.state.value is TeamThreadState.Loaded)
        testScheduler.advanceUntilIdle()
        assertTrue(team.state.value is TeamThreadState.Loaded)
    }

    // MARK: - Sends that outlive the thread, and those that fail

    /** The sample server, slow to take anything, and refusing it when told. */
    private class SlowApi(private val real: SampleApi = SampleApi()) : ServerApi by real {
        var failing = false
        val uploads = mutableListOf<String>()
        val sent = mutableListOf<String>()

        /** Every try, with the id it went under. */
        val names = mutableListOf<Pair<String, String>>()
        var readMarks = 0

        override suspend fun uploadAttachment(
            conversationId: String?,
            workspaceId: String,
            fileName: String,
            mimeType: String,
            bytes: ByteArray,
        ): String {
            uploads += fileName
            delay(200)
            if (failing) throw ApiError.Transport()
            return "att-$fileName"
        }

        override suspend fun sendTeamMessage(
            workspaceId: String, recipientId: String, body: String, clientMessageId: String, attachmentId: String?,
        ) {
            names += (attachmentId ?: body) to clientMessageId
            delay(200)
            if (failing) throw ApiError.Transport()
            sent += attachmentId ?: body
        }

        override suspend fun markTeamThreadRead(workspaceId: String, peerId: String) {
            readMarks++
        }
    }

    private val outlive = CoroutineScope(SupervisorJob() + dispatcher)
    private val unsent = UnsentStore()

    /** An open thread, with the store that clears it as leaving the screen does. */
    private fun visit(api: ServerApi): Pair<TeamThreadViewModel, ViewModelStore> {
        val team = TeamThreadViewModel(api, outlive, unsent) { Language.FA }
        val owner = ViewModelStore().apply { put("thread", team) }
        team.open("ws-1", "u-2")
        dispatcher.scheduler.advanceUntilIdle()
        return team to owner
    }

    private fun settle() = dispatcher.scheduler.advanceUntilIdle()

    @Test
    fun `words added while a message is on its way are the next one`() = runTest(dispatcher) {
        val (team, _) = visit(SlowApi())
        team.setDraft("سلام")
        team.send()
        testScheduler.advanceTimeBy(50)
        team.setDraft("سلام فردا هستی؟")
        settle()
        assertEquals("فردا هستی؟", team.draft.value)
    }

    @Test
    fun `a file and a text on their way arrive although the thread was left`() = runTest(dispatcher) {
        val api = SlowApi()
        val (team, owner) = visit(api)
        val marks = api.readMarks
        team.setDraft("سلام")
        team.send()
        // Picked before the text has gone: it waits its turn, it is not dropped.
        team.sendAttachment(ByteArray(4), "a.pdf", "application/pdf")
        testScheduler.advanceTimeBy(50)
        owner.clear()
        settle()

        assertEquals(listOf("سلام", "att-a.pdf"), api.sent)
        assertEquals("nobody is looking: nothing more is marked read", marks, api.readMarks)
    }

    @Test
    fun `what failed after the thread was left is offered at its next opening`() = runTest(dispatcher) {
        val api = SlowApi()
        val (team, owner) = visit(api)
        api.failing = true
        team.setDraft("سلام")
        team.send()
        team.sendAttachment(ByteArray(4), "a.pdf", "application/pdf")
        testScheduler.advanceTimeBy(50)
        owner.clear()
        settle()

        val (again, _) = visit(api)
        assertEquals("سلام", again.draft.value)
        assertTrue(again.sendFailed.value)
        assertEquals("a.pdf", again.unsentFile.value?.fileName)

        // Another colleague's thread has nothing waiting.
        val other = TeamThreadViewModel(api, outlive, unsent) { Language.FA }
        other.open("ws-1", "u-3")
        settle()
        assertEquals("", other.draft.value)
        assertEquals(null, other.unsentFile.value)

        api.failing = false
        again.retryFile()
        settle()
        assertEquals(listOf("att-a.pdf"), api.sent)
        assertEquals(null, again.unsentFile.value)
    }

    @Test
    fun `a file that failed is kept, and goes with Retry or away with Delete`() = runTest(dispatcher) {
        val api = SlowApi().apply { failing = true }
        val (team, _) = visit(api)
        team.sendAttachment(ByteArray(4), "voice-note.m4a", "audio/mp4")
        settle()
        assertEquals("voice-note.m4a", team.unsentFile.value?.fileName)
        assertFalse(team.sending.value)

        team.retryFile()
        team.retryFile()
        testScheduler.runCurrent()
        assertEquals("on its way, not waiting", null, team.unsentFile.value)
        settle()
        assertEquals("two taps, one more try", 2, api.uploads.size)
        assertEquals("voice-note.m4a", team.unsentFile.value?.fileName)

        team.discardFile()
        settle()
        assertEquals(null, team.unsentFile.value)
        assertEquals(emptyList<String>(), api.sent)
    }

    /** The first try may have arrived with only its answer lost: the server knows a repeat by its id. */
    @Test
    fun `a message tried again unchanged keeps its id, a changed one and the next one do not`() = runTest(dispatcher) {
        val api = SlowApi().apply { failing = true }
        val (team, _) = visit(api)
        fun say(text: String): String {
            team.setDraft(text)
            team.send()
            settle()
            return api.names.last().second
        }
        val first = say("سلام")
        assertTrue("8 to 64 characters, as the server asks", first.length in 8..64)
        assertEquals(first, say("سلام"))
        assertNotEquals(first, say("سلام فردا"))

        val last = say("سلام")
        api.failing = false
        assertEquals(last, say("سلام"))
        assertNotEquals("the same words once more are a message of their own", last, say("سلام"))
        assertEquals(listOf("سلام", "سلام"), api.sent)

        // One that failed and was taken out of the box: written again, it is another.
        api.failing = true
        val dropped = say("باشه")
        team.setDraft("")
        assertNotEquals(dropped, say("باشه"))
    }

    @Test
    fun `what failed after the thread was left keeps its id, a file too`() = runTest(dispatcher) {
        val api = SlowApi()
        val (team, owner) = visit(api)
        api.failing = true
        team.setDraft("سلام")
        team.send()
        testScheduler.advanceTimeBy(50)
        owner.clear()
        settle()
        val (again, _) = visit(api)
        api.failing = false
        again.send()
        settle()
        assertEquals(2, api.names.size)
        assertEquals(1, api.names.toSet().size)

        // Uploaded, and then its message fails: tried again, it is the same message.
        api.names.clear()
        again.sendAttachment(ByteArray(4), "a.pdf", "application/pdf")
        testScheduler.advanceTimeBy(250)
        api.failing = true
        settle()
        api.failing = false
        again.retryFile()
        settle()
        assertEquals(1, api.uploads.size)
        assertEquals(2, api.names.size)
        assertEquals(1, api.names.toSet().size)
        again.sendAttachment(ByteArray(4), "a.pdf", "application/pdf")
        settle()
        assertEquals("the same file picked again is another message", 2, api.names.toSet().size)
    }

    /** A send still waiting when the session ends is nobody's to make, or to keep. */
    @Test
    fun `a sign-out takes what was waiting with it`() = runTest(dispatcher) {
        val api = SlowApi()
        val (team, _) = visit(api)
        team.setDraft("سلام")
        team.send()
        team.sendAttachment(ByteArray(4), "a.pdf", "application/pdf")
        testScheduler.advanceTimeBy(50)
        api.failing = true
        unsent.clear()
        settle()

        assertEquals(emptyList<String>(), api.uploads)
        assertEquals(emptyList<String>(), api.sent)
        assertTrue(unsent.files.value.isEmpty() && unsent.texts.value.isEmpty())
    }

    // MARK: - Realtime

    /** The sample server, counting what it is asked — and with a message on its way when told. */
    private class CountingApi(private val real: SampleApi = SampleApi()) : ServerApi by real {
        var threadReads = 0
        var listReads = 0
        var readMarks = 0
        var incoming: TeamMessage? = null

        override suspend fun teamThread(workspaceId: String, peerId: String): TeamThreadResponse {
            threadReads++
            val base = real.teamThread(workspaceId, peerId)
            return incoming?.let { base.copy(messages = base.messages + it) } ?: base
        }

        override suspend fun colleagues(workspaceId: String): ColleaguesResponse {
            listReads++
            return real.colleagues(workspaceId)
        }

        override suspend fun markTeamThreadRead(workspaceId: String, peerId: String) {
            readMarks++
        }
    }

    @Test
    fun `a message in the open thread is shown at once, not at the next poll, and is marked read`() = runTest(dispatcher) {
        val api = CountingApi()
        val team = TeamThreadViewModel(api) { Language.FA }
        team.open("ws-1", "u-2")
        testScheduler.advanceUntilIdle()
        val readsBefore = api.threadReads
        val marksBefore = api.readMarks

        val signals = MutableSharedFlow<TeamSignal>(extraBufferCapacity = 4)
        val poll = backgroundScope.launch { team.pollWhileVisible(signals) }
        testScheduler.runCurrent()

        api.incoming = TeamMessage(id = "tm-new", senderId = "u-2", recipientId = "u-1", body = "هستی؟", createdAt = Instant.now())
        // News from another thread is not this one's.
        signals.emit(TeamSignal("ws-1", "team_message", senderId = "u-9", recipientId = "u-1"))
        testScheduler.advanceTimeBy(1_000)
        testScheduler.runCurrent()
        assertEquals(readsBefore, api.threadReads)

        signals.emit(TeamSignal("ws-1", "team_message", senderId = "u-2", recipientId = "u-1"))
        testScheduler.advanceTimeBy(1_000)
        testScheduler.runCurrent()
        // Nine seconds before the poll would have.
        assertEquals(readsBefore + 1, api.threadReads)
        assertEquals("هستی؟", (team.state.value as TeamThreadState.Loaded).messages.last().body)
        assertTrue("what came in while on screen was left unread", api.readMarks > marksBefore)
        poll.cancel()
    }

    /**
     * An upload can take minutes: what the colleague writes meanwhile is read
     * as it arrives, and what is on its way still ends up there, once.
     */
    @Test
    fun `the thread is read while a send is on its way`() = runTest(dispatcher) {
        val real = SampleApi()
        val upload = CompletableDeferred<Unit>()
        val answer = CompletableDeferred<Unit>()
        var incoming: TeamMessage? = null
        val team = TeamThreadViewModel(
            object : ServerApi by real {
                override suspend fun teamThread(workspaceId: String, peerId: String): TeamThreadResponse {
                    val base = real.teamThread(workspaceId, peerId)
                    return incoming?.let { base.copy(messages = base.messages + it) } ?: base
                }

                override suspend fun uploadAttachment(
                    conversationId: String?, workspaceId: String, fileName: String, mimeType: String, bytes: ByteArray,
                ): String {
                    upload.await()
                    return real.uploadAttachment(conversationId, workspaceId, fileName, mimeType, bytes)
                }

                override suspend fun sendTeamMessage(
                    workspaceId: String, recipientId: String, body: String, clientMessageId: String, attachmentId: String?,
                ) {
                    real.sendTeamMessage(workspaceId, recipientId, body, clientMessageId, attachmentId)
                    answer.await()
                }
            },
        ) { Language.FA }
        fun messages() = (team.state.value as TeamThreadState.Loaded).messages
        team.open("ws-1", "u-2")
        testScheduler.advanceUntilIdle()
        val before = messages().size

        val poll = backgroundScope.launch { team.pollWhileVisible() }
        team.sendAttachment(ByteArray(4), "a.pdf", "application/pdf")
        incoming = TeamMessage(id = "tm-new", senderId = "u-2", recipientId = "u-1", body = "هستی؟", createdAt = Instant.now())
        testScheduler.advanceTimeBy(11_000)
        assertTrue(team.sending.value)
        assertTrue("held back until the upload ends", messages().any { it.id == "tm-new" })

        // Stored, but its answer still on the way: read as it is, not twice.
        upload.complete(Unit)
        testScheduler.advanceTimeBy(11_000)
        assertTrue(team.sending.value)
        assertEquals(before + 2, messages().size)
        answer.complete(Unit)
        testScheduler.runCurrent()
        assertFalse(team.sending.value)
        assertEquals(before + 2, messages().size)
        poll.cancel()
    }

    /**
     * Back on screen — through the notification a message raised while the
     * phone was in a pocket — the thread is read at once. Nobody was
     * listening for the signal while it was paused, and the notification
     * has just been cleared: the message must be there, and read.
     */
    @Test
    fun `coming back to the thread reads it at once, and the first showing does not read it twice`() = runTest(dispatcher) {
        val api = CountingApi()
        val team = TeamThreadViewModel(api) { Language.FA }
        team.open("ws-1", "u-2")
        testScheduler.advanceUntilIdle()
        val readsAfterOpen = api.threadReads

        // First time on screen: open's own load was the read.
        val first = backgroundScope.launch { team.pollWhileVisible() }
        testScheduler.runCurrent()
        assertEquals(readsAfterOpen, api.threadReads)
        first.cancel()

        // Paused; a message arrives; the operator taps its notification.
        api.incoming = TeamMessage(id = "tm-away", senderId = "u-2", recipientId = "u-1", body = "کجایی؟", createdAt = Instant.now())
        val marksBefore = api.readMarks
        val again = backgroundScope.launch { team.pollWhileVisible() }
        testScheduler.runCurrent()

        assertEquals(readsAfterOpen + 1, api.threadReads)
        assertEquals("کجایی؟", (team.state.value as TeamThreadState.Loaded).messages.last().body)
        assertTrue("what the notification announced was left unread", api.readMarks > marksBefore)
        again.cancel()
    }

    /**
     * A poll asked for before a send, and answered after the send's own read:
     * what it holds is older, and the message just sent stays on screen.
     */
    @Test
    fun `an older read answered last does not take back the message just sent`() = runTest(dispatcher) {
        val real = SampleApi()
        var held: CompletableDeferred<Unit>? = null
        val team = TeamThreadViewModel(
            object : ServerApi by real {
                override suspend fun teamThread(workspaceId: String, peerId: String): TeamThreadResponse {
                    val then = real.teamThread(workspaceId, peerId)
                    held?.also { held = null }?.await()
                    return then
                }
            },
        ) { Language.FA }
        fun bodies() = (team.state.value as TeamThreadState.Loaded).messages.map { it.body }
        team.open("ws-1", "u-2")
        testScheduler.advanceUntilIdle()

        // Back on screen: that is a read at once.
        backgroundScope.launch { team.pollWhileVisible() }.also { testScheduler.runCurrent() }.cancel()
        val slow = CompletableDeferred<Unit>()
        held = slow
        val poll = backgroundScope.launch { team.pollWhileVisible() }
        testScheduler.runCurrent()
        team.setDraft("رسید")
        team.send()
        testScheduler.advanceTimeBy(1_000)
        assertEquals("رسید", bodies().last())

        slow.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("رسید", bodies().last())
        poll.cancel()
    }

    /** Retry over a failure, while a poll asked for before it is still on its way and brings the thread. */
    @Test
    fun `a read that fails leaves the thread another read has brought`() = runTest(dispatcher) {
        val real = SampleApi()
        val answers = ArrayDeque(List(4) { CompletableDeferred<Boolean>() })
        val waiting = answers.toList()
        val team = TeamThreadViewModel(
            object : ServerApi by real {
                override suspend fun teamThread(workspaceId: String, peerId: String): TeamThreadResponse =
                    if (answers.removeFirst().await()) real.teamThread(workspaceId, peerId) else throw ApiError.Transport()
            },
        ) { Language.FA }
        team.open("ws-1", "u-2")
        waiting[0].complete(false)
        testScheduler.runCurrent()
        assertTrue(team.state.value is TeamThreadState.Failed)

        val poll = backgroundScope.launch { team.pollWhileVisible() }
        testScheduler.advanceTimeBy(10_001)
        team.retry()
        testScheduler.runCurrent()
        waiting[1].complete(true)
        testScheduler.runCurrent()
        waiting[2].complete(false)
        testScheduler.runCurrent()
        assertTrue(team.state.value is TeamThreadState.Loaded)
        poll.cancel()
    }

    @Test
    fun `the colleague list follows the team channel, and polls when it hears nothing`() = runTest(dispatcher) {
        val api = CountingApi()
        val list = ColleaguesViewModel(api) { Language.FA }
        list.bind("ws-1")
        testScheduler.advanceUntilIdle()
        val before = api.listReads

        val signals = MutableSharedFlow<TeamSignal>(extraBufferCapacity = 4)
        val follow = backgroundScope.launch { list.followWhileVisible("ws-1", signals) }
        testScheduler.runCurrent()
        // As it comes on screen.
        assertEquals(before + 1, api.listReads)

        signals.emit(TeamSignal("ws-1", "team_message", senderId = "u-2", recipientId = "u-1"))
        testScheduler.advanceTimeBy(1_000)
        testScheduler.runCurrent()
        assertEquals(before + 2, api.listReads)
        assertTrue("a quiet re-read never blanks the list", list.state.value is ColleaguesState.Loaded)

        // A server with no realtime: the console's twenty seconds.
        testScheduler.advanceTimeBy(TEAM_LIST_POLL_MS)
        testScheduler.runCurrent()
        assertEquals(before + 3, api.listReads)
        follow.cancel()
    }

    // MARK: - The screens

    @Test
    fun `the list draws a row per colleague`() = runTest {
        val team = SampleApi().colleagues("ws-1").colleagues
        compose.setContent { ColleaguesScreen(ColleaguesState.Loaded(team), Language.FA, {}) }

        compose.onNodeWithTag(A11y.COLLEAGUES_LIST).assertIsDisplayed()
        compose.onNodeWithTag(A11y.colleagueRow("u-2")).assertIsDisplayed()
        compose.onNodeWithTag(A11y.colleagueRow("u-9")).assertIsDisplayed()
    }

    @Test
    fun `chats come first, newest on top, then the colleagues nobody has written to, by name`() {
        fun at(minutes: Long) = com.platform.app.core.model.Colleague.LastTeamMessage(body = "x", createdAt = java.time.Instant.now().minusSeconds(minutes * 60))
        val team = listOf(
            com.platform.app.core.model.Colleague(userId = "old", fullName = "Old", lastMessage = at(600)),
            com.platform.app.core.model.Colleague(userId = "zed", fullName = "Zed"),
            com.platform.app.core.model.Colleague(userId = "new", fullName = "New", lastMessage = at(5)),
            com.platform.app.core.model.Colleague(userId = "amy", fullName = "Amy"),
        )
        val (chats, others) = groups(team)
        assertEquals(listOf("new", "old"), chats.map { it.userId })
        assertEquals(listOf("amy", "zed"), others.map { it.userId })
    }

    @Test
    fun `the two groups are headed when there are both`() = runTest {
        val team = SampleApi().colleagues("ws-1").colleagues
        compose.setContent { ColleaguesScreen(ColleaguesState.Loaded(team), Language.FA, {}) }

        compose.onNodeWithText(StrAndroid.colleaguesChats(Language.FA)).assertIsDisplayed()
        compose.onNodeWithText(StrAndroid.colleaguesStartChat(Language.FA)).assertIsDisplayed()
        // The admin is marked as one.
        compose.onNodeWithText(StrAndroid.colleagueRole(Language.FA, "admin")!!).assertIsDisplayed()
    }

    @Test
    fun `tapping a colleague opens their thread`() = runTest {
        val team = SampleApi().colleagues("ws-1").colleagues
        var opened: String? = null
        compose.setContent {
            ColleaguesScreen(ColleaguesState.Loaded(team), Language.FA, { opened = it.userId })
        }
        compose.onNodeWithTag(A11y.colleagueRow("u-3")).performClick()
        compose.waitForIdle()

        assertEquals("u-3", opened)
    }

    @Test
    fun `an empty team says so`() {
        compose.setContent { ColleaguesScreen(ColleaguesState.Loaded(emptyList()), Language.FA, {}) }

        compose.onNodeWithTag(A11y.COLLEAGUES_EMPTY).assertIsDisplayed()
        compose.onNodeWithText(Str.colleaguesEmptyTitle(Language.FA)).assertIsDisplayed()
    }

    @Test
    fun `the transcript draws a bubble per message`() = runTest {
        val api = SampleApi()
        val response = api.teamThread("ws-1", "u-2")
        compose.setContent {
            TeamThreadScreen(
                TeamThreadState.Loaded(response.messages),
                me = response.me,
                language = Language.FA,
            )
        }

        compose.onNodeWithTag(A11y.TEAM_TRANSCRIPT).assertIsDisplayed()
        response.messages.forEach {
            compose.onNodeWithTag(A11y.messageRow(it.id)).assertIsDisplayed()
        }
    }

    /**
     * A thread whose `me` never arrived would otherwise draw every message as
     * incoming — which is wrong but survivable, and must not crash.
     */
    @Test
    fun `a transcript with no me still renders`() = runTest {
        val response = SampleApi().teamThread("ws-1", "u-2")
        compose.setContent {
            TeamThreadScreen(TeamThreadState.Loaded(response.messages), me = null, language = Language.FA)
        }
        compose.onNodeWithTag(A11y.TEAM_TRANSCRIPT).assertIsDisplayed()
    }
}
