package com.platform.app.feature.contacts

import androidx.compose.ui.test.assertHasNoClickAction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.click
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import com.platform.app.core.model.Contact
import com.platform.app.core.model.InboxFilter
import com.platform.app.core.model.Contact
import com.platform.app.core.net.ApiError
import com.platform.app.core.net.SampleApi
import com.platform.app.core.net.ServerApi
import com.platform.app.core.model.VisitorProfile
import java.time.Instant
import com.platform.app.i18n.Language
import com.platform.app.i18n.Str
import com.platform.app.ui.A11y
import com.platform.app.ui.components.SearchState
import com.platform.app.ui.components.rememberSearchState
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.Json
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ContactsTest {

    @get:Rule val compose = createComposeRule()

    private val dispatcher = StandardTestDispatcher()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)
    @After fun tearDown() = Dispatchers.resetMain()

    private fun model() = ContactsViewModel(SampleApi()) { Language.FA }

    private fun ids(state: ContactsState) =
        (state as ContactsState.Loaded).contacts.map { it.id }

    // MARK: - The model

    @Test
    fun `binding loads the address book`() = runTest(dispatcher) {
        val contacts = model()
        contacts.bind("ws-1")
        testScheduler.advanceUntilIdle()

        assertEquals(listOf("p-1", "p-2", "p-3", "p-4", "p-5"), ids(contacts.state.value))
    }

    @Test
    fun `search reaches the name, the address, the number and the code`() = runTest(dispatcher) {
        val contacts = model()
        contacts.bind("ws-1")
        testScheduler.advanceUntilIdle()

        contacts.setQuery("مریم")
        assertEquals(listOf("p-1"), ids(contacts.state.value))

        contacts.setQuery("EMRE@EXAMPLE.COM")
        assertEquals(listOf("p-4"), ids(contacts.state.value))

        // The only handle an anonymous visitor has.
        contacts.setQuery("8f2c")
        assertEquals(listOf("p-3"), ids(contacts.state.value))

        // A phone number, which no other field carries.
        contacts.setQuery("989121234567")
        assertEquals(listOf("p-5"), ids(contacts.state.value))
    }

    @Test
    fun `clearing the search puts everyone back`() = runTest(dispatcher) {
        val contacts = model()
        contacts.bind("ws-1")
        testScheduler.advanceUntilIdle()

        contacts.setQuery("مریم")
        contacts.setQuery("")
        assertEquals(5, ids(contacts.state.value).size)
    }

    private class FailingApi(private val real: SampleApi = SampleApi()) : ServerApi by real {
        var failing = true
        override suspend fun contacts(workspaceId: String): List<Contact> {
            if (failing) throw ApiError.Transport()
            return real.contacts(workspaceId)
        }
    }

    /**
     * Coming back to the tab hands the search's text over again, empty as it
     * is: a book that could not be read stays a failure with a Retry, not
     * "no contacts yet".
     */
    @Test
    fun `a search over a book never read leaves the loader and the failure alone`() = runTest(dispatcher) {
        val api = FailingApi()
        val contacts = ContactsViewModel(api) { Language.FA }
        contacts.bind("ws-1")
        contacts.setQuery("")
        assertEquals(ContactsState.Loading, contacts.state.value)
        testScheduler.advanceUntilIdle()
        assertTrue(contacts.state.value is ContactsState.Failed)

        contacts.setQuery("")
        assertTrue(contacts.state.value is ContactsState.Failed)

        // What was typed meanwhile applies once the book is there.
        contacts.setQuery("مریم")
        api.failing = false
        contacts.retry()
        testScheduler.advanceUntilIdle()
        assertEquals(listOf("p-1"), ids(contacts.state.value))
    }

    @Test
    fun `the detail screen reads the row the list already has`() = runTest(dispatcher) {
        val contacts = model()
        contacts.bind("ws-1")
        testScheduler.advanceUntilIdle()

        assertEquals("Emre Yılmaz", contacts.contact("p-4")?.name)
        // And says so rather than inventing one it never saw.
        assertEquals(null, contacts.contact("nope"))
    }

    @Test
    fun `visitor intel arrives keyed by contact`() = runTest(dispatcher) {
        val contacts = model()
        contacts.bind("ws-1")
        testScheduler.advanceUntilIdle()

        assertEquals("Windows", contacts.intel.value["p-1"]?.device?.os)
    }

    /**
     * The same person, the same mark, on both screens.
     *
     * The sample backend derives its by-contact intel from its by-conversation
     * intel: two hand-written maps drift apart, and the contacts list then
     * shows no mark for a visitor the inbox draws as a Mac from Germany.
     * Deriving the second from the first is what makes this hold; the test is
     * what says it has to.
     */
    @Test
    fun `a visitor looks the same in the inbox and in the address book`() = runTest {
        val api = SampleApi()
        val conversation = api.conversations("ws-1", InboxFilter.OPEN).first { it.id == "c-2" }
        val contactId = requireNotNull(conversation.contactId)

        val byConversation = api.visitorIntelByConversation("ws-1", listOf(conversation.id))
        val byContact = api.visitorIntelByContact("ws-1", listOf(contactId))

        assertEquals(byConversation[conversation.id], byContact[contactId])
        assertEquals("macOS", byContact[contactId]?.device?.os)
    }

    /** Over the plan's limit: no name, address or number, and `locked`. */
    private class LockedApi(private val real: SampleApi = SampleApi()) : ServerApi by real {
        val asked = mutableListOf<List<String>>()

        override suspend fun contacts(workspaceId: String): List<Contact> =
            real.contacts(workspaceId).map {
                if (it.id == "p-3") Json.decodeFromString("{\"id\":\"p-3\",\"visitor_code\":\"8F••••\",\"locked\":true}") else it
            }

        override suspend fun visitorIntelByContact(workspaceId: String, contactIds: List<String>): Map<String, VisitorProfile> {
            asked += contactIds
            return real.visitorIntelByContact(workspaceId, contactIds)
        }
    }

    @Test
    fun `a locked contact is not asked about`() = runTest(dispatcher) {
        val api = LockedApi()
        val contacts = ContactsViewModel(api) { Language.FA }
        contacts.bind("ws-1")
        testScheduler.advanceUntilIdle()

        assertEquals(true, contacts.contact("p-3")?.locked)
        assertEquals(listOf(listOf("p-1", "p-2", "p-4", "p-5")), api.asked)
    }

    // MARK: - The screens

    @Test
    fun `a locked contact says so and opens nothing`() = runTest {
        val all = LockedApi().contacts("ws-1")
        var opened: String? = null
        compose.setContent { ContactsScreen(ContactsState.Loaded(all), Language.EN, { opened = it.id }) }

        compose.onNodeWithText(Str.contactLocked(Language.EN)).assertIsDisplayed()
        compose.onNodeWithText(Str.contactLockedReason(Language.EN)).assertIsDisplayed()
        compose.onNodeWithTag(A11y.contactRow("p-3")).assertHasNoClickAction().performTouchInput { click() }
        compose.waitForIdle()
        assertEquals(null, opened)
    }

    @Test
    fun `the detail of a locked contact says it is locked`() = runTest {
        val locked = LockedApi().contacts("ws-1").first { it.id == "p-3" }
        compose.setContent { ContactDetailScreen(locked, Language.EN) }

        compose.onNodeWithText(Str.contactLocked(Language.EN)).assertIsDisplayed()
        compose.onNodeWithTag(A11y.CONTACT_DETAIL).assertDoesNotExist()
    }

    @Test
    fun `the list draws a row per contact`() = runTest {
        val all = SampleApi().contacts("ws-1")
        compose.setContent { ContactsScreen(ContactsState.Loaded(all), Language.FA, {}) }

        compose.onNodeWithTag(A11y.CONTACTS_LIST).assertIsDisplayed()
        compose.onNodeWithTag(A11y.contactRow("p-1")).assertIsDisplayed()
        compose.onNodeWithTag(A11y.contactRow("p-3")).assertIsDisplayed()
    }

    @Test
    fun `tapping a row opens it`() = runTest {
        val all = SampleApi().contacts("ws-1")
        var opened: String? = null
        compose.setContent {
            ContactsScreen(ContactsState.Loaded(all), Language.FA, { opened = it.id })
        }
        compose.onNodeWithTag(A11y.contactRow("p-2")).performClick()
        compose.waitForIdle()

        assertEquals("p-2", opened)
    }

    @Test
    fun `an empty address book says so`() {
        compose.setContent { ContactsScreen(ContactsState.Loaded(emptyList()), Language.FA, {}) }

        compose.onNodeWithTag(A11y.CONTACTS_EMPTY).assertIsDisplayed()
        compose.onNodeWithText(Str.contactsEmptyTitle(Language.FA)).assertIsDisplayed()
    }

    /**
     * "Nobody has written in yet" and "your search found nobody" are not the
     * same news, and the screen must not give the first answer to both.
     */
    @Test
    fun `a search that finds nobody says that, not that the book is empty`() {
        lateinit var search: SearchState
        compose.setContent {
            search = rememberSearchState()
            ContactsScreen(
                ContactsState.Loaded(emptyList()),
                Language.FA,
                {},
                search = search,
            )
        }
        // After composition, not during it: writing state from inside a
        // composable is how you get a value that is read once and then thrown
        // away. (`rememberSearchState` does not clear on its first pass —
        // only when its key changes — but the write belongs out here anyway.)
        compose.runOnIdle { search.text = "zzzz" }

        compose.onNodeWithText(Str.noResults(Language.FA)).assertIsDisplayed()
    }

    @Test
    fun `the detail screen lists only the facts a contact has`() = runTest {
        val anonymous = SampleApi().contacts("ws-1").first { it.id == "p-3" }
        compose.setContent { ContactDetailScreen(anonymous, Language.EN) }

        compose.onNodeWithTag(A11y.CONTACT_DETAIL).assertIsDisplayed()
        // It has a code and a first-seen date, and no address or number, so
        // there is no blank row where either would have been.
        compose.onNodeWithText("8F2C").assertIsDisplayed()
        compose.onNodeWithText("First seen").assertIsDisplayed()
        compose.onNodeWithText(Str.emailLabel(Language.EN)).assertDoesNotExist()
    }

    /**
     * Where, and when. A country with no date on it is a fact about a visit
     * that does not say which visit — and the server already picks the newest
     * session to answer with, so it can say so.
     */
    @Test
    fun `the detail screen names the country and when they were last seen`() = runTest {
        val contact = SampleApi().contacts("ws-1").first { it.id == "p-3" }
        compose.setContent {
            ContactDetailScreen(
                contact,
                Language.EN,
                profile = VisitorProfile(
                    geo = VisitorProfile.Geo(countryCode = "DE", city = "Berlin"),
                    device = VisitorProfile.Device(browser = "Safari", os = "macOS"),
                    lastSeenAt = Instant.parse("2025-03-02T09:12:00Z"),
                ),
            )
        }

        compose.onNodeWithText("Last seen").assertIsDisplayed()
        // The server knew the country only by its code, and the row says it
        // rather than showing the city on its own.
        compose.onNodeWithText("Berlin, DE").assertIsDisplayed()
    }

    @Test
    fun `a detail screen whose contact is gone does not crash`() {
        // Reachable: the list is dropped on a workspace change while a detail
        // screen is still on the back stack.
        compose.setContent { ContactDetailScreen(null, Language.FA) }
        compose.onNodeWithText(Str.contactsEmptyTitle(Language.FA)).assertIsDisplayed()
    }

    @Test
    fun `a phone-only contact shows the number and not an empty address`() = runTest {
        val phoneOnly = SampleApi().contacts("ws-1").first { it.id == "p-5" }
        compose.setContent { ContactDetailScreen(phoneOnly, Language.EN) }

        compose.onNodeWithText("+989121234567").assertIsDisplayed()
        compose.onNodeWithText("Phone").assertIsDisplayed()
        assertTrue(phoneOnly.email == null)
    }
}
