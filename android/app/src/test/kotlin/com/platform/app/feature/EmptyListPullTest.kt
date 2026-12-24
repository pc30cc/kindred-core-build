package com.platform.app.feature

import androidx.compose.runtime.Composable
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import com.platform.app.core.net.SampleApi
import com.platform.app.feature.contacts.ContactsScreen
import com.platform.app.feature.contacts.ContactsState
import com.platform.app.feature.email.EmailInboxScreen
import com.platform.app.feature.email.EmailInboxState
import com.platform.app.feature.inbox.InboxScreen
import com.platform.app.feature.inbox.InboxState
import com.platform.app.feature.team.ColleaguesScreen
import com.platform.app.feature.team.ColleaguesState
import com.platform.app.feature.visitors.VisitorFilters
import com.platform.app.feature.visitors.VisitorsScreen
import com.platform.app.feature.visitors.VisitorsState
import com.platform.app.i18n.Language
import com.platform.app.i18n.StrInsights
import com.platform.app.ui.A11y
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** A list with nobody in it is pulled down for news exactly as a full one is. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class EmptyListPullTest {

    @get:Rule val compose = createComposeRule()

    private fun pulled(tag: String, screen: @Composable (onRefresh: () -> Unit) -> Unit) {
        var asked = 0
        compose.setContent { screen { asked++ } }
        compose.onNodeWithTag(tag).performTouchInput { swipeDown() }
        compose.waitForIdle()
        assertEquals(1, asked)
    }

    @Test
    fun `contacts`() = pulled(A11y.CONTACTS_EMPTY) {
        ContactsScreen(ContactsState.Loaded(emptyList()), Language.FA, {}, onRefresh = it)
    }

    @Test
    fun `the inbox`() = pulled(A11y.INBOX_EMPTY) {
        InboxScreen(InboxState.Loaded(emptyList()), Language.FA, {}, onRefresh = it)
    }

    @Test
    fun `colleagues`() = pulled(A11y.COLLEAGUES_EMPTY) {
        ColleaguesScreen(ColleaguesState.Loaded(emptyList()), Language.FA, {}, onRefresh = it)
    }

    @Test
    fun `the mailbox`() = pulled(A11y.EMAIL_EMPTY) {
        EmailInboxScreen(EmailInboxState.Loaded(emptyList()), Language.FA, {}, onRefresh = it)
    }

    @Composable
    private fun Visitors(state: VisitorsState, onRefresh: () -> Unit) = VisitorsScreen(
        state, Language.FA, {}, {}, onRefresh, {}, {}, {}, {}, {},
    )

    @Test
    fun `visitors`() = pulled(A11y.VISITORS_EMPTY) {
        Visitors(VisitorsState(loading = false), it)
    }

    @Test
    fun `visitors that the filters leave out`() = runTest {
        val here = SampleApi().liveVisitors("ws-1", includeOffline = true)
        var asked = 0
        compose.setContent {
            Visitors(VisitorsState(here, loading = false, filters = VisitorFilters(country = "ZZ"))) { asked++ }
        }
        compose.onNodeWithText(StrInsights.visitorsNoResults(Language.FA)).performTouchInput { swipeDown(endY = 900f) }
        compose.waitForIdle()
        assertEquals(1, asked)
    }
}
