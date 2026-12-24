package com.platform.app.feature.email

import android.view.View
import android.view.ViewGroup
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebView
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import com.platform.app.core.model.EmailAddress
import com.platform.app.core.model.EmailFolder
import com.platform.app.core.model.EmailMailFolder
import com.platform.app.core.model.EmailMailbox
import com.platform.app.core.model.EmailMessageView
import com.platform.app.core.model.EmailThreadResponse
import com.platform.app.core.model.EmailThreadSummary
import com.platform.app.core.model.EmailThreadsResponse
import com.platform.app.core.net.ApiError
import com.platform.app.core.net.SampleApi
import com.platform.app.core.net.ServerApi
import com.platform.app.i18n.Format
import com.platform.app.i18n.Language
import com.platform.app.i18n.Str
import com.platform.app.i18n.StrEmail
import com.platform.app.ui.A11y
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class EmailTest {

    @get:Rule val compose = createComposeRule()

    private val dispatcher = StandardTestDispatcher()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)
    @After fun tearDown() = Dispatchers.resetMain()

    private fun inbox(api: SampleApi = SampleApi()) = EmailInboxViewModel(api) { Language.FA }
    private fun thread(api: ServerApi = SampleApi()) = EmailThreadViewModel(api) { Language.FA }

    private fun ids(state: EmailInboxState) =
        (state as EmailInboxState.Loaded).threads.map { it.id }

    // MARK: - The mailbox

    @Test
    fun `binding loads the threads and names the mailbox`() = runTest(dispatcher) {
        val email = inbox()
        email.bind("ws-1")
        testScheduler.advanceUntilIdle()

        assertEquals(listOf("t-1", "t-2"), ids(email.state.value))
        assertEquals("support@example.org", email.mailbox.value)
        assertFalse(email.notConnected.value)
    }

    @Test
    fun `search reaches the subject, the snippet and the participants`() = runTest(dispatcher) {
        val email = inbox()
        email.bind("ws-1")
        testScheduler.advanceUntilIdle()

        email.setQuery("INVOICE")
        assertEquals(listOf("t-1"), ids(email.state.value))

        email.setQuery("تلگرام")
        assertEquals(listOf("t-2"), ids(email.state.value))

        // Nobody's subject or snippet carries this; only the address does.
        email.setQuery("billing@example.com")
        assertEquals(listOf("t-1"), ids(email.state.value))
    }

    /**
     * Unbolding is local. Opening the thread is what tells the server it was
     * read, and saying so twice would be two requests for one act.
     */
    @Test
    fun `opening a thread unbolds its row straight away`() = runTest(dispatcher) {
        val email = inbox()
        email.bind("ws-1")
        testScheduler.advanceUntilIdle()
        assertEquals(false, email.thread("t-1")?.isRead)

        email.markReadLocally("t-1")
        assertEquals(true, email.thread("t-1")?.isRead)
        // And nobody else moved.
        assertEquals(listOf("t-1", "t-2"), ids(email.state.value))
    }

    // MARK: - One thread

    @Test
    fun `opening a thread shows its subject before the trail arrives`() = runTest(dispatcher) {
        val api = SampleApi()
        val known = api.emailThreads("ws-1").first { it.id == "t-1" }

        val model = thread(api)
        model.open("ws-1", "t-1", known)
        // Nothing advanced: the summary the list already had is on screen
        // rather than a blank bar that fills in a second later.
        assertEquals(known.subject, model.thread.value?.subject)
        assertTrue(model.state.value is EmailThreadState.Loading)

        testScheduler.advanceUntilIdle()
        assertTrue(model.state.value is EmailThreadState.Loaded)
    }

    /**
     * A reply goes to the last person who wrote IN — which is what "reply"
     * means to anyone who has used a mail client, and not the same as "the
     * first address on the thread".
     */
    @Test
    fun `a reply is addressed to whoever wrote in last`() = runTest(dispatcher) {
        val api = SampleApi()
        val model = thread(api)
        model.open("ws-1", "t-1", api.emailThreads("ws-1").first())
        testScheduler.advanceUntilIdle()

        assertEquals(listOf("billing@example.com"), model.recipients("support@example.org"))
    }

    /** A thread nobody has answered: the server names only its sender, the mailbox. */
    @Test
    fun `a reply in a thread we only sent to goes to whoever the mail went to`() = runTest(dispatcher) {
        val own = "support@example.org"
        val real = SampleApi()
        val api = object : ServerApi by real {
            override suspend fun emailThread(workspaceId: String, threadId: String, mailbox: String?, mailFolder: String?) =
                EmailThreadResponse(
                    thread = EmailThreadSummary(threadId, participants = listOf(EmailAddress(own)), isRead = true),
                    messages = listOf(
                        EmailMessageView("m-1", direction = "outbound", fromAddress = own, toAddresses = listOf(EmailAddress("deniz@example.com"))),
                    ),
                )
        }
        val model = thread(api)
        model.open("ws-1", "t-1", known = null)
        testScheduler.advanceUntilIdle()

        assertEquals(listOf("deniz@example.com"), model.recipients(own))
    }

    /** On an unsteady network the mail being read stays; a first read that fails still says so. */
    @Test
    fun `a mail on screen stays when it cannot be read again`() = runTest(dispatcher) {
        var offline = false
        val real = SampleApi()
        val api = object : ServerApi by real {
            override suspend fun emailThread(workspaceId: String, threadId: String, mailbox: String?, mailFolder: String?) =
                if (offline) throw ApiError.Server(503, null) else real.emailThread(workspaceId, threadId, mailbox, mailFolder)
        }
        val model = thread(api)
        model.open("ws-1", "t-1", known = null)
        testScheduler.advanceUntilIdle()
        val read = model.state.value
        assertTrue(read is EmailThreadState.Loaded)

        offline = true
        model.reloadQuietly()
        testScheduler.advanceUntilIdle()
        assertEquals(read, model.state.value)

        model.retry()
        testScheduler.advanceUntilIdle()
        assertTrue(model.state.value is EmailThreadState.Failed)
    }

    @Test
    fun `a draft of only whitespace is never sent`() = runTest(dispatcher) {
        val api = SampleApi()
        val model = thread(api)
        model.open("ws-1", "t-1", api.emailThreads("ws-1").first())
        testScheduler.advanceUntilIdle()
        val before = (model.state.value as EmailThreadState.Loaded).messages.size

        model.setDraft("   \n  ")
        model.send(mailbox = "support@example.org")
        testScheduler.advanceUntilIdle()

        assertEquals(before, (model.state.value as EmailThreadState.Loaded).messages.size)
        assertFalse(model.sendFailed.value)
    }

    @Test
    fun `words typed while a reply is on its way are the next one`() = runTest(dispatcher) {
        val api = SampleApi()
        val model = thread(api)
        model.open("ws-1", "t-1", api.emailThreads("ws-1").first())
        testScheduler.advanceUntilIdle()

        model.setDraft("Done")
        model.send(mailbox = "support@example.org")
        model.setDraft("Done, and Friday?")
        testScheduler.advanceUntilIdle()
        assertEquals(", and Friday?", model.draft.value)
    }

    @Test
    fun `sending clears the draft`() = runTest(dispatcher) {
        val api = SampleApi()
        val model = thread(api)
        model.open("ws-1", "t-1", api.emailThreads("ws-1").first())
        testScheduler.advanceUntilIdle()

        model.setDraft("  Received, thank you.  ")
        model.send(mailbox = "support@example.org")
        testScheduler.advanceUntilIdle()

        assertEquals("", model.draft.value)
        assertFalse(model.sendFailed.value)
    }

    /**
     * A thread read before and marked unread since: its kept copy is shown
     * without asking for it again, and the server still learns it was read.
     */
    @Test
    fun `opening an unread thread from its kept copy tells the server it was read`() = runTest(dispatcher) {
        val real = SampleApi()
        val read = mutableListOf<Pair<String, Boolean>>()
        val api = object : ServerApi by real {
            override suspend fun setEmailThreadRead(workspaceId: String, threadId: String, isRead: Boolean, mailbox: String?) {
                read += threadId to isRead
            }
        }
        val email = EmailInboxViewModel(api) { Language.EN }
        email.bind("ws-1")
        testScheduler.advanceUntilIdle()
        email.rememberThread(null, real.emailThread("ws-1", "t-1").let { it.copy(thread = email.thread("t-1")!!) })
        assertEquals(false, email.thread("t-1")?.isRead)

        // As the thread's screen opens it.
        val known = email.openRow("t-1")
        assertEquals(true, email.thread("t-1")?.isRead)
        val cached = email.cachedThread("t-1", null, known?.version)
        assertTrue(cached != null)
        val model = thread(api)
        model.open("ws-1", "t-1", known, cached = cached)
        testScheduler.advanceUntilIdle()

        assertTrue(model.state.value is EmailThreadState.Loaded)
        assertEquals(listOf("t-1" to true), read)
    }

    /** The quoted date is read by somebody else, on another day. */
    @Test
    fun `a forwarded mail says its date in full, never as today or yesterday`() {
        val thread = com.platform.app.core.model.EmailThreadSummary(id = "t-9", subject = "Invoice")
        val now = java.time.Instant.now()
        for (language in listOf(Language.EN, Language.FA, Language.TR)) {
            for (sentAt in listOf(now, now.minusSeconds(86_400))) {
                val mail = com.platform.app.core.model.EmailMessageView(id = "m", fromAddress = "a@b.c", textBody = "Text", sentAt = sentAt)
                val body = EmailComposeViewModel.prefill(EmailReplyMode.FORWARD, thread, listOf(mail), null, language).body
                assertTrue(body, body.contains("${StrEmail.date(language)}: ${Format.fullDate(sentAt, language)}"))
                assertFalse(body, body.contains(Format.dayHeader(sentAt, language)))
            }
        }
    }

    /** The star flips under the thumb; the request follows. */
    @Test
    fun `starring is optimistic`() = runTest(dispatcher) {
        val api = SampleApi()
        val known = api.emailThreads("ws-1").first { it.id == "t-2" }
        assertEquals(false, known.isStarred)

        val model = thread(api)
        model.open("ws-1", "t-2", known)
        model.toggleStar()
        // Before the scheduler has run anything.
        assertTrue(model.isStarred)
    }

    // MARK: - The screens

    @Test
    fun `the list draws a row per thread`() = runTest {
        val threads = SampleApi().emailThreads("ws-1")
        compose.setContent { EmailInboxScreen(EmailInboxState.Loaded(threads), Language.FA, {}) }

        compose.onNodeWithTag(A11y.EMAIL_LIST).assertIsDisplayed()
        compose.onNodeWithTag(A11y.emailRow("t-1")).assertIsDisplayed()
        compose.onNodeWithTag(A11y.emailRow("t-2")).assertIsDisplayed()
    }

    @Test
    fun `tapping a row opens the thread`() = runTest {
        val threads = SampleApi().emailThreads("ws-1")
        var opened: String? = null
        compose.setContent {
            EmailInboxScreen(EmailInboxState.Loaded(threads), Language.FA, { opened = it.id })
        }
        compose.onNodeWithTag(A11y.emailRow("t-2")).performClick()
        compose.waitForIdle()

        assertEquals("t-2", opened)
    }

    /**
     * "No mailbox connected" is a setup step, not a failure, and must not look
     * like an empty mailbox. Retrying cannot fix the first.
     */
    @Test
    fun `a workspace with no mailbox is told how to get one, not shown an empty inbox`() {
        compose.setContent {
            EmailInboxScreen(
                EmailInboxState.Loaded(emptyList()),
                Language.FA,
                {},
                notConnected = true,
            )
        }
        compose.onNodeWithTag(A11y.EMAIL_NOT_CONNECTED).assertIsDisplayed()
        compose.onNodeWithText(Str.emailNotConnectedTitle(Language.FA)).assertIsDisplayed()
    }

    /**
     * A workspace whose mailboxes come and go, the way the server says it:
     * with none connected its thread list is an empty page, not a refusal.
     */
    private class MailboxesApi(var connected: Boolean, private val real: SampleApi = SampleApi()) : ServerApi by real {
        var threads = listOf(EmailThreadSummary("t-1"))
        override suspend fun emailMailboxes(workspaceId: String) =
            if (connected) listOf(EmailMailbox("gmail", "support@example.org", "connected", 0)) else emptyList()
        override suspend fun emailThreadsPage(
            workspaceId: String,
            folder: EmailFolder,
            search: String?,
            before: String?,
            mailbox: String?,
            mailFolder: String?,
        ) = EmailThreadsResponse(if (connected) threads else emptyList())
        override suspend fun emailFolders(workspaceId: String, mailbox: String?): List<EmailMailFolder> =
            if (connected) EmailMailFolder.FALLBACK else throw ApiError.Server(409, "email_not_connected")
    }

    @Test
    fun `with no mailbox connected the set-up step is shown, and the mail once one is`() = runTest(dispatcher) {
        val api = MailboxesApi(connected = false)
        val email = EmailInboxViewModel(api) { Language.FA }
        email.bind("ws-1")
        testScheduler.advanceUntilIdle()
        assertTrue(email.notConnected.value)
        assertEquals(emptyList<String>(), ids(email.state.value))

        // Asked again, it is still so.
        email.refresh()
        testScheduler.advanceUntilIdle()
        assertTrue(email.notConnected.value)
        assertFalse(email.refreshing.value)

        // Connected on the web, and back in the app.
        api.connected = true
        email.refreshMailboxes()
        testScheduler.advanceUntilIdle()
        assertFalse(email.notConnected.value)
        assertEquals("gmail", email.provider.value)
        assertEquals(listOf("t-1"), ids(email.state.value))

        // Disconnected: nothing read from it stays.
        email.rememberThread("gmail", api.emailThread("ws-1", "t-1", null, null))
        api.connected = false
        email.refreshMailboxes()
        testScheduler.advanceUntilIdle()
        assertTrue(email.notConnected.value)
        assertEquals(emptyList<String>(), ids(email.state.value))
        assertEquals(null, email.cachedThread("t-1", "gmail", api.emailThread("ws-1", "t-1", null, null).thread.version))

        // The same mailbox again.
        api.connected = true
        email.refreshMailboxes()
        testScheduler.advanceUntilIdle()
        assertFalse(email.notConnected.value)
        assertEquals(listOf("t-1"), ids(email.state.value))
    }

    /** The inbox's menu counts the mailboxes before the mailbox is opened. */
    @Test
    fun `mailboxes counted before the list is opened decide the empty state`() = runTest(dispatcher) {
        val none = EmailInboxViewModel(MailboxesApi(connected = false)) { Language.FA }
        none.track("ws-1")
        testScheduler.advanceUntilIdle()
        none.bind("ws-1")
        testScheduler.advanceUntilIdle()
        assertTrue(none.notConnected.value)

        val empty = EmailInboxViewModel(MailboxesApi(connected = true).apply { threads = emptyList() }) { Language.FA }
        empty.track("ws-1")
        testScheduler.advanceUntilIdle()
        empty.bind("ws-1")
        testScheduler.advanceUntilIdle()
        assertFalse(empty.notConnected.value)
        assertEquals(emptyList<String>(), ids(empty.state.value))
    }

    @Test
    fun `a connected but empty mailbox says something else`() {
        compose.setContent {
            EmailInboxScreen(EmailInboxState.Loaded(emptyList()), Language.FA, {})
        }
        compose.onNodeWithTag(A11y.EMAIL_EMPTY).assertIsDisplayed()
        compose.onNodeWithText(Str.emailEmptyTitle(Language.FA)).assertIsDisplayed()
    }

    // MARK: - Loading

    /** Opening the mailbox says it is on its way, rather than showing nothing and then everything. */
    @Test
    fun `while the mailbox is read the screen says so`() {
        compose.setContent { EmailInboxScreen(EmailInboxState.Loading, Language.FA, {}) }
        compose.onNodeWithTag(A11y.EMAIL_LOADING).assertIsDisplayed()
        compose.onNodeWithText(StrEmail.loadingMail(Language.FA)).assertIsDisplayed()
    }

    /** A background re-read keeps the list on screen and shows only a thin bar above it. */
    @Test
    fun `a re-read in the background keeps the list and shows a bar`() = runTest {
        val threads = SampleApi().emailThreads("ws-1")
        compose.setContent { EmailInboxScreen(EmailInboxState.Loaded(threads), Language.FA, {}, syncing = true) }
        compose.onNodeWithTag(A11y.EMAIL_SYNCING).assertIsDisplayed()
        compose.onNodeWithTag(A11y.EMAIL_LIST).assertIsDisplayed()
        compose.onAllNodesWithTag(A11y.EMAIL_LOADING).assertCountEquals(0)
    }

    @Test
    fun `the list's re-read is over once it lands`() = runTest(dispatcher) {
        val email = inbox()
        email.bind("ws-1")
        assertTrue(email.syncing.value)
        testScheduler.advanceUntilIdle()
        assertFalse(email.syncing.value)
        assertTrue(email.state.value is EmailInboxState.Loaded)
    }

    /**
     * The screen's search box says "" as it opens. That must not replace the
     * loader with an empty list — "no mail" — until the mail arrives.
     */
    @Test
    fun `an empty search while the mailbox is read keeps the loader`() = runTest(dispatcher) {
        val email = inbox()
        email.bind("ws-1")
        email.setQuery("")
        email.setStarredLocally("t-1", true)
        email.markReadLocally("t-1")
        assertTrue(email.state.value is EmailInboxState.Loading)
        testScheduler.advanceUntilIdle()
        assertTrue(ids(email.state.value).isNotEmpty())
    }

    @Test
    fun `the folder menu shows a loader until its folders arrive`() {
        compose.setContent { EmailFolderDrawer(Language.FA, emptyList(), selected = "inbox", onSelect = {}, loading = true) }
        compose.onNodeWithTag(A11y.EMAIL_FOLDERS_LOADING).assertIsDisplayed()
    }

    /** A menu that could not be read still has the inbox in it, not a loader that never ends. */
    @Test
    fun `folders that cannot be read fall back to the inbox`() = runTest(dispatcher) {
        val api = object : com.platform.app.core.net.ServerApi by SampleApi() {
            override suspend fun emailFolders(workspaceId: String, mailbox: String?): List<com.platform.app.core.model.EmailMailFolder> =
                throw java.io.IOException("offline")
        }
        val email = EmailInboxViewModel(api) { Language.FA }
        email.bind("ws-1")
        testScheduler.advanceUntilIdle()
        assertEquals(com.platform.app.core.model.EmailMailFolder.FALLBACK, email.folders.value)
    }

    @Test
    fun `opening a thread says it is opening`() {
        compose.setContent {
            EmailThreadScreen(EmailThreadState.Loading, thread = null, language = Language.FA)
        }
        compose.onNodeWithTag(A11y.EMAIL_LOADING).assertIsDisplayed()
        compose.onNodeWithText(StrEmail.openingMail(Language.FA)).assertIsDisplayed()
    }

    @Test
    fun `the thread is one page with every message on it`() = runTest {
        val api = SampleApi()
        val response = api.emailThread("ws-1", "t-1")
        compose.setContent {
            EmailThreadScreen(
                EmailThreadState.Loaded(response.messages),
                thread = response.thread,
                language = Language.FA,
            )
        }

        // The page is built off the main thread.
        compose.waitUntil(timeoutMillis = 10_000) { compose.onAllNodesWithTag(A11y.EMAIL_THREAD).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag(A11y.EMAIL_THREAD).assertIsDisplayed()
        val page = EmailReader.document(response.thread.subject, response.messages, mailbox = null, language = Language.FA)
        assertTrue(page.contains("Please find attached the invoice for September."))
        assertTrue(page.contains("We&#39;ll process it today."))
    }

    /**
     * Android ends a page's renderer when it is short of memory; the view
     * left behind never draws again, so another takes its place.
     */
    @Test
    fun `a page whose renderer is gone is drawn again in a new view`() {
        lateinit var root: View
        compose.setContent {
            root = LocalView.current
            EmailReaderView("<p>Hello</p>", Language.FA, onAttachment = {}, loadInline = { null })
        }
        fun page(): WebView {
            compose.waitForIdle()
            return webView(root)!!
        }
        val first = page()

        repeat(3) {
            val gone = page()
            compose.runOnUiThread { assertTrue(gone.webViewClient.onRenderProcessGone(gone, rendererGone(crashed = false))) }
            assertTrue(gone !== page())
            assertTrue(shadowOf(gone).wasDestroyCalled())
            assertEquals("<p>Hello</p>", shadowOf(page()).lastLoadDataWithBaseURL.data)
        }
        assertTrue(first !== page())

        // A page that brings its renderer down is tried once more, then only when asked.
        repeat(2) {
            val gone = page()
            compose.runOnUiThread { assertTrue(gone.webViewClient.onRenderProcessGone(gone, rendererGone(crashed = true))) }
        }
        compose.onNodeWithText(StrEmail.pageFailed(Language.FA)).assertIsDisplayed()
        assertEquals(null, webView(root))
        compose.onNodeWithText(Str.retry(Language.FA)).performClick()
        assertEquals("<p>Hello</p>", shadowOf(page()).lastLoadDataWithBaseURL.data)
    }

    private fun rendererGone(crashed: Boolean) = object : RenderProcessGoneDetail() {
        override fun didCrash() = crashed
        override fun rendererPriorityAtExit() = 0
    }

    private fun webView(view: View): WebView? = when (view) {
        is WebView -> view
        is ViewGroup -> (0 until view.childCount).firstNotNullOfOrNull { webView(view.getChildAt(it)) }
        else -> null
    }

    /**
     * A mail written only in HTML is the common case, and showing its markup
     * would be showing the operator the tags.
     */
    @Test
    fun `an HTML-only message is shown as text`() = runTest {
        val html = SampleApi().emailThread("ws-1", "t-1").messages.first { it.id == "em-2" }
        assertEquals(null, html.textBody)

        val body = html.displayBody
        assertTrue(body.contains("Thanks"))
        assertTrue(body.contains("process it today"))
        assertFalse(body.contains("<"))
        // And the entities are resolved, not left as &mdash; and &#39;.
        assertFalse(body.contains("&"))
    }

    @Test
    fun `a thread with no subject is named rather than left blank`() = runTest {
        val untitled = SampleApi().emailThreads("ws-1").first().copy(subject = "")
        val page = EmailReader.document(untitled.subject, emptyList(), mailbox = null, language = Language.FA, snippet = untitled.lastMessageSnippet)
        assertTrue(page.contains(EmailReader.escape(Str.emailNoSubject(Language.FA))))
    }

    // MARK: - Folders

    @Test
    fun `the folder menu lists the mailbox's folders and labels, and a tap picks one`() = runTest {
        val folders = SampleApi().emailFolders("ws-1")
        var picked: String? = null
        compose.setContent {
            EmailFolderDrawer(Language.FA, folders, selected = "inbox", onSelect = { picked = it })
        }

        compose.onNodeWithText(StrEmail.folderName(Language.FA, "inbox")!!).assertIsDisplayed()
        compose.onNodeWithText(StrEmail.folderName(Language.FA, "sent")!!).assertIsDisplayed()
        // The inbox's unread count stands beside it.
        compose.onNodeWithTag(A11y.emailMailFolder("inbox")).assertTextContains(Format.number(1, Language.FA))

        compose.onNodeWithTag(A11y.EMAIL_DRAWER).performScrollToNode(hasTestTag(A11y.emailMailFolder("label:Label_news")))
        compose.onNodeWithText("خبرنامه‌ها").assertIsDisplayed()
        compose.onNodeWithTag(A11y.emailMailFolder("label:Label_news")).performClick()
        assertEquals("label:Label_news", picked)
    }

    @Test
    fun `a row names its sender, not the header they came in`() {
        val google = com.platform.app.core.model.EmailThreadSummary(
            id = "g-1",
            subject = "Security alert",
            participants = listOf(com.platform.app.core.model.EmailAddress("\"Google\" <no-reply@accounts.google.example>")),
        )
        compose.setContent { EmailInboxScreen(EmailInboxState.Loaded(listOf(google)), Language.FA, {}) }

        compose.onNodeWithText("Google").assertIsDisplayed()
        assertEquals(0, compose.onAllNodesWithText("no-reply", substring = true).fetchSemanticsNodes().size)
    }

    @Test
    fun `in Persian a row is still laid out left to right - the face on the left, the star on the right`() = runTest {
        val threads = SampleApi().emailThreads("ws-1")
        compose.setContent {
            androidx.compose.runtime.CompositionLocalProvider(
                androidx.compose.ui.platform.LocalLayoutDirection provides androidx.compose.ui.unit.LayoutDirection.Rtl,
            ) {
                EmailInboxScreen(EmailInboxState.Loaded(threads), Language.FA, {})
            }
        }
        val row = compose.onNodeWithTag(A11y.emailRow("t-1")).fetchSemanticsNode().boundsInRoot
        val star = compose.onNodeWithTag(A11y.emailStar("t-1"), useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        assertTrue("the star is on the right", star.left > row.center.x)
    }

    @Test
    fun `in Sent a row says whom the mail is to`() = runTest {
        val sent = SampleApi().emailThreadsPage("ws-1", com.platform.app.core.model.EmailFolder.INBOX, null, null, mailFolder = "sent").threads.single()
        compose.setContent {
            EmailInboxScreen(EmailInboxState.Loaded(listOf(sent)), Language.FA, {}, mailFolder = "sent")
        }
        compose.onNodeWithText("${StrEmail.to(Language.FA)}: \u2068ceo@example.com\u2069").assertIsDisplayed()
    }

    // MARK: - Mailboxes, counts, and following them live

    @Test
    fun `every mailbox is counted, and another one is shown on request`() = runTest(dispatcher) {
        val email = inbox()
        email.bind("ws-1")
        testScheduler.advanceUntilIdle()

        assertEquals(listOf("gmail", "yahoo"), email.mailboxes.value.map { it.provider })
        assertEquals(2, email.unread.value)
        assertEquals("gmail", email.provider.value)

        email.selectMailbox("yahoo")
        testScheduler.advanceUntilIdle()
        assertEquals(listOf("y-1"), ids(email.state.value))
        assertEquals("sales@example.org", email.mailbox.value)
    }

    @Test
    fun `opening an unread thread takes it off the count`() = runTest(dispatcher) {
        val email = inbox()
        email.bind("ws-1")
        testScheduler.advanceUntilIdle()

        email.markReadLocally("t-1")
        assertEquals(1, email.unread.value)
        assertEquals(0, email.mailboxes.value.first { it.provider == "gmail" }.unread)
    }

    /**
     * New mail: the signal says only that the mailbox changed. What changed
     * is asked of the server by id, from the list's cursor, and the list and
     * any open thread with new messages read again.
     */
    @Test
    fun `a mailbox change reads what changed since the cursor, then the list`() = runTest(dispatcher) {
        val signals = kotlinx.coroutines.flow.MutableSharedFlow<com.platform.app.core.sync.EmailSignal>()
        val api = object : com.platform.app.core.net.ServerApi by SampleApi() {
            var pages = 0
            val asked = mutableListOf<String>()
            override suspend fun emailThreadsPage(
                workspaceId: String,
                folder: com.platform.app.core.model.EmailFolder,
                search: String?,
                before: String?,
                mailbox: String?,
                mailFolder: String?,
            ) = com.platform.app.core.model.EmailThreadsResponse(
                threads = listOf(com.platform.app.core.model.EmailThreadSummary("t-${++pages}")),
                historyId = "10$pages",
            )
            override suspend fun emailChanges(workspaceId: String, since: String, mailbox: String?) =
                com.platform.app.core.model.EmailChanges(historyId = "200", threadIds = listOf("t-1", "t-9"), contentThreadIds = listOf("t-1")).also { asked += since }
        }
        val email = EmailInboxViewModel(api, signals) { Language.FA }
        val changed = mutableListOf<Set<String>?>()
        backgroundScope.launch { email.threadChanges.collect { changed += it } }
        email.bind("ws-1")
        testScheduler.advanceUntilIdle()
        assertEquals(1, api.pages)

        signals.emit(com.platform.app.core.sync.EmailSignal("ws-1", "gmail", "200"))
        testScheduler.advanceUntilIdle()

        assertEquals(listOf("101"), api.asked)
        assertEquals(listOf<Set<String>?>(setOf("t-1")), changed)
        assertEquals(2, api.pages)
        assertTrue(email.consumeStale("t-1"))
        assertFalse(email.consumeStale("t-1"))
    }

    @Test
    fun `a thread read before is not asked for again while its content is unchanged`() = runTest(dispatcher) {
        val email = inbox()
        val response = SampleApi().emailThread("ws-1", "t-1")
        email.rememberThread("gmail", response)

        assertEquals(response, email.cachedThread("t-1", "gmail", response.thread.version))
        // A new message is a new version: read again.
        assertEquals(null, email.cachedThread("t-1", "gmail", response.thread.copy(messageCount = 9).version))
    }
}
