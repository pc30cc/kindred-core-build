package com.platform.app.feature

import com.platform.app.core.WorkspaceRows
import com.platform.app.core.model.Contact
import com.platform.app.core.model.LiveVisitor
import com.platform.app.core.net.SampleApi
import com.platform.app.core.net.ServerApi
import com.platform.app.feature.analytics.AnalyticsSection
import com.platform.app.feature.analytics.AnalyticsState
import com.platform.app.feature.analytics.AnalyticsViewModel
import com.platform.app.feature.contacts.ContactsState
import com.platform.app.feature.contacts.ContactsViewModel
import com.platform.app.feature.email.EmailInboxState
import com.platform.app.feature.email.EmailInboxViewModel
import com.platform.app.feature.team.ColleaguesState
import com.platform.app.feature.team.ColleaguesViewModel
import com.platform.app.feature.visitors.VisitorsState
import com.platform.app.feature.visitors.VisitorsViewModel
import com.platform.app.i18n.Language
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Removed from the last workspace they had, the operator keeps none of its
 * rows on the phone, whichever tab they were read for; added again, they are
 * read anew. (The inbox: InboxLocalFirstTest.)
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class WorkspaceRowsTest {

    private val dispatcher = StandardTestDispatcher()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)
    @After fun tearDown() = Dispatchers.resetMain()

    private fun settle() = dispatcher.scheduler.advanceUntilIdle()

    private fun leaves(rows: WorkspaceRows) {
        assertTrue(rows.unbind())
        settle()
        assertFalse("nothing left to leave", rows.unbind())
    }

    @Test
    fun `the contacts go`() = runTest(dispatcher) {
        val contacts = ContactsViewModel(SampleApi()) { Language.EN }
        assertFalse("nothing to leave yet", contacts.unbind())
        contacts.bind("ws-1")
        settle()
        val id = (contacts.state.value as ContactsState.Loaded).contacts.first().id
        contacts.setQuery("a")

        leaves(contacts)
        contacts.setQuery("")
        assertEquals(ContactsState.Loading, contacts.state.value)
        assertNull(contacts.contact(id))
        assertTrue(contacts.intel.value.isEmpty())

        contacts.bind("ws-1")
        settle()
        assertNotNull(contacts.contact(id))
    }

    @Test
    fun `an answer on its way when they left brings no rows`() = runTest(dispatcher) {
        val real = SampleApi()
        val gate = CompletableDeferred<Unit>()
        val slow = object : ServerApi by real {
            override suspend fun contacts(workspaceId: String): List<Contact> {
                gate.await()
                return real.contacts(workspaceId)
            }

            override suspend fun liveVisitors(workspaceId: String, includeOffline: Boolean): List<LiveVisitor> {
                gate.await()
                return real.liveVisitors(workspaceId, includeOffline)
            }
        }
        val contacts = ContactsViewModel(slow) { Language.EN }.apply { bind("ws-1") }
        val visitors = VisitorsViewModel(slow) { Language.EN }.apply { bind("ws-1") }
        val read = launch { visitors.load() }
        runCurrent()
        assertTrue(contacts.unbind())
        assertTrue(visitors.unbind())
        gate.complete(Unit)
        settle()
        read.join()
        assertEquals(ContactsState.Loading, contacts.state.value)
        assertEquals(emptyList<LiveVisitor>(), visitors.state.value.visitors)
    }

    @Test
    fun `a read that fails after they left says nothing`() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>()
        val slow = object : ServerApi by SampleApi() {
            override suspend fun liveVisitors(workspaceId: String, includeOffline: Boolean): List<LiveVisitor> {
                gate.await()
                error("refused")
            }
        }
        val visitors = VisitorsViewModel(slow) { Language.EN }.apply { bind("ws-1") }
        val read = launch { visitors.load() }
        runCurrent()
        visitors.unbind()
        gate.complete(Unit)
        read.join()
        assertFalse(visitors.state.value.failed)
    }

    @Test
    fun `the colleagues go`() = runTest(dispatcher) {
        val colleagues = ColleaguesViewModel(SampleApi()) { Language.EN }
        colleagues.bind("ws-1")
        settle()
        val id = (colleagues.state.value as ColleaguesState.Loaded).colleagues.first().userId

        leaves(colleagues)
        assertEquals(ColleaguesState.Loading, colleagues.state.value)
        assertNull(colleagues.colleague(id))
        assertEquals(0, colleagues.total.value)

        colleagues.bind("ws-1")
        settle()
        assertNotNull(colleagues.colleague(id))
    }

    @Test
    fun `the visitors and a visit's pages go`() = runTest(dispatcher) {
        val visitors = VisitorsViewModel(SampleApi()) { Language.EN }
        visitors.bind("ws-1")
        visitors.load()
        val id = visitors.state.value.visitors.first().id
        visitors.openHistory(id)
        settle()

        leaves(visitors)
        assertEquals(emptyList<LiveVisitor>(), visitors.state.value.visitors)
        assertEquals(VisitorsState().filters, visitors.state.value.filters)
        assertNull(visitors.history.value)
    }

    @Test
    fun `the reports go`() = runTest(dispatcher) {
        val analytics = AnalyticsViewModel(SampleApi(), { Language.EN })
        analytics.bind("ws-1")
        analytics.load(AnalyticsSection.OVERVIEW)
        settle()
        assertNotNull(analytics.state.value.overview)

        // One still on its way when they left.
        analytics.load(AnalyticsSection.PAGES)
        leaves(analytics)
        assertEquals(AnalyticsState(), analytics.state.value)
    }

    @Test
    fun `the mail goes, its mailboxes and their count with it`() = runTest(dispatcher) {
        val email = EmailInboxViewModel(SampleApi()) { Language.EN }
        email.bind("ws-1")
        settle()
        val id = (email.state.value as EmailInboxState.Loaded).threads.first().id
        val address = email.mailbox.value
        assertNotNull(address)

        leaves(email)
        assertEquals(EmailInboxState.Loading, email.state.value)
        assertNull(email.thread(id))
        assertEquals(0, email.unread.value)
        assertTrue(email.mailboxes.value.isEmpty())
        assertNull(email.mailbox.value)

        // Counted only, its list never opened: that is left as well.
        email.track("ws-1")
        settle()
        assertEquals(address, email.mailbox.value)
        leaves(email)
        assertNull(email.mailbox.value)
    }
}
