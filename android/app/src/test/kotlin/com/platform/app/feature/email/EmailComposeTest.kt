package com.platform.app.feature.email

import com.platform.app.core.model.EmailAddress
import com.platform.app.core.model.EmailBody
import com.platform.app.core.model.EmailDraft
import com.platform.app.core.model.EmailFolder
import com.platform.app.core.model.EmailMailFolder
import com.platform.app.core.model.EmailMessageView
import com.platform.app.core.model.EmailThreadSummary
import com.platform.app.core.model.EmailThreadsResponse
import com.platform.app.core.model.StagedEmailAttachment
import com.platform.app.core.net.ApiError
import com.platform.app.core.net.SampleApi
import com.platform.app.core.net.ServerApi
import com.platform.app.i18n.Language
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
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
 * The composer's addressing, and the mailbox list's folders, pages and
 * stars. Plain JUnit — nothing here draws.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class EmailComposeTest {

    private val dispatcher = StandardTestDispatcher()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)
    @After fun tearDown() = Dispatchers.resetMain()

    private val mailbox = "support@example.org"

    private val thread = EmailThreadSummary(
        id = "t-9",
        subject = "Invoice 2026-0914",
        participants = listOf(EmailAddress("billing@example.com"), EmailAddress(mailbox), EmailAddress("cfo@example.com")),
    )

    private val messages = listOf(
        EmailMessageView(
            id = "m-1",
            direction = "inbound",
            fromAddress = "billing@example.com",
            toAddresses = listOf(EmailAddress(mailbox)),
            ccAddresses = listOf(EmailAddress("cfo@example.com")),
            textBody = "Please find the invoice attached.",
        ),
    )

    // MARK: - Addressing a reply

    @Test
    fun `reply goes to the sender, in the thread, as Re`() {
        val p = EmailComposeViewModel.prefill(EmailReplyMode.REPLY, thread, messages, mailbox, Language.EN)
        assertEquals("t-9", p.threadId)
        assertEquals(listOf("billing@example.com"), p.to)
        assertTrue(p.cc.isEmpty())
        assertEquals("Re: Invoice 2026-0914", p.subject)
    }

    @Test
    fun `reply all copies everyone else, never the mailbox itself`() {
        val p = EmailComposeViewModel.prefill(EmailReplyMode.REPLY_ALL, thread, messages, mailbox, Language.EN)
        assertEquals(listOf("billing@example.com"), p.to)
        assertEquals(listOf("cfo@example.com"), p.cc)
    }

    @Test
    fun `forward starts a new thread, addressed to nobody, with the mail underneath`() {
        val p = EmailComposeViewModel.prefill(EmailReplyMode.FORWARD, thread, messages, mailbox, Language.EN)
        assertNull(p.threadId)
        assertTrue(p.to.isEmpty())
        assertEquals("Fwd: Invoice 2026-0914", p.subject)
        assertTrue(p.body.contains("Please find the invoice attached."))
        assertTrue(p.body.contains("billing@example.com"))
    }

    @Test
    fun `a subject that already says Re is not said twice`() {
        val p = EmailComposeViewModel.prefill(
            EmailReplyMode.REPLY, thread.copy(subject = "RE: Invoice"), messages, mailbox, Language.EN,
        )
        assertEquals("RE: Invoice", p.subject)
    }

    @Test
    fun `addresses are split the way people type them`() {
        assertEquals(
            listOf("a@x.com", "b@y.org", "c@z.io"),
            EmailComposeViewModel.addresses(" a@x.com, b@y.org;c@z.io  A@X.com"),
        )
        assertTrue(EmailComposeViewModel.isAddress("sara.k+support@mail.example.com"))
        assertFalse(EmailComposeViewModel.isAddress("sara@"))
        assertFalse(EmailComposeViewModel.isAddress("not an address"))
    }

    // MARK: - Sending

    private class RecordingApi(private val real: SampleApi = SampleApi()) : ServerApi by real {
        var sent: EmailDraft? = null
        override suspend fun sendEmailDraft(workspaceId: String, draft: EmailDraft, mailbox: String?) {
            sent = draft
        }
    }

    @Test
    fun `a mistyped address is refused before anything leaves`() = runTest(dispatcher) {
        val api = RecordingApi()
        val model = EmailComposeViewModel(api) { Language.EN }
        model.start("ws-1", null, null, mailbox)
        model.setTo("billing@example")
        model.setSubject("Hello")
        model.setBody("Hi")
        model.send()
        testScheduler.advanceUntilIdle()

        assertNull(api.sent)
        assertTrue(model.form.value.error!!.contains("billing@example"))
    }

    @Test
    fun `a new mail goes out with its copies and no thread`() = runTest(dispatcher) {
        val api = RecordingApi()
        val model = EmailComposeViewModel(api) { Language.EN }
        model.start("ws-1", null, null, mailbox)
        model.setTo("a@x.com, b@y.org")
        model.showCopies()
        model.setCc("c@z.io")
        model.setSubject("Welcome")
        model.setBody("Glad to have you.")
        model.send()
        testScheduler.advanceUntilIdle()

        val sent = api.sent!!
        assertNull(sent.threadId)
        assertEquals(listOf("a@x.com", "b@y.org"), sent.to)
        assertEquals(listOf("c@z.io"), sent.cc)
        assertTrue(model.form.value.sent)
    }

    /** Answers nothing, as a dropped connection does, until told to. */
    private class LossyApi(private val real: SampleApi = SampleApi()) : ServerApi by real {
        val attempts = mutableListOf<EmailDraft>()
        var lose = true
        override suspend fun sendEmailDraft(workspaceId: String, draft: EmailDraft, mailbox: String?) {
            attempts += draft
            if (lose) throw ApiError.Transport()
        }
    }

    private fun lossyMail(api: LossyApi) = EmailComposeViewModel(api) { Language.EN }.apply {
        start("ws-1", null, null, mailbox)
        setTo("a@x.com")
        setSubject("Invoice")
        setBody("Attached.")
    }

    /**
     * A send whose answer was lost may have gone out. The same mail sent
     * again carries the same id, which is what the server knows it by.
     */
    @Test
    fun `a mail sent again after a lost answer keeps its id`() = runTest(dispatcher) {
        val api = LossyApi()
        val model = lossyMail(api)
        model.send()
        testScheduler.advanceUntilIdle()
        assertFalse(model.form.value.sent)

        api.lose = false
        model.send()
        testScheduler.advanceUntilIdle()

        assertTrue(model.form.value.sent)
        val ids = api.attempts.map { it.requestId }
        assertEquals(2, ids.size)
        assertEquals(1, ids.toSet().size)
        // The server's own rule for the field.
        assertTrue(ids[0], ids[0]!!.matches(Regex("[A-Za-z0-9-]{8,100}")))
    }

    /** A corrected mail under the old id could be answered with the one already sent. */
    @Test
    fun `a mail changed after a failure is a new one`() = runTest(dispatcher) {
        val api = LossyApi()
        val model = lossyMail(api)
        model.send()
        testScheduler.advanceUntilIdle()
        model.setBody("Attached, with the right total.")
        model.send()
        testScheduler.advanceUntilIdle()

        assertEquals(2, api.attempts.map { it.requestId }.toSet().size)
    }

    @Test
    fun `two mails never share an id`() = runTest(dispatcher) {
        val api = LossyApi()
        lossyMail(api).send()
        lossyMail(api).send()
        testScheduler.advanceUntilIdle()

        assertEquals(2, api.attempts.map { it.requestId }.toSet().size)
    }

    /**
     * A file that could not be uploaded is not quietly left behind: the mail
     * it was attached to does not go until the operator has dealt with it.
     */
    @Test
    fun `a file that failed to upload stops the send`() = runTest(dispatcher) {
        val api = object : ServerApi by SampleApi() {
            var sent: EmailDraft? = null
            override suspend fun stageEmailAttachment(
                workspaceId: String,
                bytes: ByteArray,
                filename: String,
                contentType: String,
                mailbox: String?,
            ): StagedEmailAttachment = throw ApiError.Transport()
            override suspend fun sendEmailDraft(workspaceId: String, draft: EmailDraft, mailbox: String?) {
                sent = draft
            }
        }
        val model = EmailComposeViewModel(api) { Language.EN }
        model.start("ws-1", null, null, mailbox)
        model.setTo("a@x.com")
        model.setSubject("The contract")
        model.setBody("Attached.")
        model.attach(ByteArray(16), "contract.pdf", "application/pdf")
        testScheduler.advanceUntilIdle()
        assertTrue(model.form.value.attachments.single().failed)

        model.send()
        testScheduler.advanceUntilIdle()
        assertNull("the mail left without its file", api.sent)
        assertFalse(model.form.value.sent)

        // Taken off, the rest goes.
        model.removeAttachment(model.form.value.attachments.single().localId)
        model.send()
        testScheduler.advanceUntilIdle()
        assertEquals(listOf("a@x.com"), api.sent?.to)
    }

    // MARK: - The quoted trail

    @Test
    fun `the quoted trail folds away from the new text`() {
        val (fresh, quoted) = EmailBody.splitQuoted(
            "Thanks, received.\n\nOn Tue, 3 Sep 2026 at 10:04, Sara <sara@x.com> wrote:\n> Here it is.",
        )
        assertEquals("Thanks, received.", fresh)
        assertTrue(quoted!!.contains("Here it is."))

        // Nothing quoted, nothing folded.
        assertEquals("Hello" to null, EmailBody.splitQuoted("Hello"))
    }

    // MARK: - The list: folders, pages, stars

    private class PagedApi(private val real: SampleApi = SampleApi()) : ServerApi by real {
        val asked = mutableListOf<Pair<EmailFolder, String?>>()
        /** The folder (`inbox`, `sent`, …) each page was asked of. */
        val boxes = mutableListOf<String?>()
        var folders = listOf(EmailMailFolder("inbox"), EmailMailFolder("sent"), EmailMailFolder("label:Label_1", kind = "label", name = "Clients"))
        var starred: Pair<String, Boolean>? = null
        override suspend fun emailThreadsPage(
            workspaceId: String,
            folder: EmailFolder,
            search: String?,
            before: String?,
            mailbox: String?,
            mailFolder: String?,
        ): EmailThreadsResponse {
            asked += folder to before
            boxes += mailFolder
            return if (before == null) {
                EmailThreadsResponse(listOf(EmailThreadSummary("a"), EmailThreadSummary("b")), nextBefore = "cursor-1")
            } else {
                EmailThreadsResponse(listOf(EmailThreadSummary("b"), EmailThreadSummary("c")), nextBefore = null)
            }
        }
        override suspend fun setEmailThreadStarred(workspaceId: String, threadId: String, starred: Boolean, mailbox: String?) {
            this.starred = threadId to starred
        }
        override suspend fun emailFolders(workspaceId: String, mailbox: String?) = folders
    }

    @Test
    fun `a folder from the menu is listed whole, and another mailbox opens on its inbox`() = runTest(dispatcher) {
        val api = PagedApi()
        val email = EmailInboxViewModel(api) { Language.EN }
        email.bind("ws-1")
        testScheduler.advanceUntilIdle()
        assertEquals(listOf("inbox", "sent", "label:Label_1"), email.folders.value.map { it.id })

        email.selectFolder(EmailFolder.UNREAD)
        testScheduler.advanceUntilIdle()
        email.selectMailFolder("sent")
        testScheduler.advanceUntilIdle()
        // The whole folder, not its unread part: a new folder starts on All.
        assertEquals("sent", api.boxes.last())
        assertEquals(EmailFolder.INBOX to null, api.asked.last())
        assertEquals(EmailFolder.INBOX, email.folder.value)

        // Its next page is of the same folder.
        email.loadMore()
        testScheduler.advanceUntilIdle()
        assertEquals("sent", api.boxes.last())

        email.selectMailbox("yahoo")
        testScheduler.advanceUntilIdle()
        assertEquals(EmailMailFolder.INBOX, email.mailFolder.value)
        assertEquals("inbox", api.boxes.last())
    }

    @Test
    fun `a label deleted in the mailbox sends the list back to the inbox`() = runTest(dispatcher) {
        val api = PagedApi()
        val email = EmailInboxViewModel(api) { Language.EN }
        email.bind("ws-1")
        testScheduler.advanceUntilIdle()
        email.selectMailFolder("label:Label_1")
        testScheduler.advanceUntilIdle()

        api.folders = api.folders.filterNot { it.isLabel }
        email.refreshFolders()
        testScheduler.advanceUntilIdle()

        assertEquals(EmailMailFolder.INBOX, email.mailFolder.value)
        assertEquals("inbox", api.boxes.last())
    }

    @Test
    fun `a folder is the server's own filter, and the next page follows on`() = runTest(dispatcher) {
        val api = PagedApi()
        val email = EmailInboxViewModel(api) { Language.EN }
        email.bind("ws-1")
        testScheduler.advanceUntilIdle()
        assertTrue(email.hasMore)

        email.loadMore()
        testScheduler.advanceUntilIdle()
        // "b" came twice across the pages and is listed once.
        assertEquals(listOf("a", "b", "c"), (email.state.value as EmailInboxState.Loaded).threads.map { it.id })
        assertFalse(email.hasMore)

        email.selectFolder(EmailFolder.STARRED)
        testScheduler.advanceUntilIdle()
        assertEquals(EmailFolder.STARRED to null, api.asked.last())
    }

    @Test
    fun `a star flips on the row at once and the request follows`() = runTest(dispatcher) {
        val api = PagedApi()
        val email = EmailInboxViewModel(api) { Language.EN }
        email.bind("ws-1")
        testScheduler.advanceUntilIdle()

        email.toggleStar("a")
        assertEquals(true, email.thread("a")?.isStarred)
        testScheduler.advanceUntilIdle()
        assertEquals("a" to true, api.starred)
    }
}
