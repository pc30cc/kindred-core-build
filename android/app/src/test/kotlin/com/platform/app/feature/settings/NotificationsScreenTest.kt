package com.platform.app.feature.settings

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.platform.app.core.model.NotificationPrefs
import com.platform.app.core.model.NotificationPrefsUpdate
import com.platform.app.i18n.Language
import com.platform.app.i18n.Str
import com.platform.app.i18n.StrManual
import com.platform.app.ui.A11y
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * What the screen draws, and what it refuses to draw.
 *
 * The rule under test is the one the deployed server demands: a row exists
 * only where the server sent that key. `api.example.net` answers with
 * `push_scope`, `push_preview` and `push_internal_notes` and no `email_*`;
 * the copy of the route in this repository answers with six `email_*` keys
 * and none of those three. A screen built for either one alone is wrong in
 * front of the other.
 */
@RunWith(RobolectricTestRunner::class)
// A window tall enough to hold the whole list, which is what makes the
// negative assertions mean anything: in a phone-sized window a `LazyColumn`
// never composes what is below the fold, so "the email section is not here"
// would pass just as happily on a screen that simply had not scrolled to it.
@Config(sdk = [34], qualifiers = "w420dp-h3000dp")
class NotificationsScreenTest {

    @get:Rule val compose = createComposeRule()

    /** What `api.example.net` actually answers. */
    private val deployed = NotificationPrefs(
        disableAll = false,
        pushScope = "all",
        pushPreview = true,
        pushInternalNotes = true,
        pushWhenOnline = true,
        pushWhenOffline = true,
        playSound = true,
        quietHoursEnabled = false,
    )

    /**
     * A server that answers with only the presence pair.
     *
     * The keys are per-surface and the set is not fixed, so the screen must
     * not assume any particular one is there: it draws a row where a key
     * came back and nothing where one did not.
     */
    private val sparse = NotificationPrefs(
        disableAll = false,
        pushWhenOnline = true,
        pushWhenOffline = true,
        playSound = true,
        quietHoursEnabled = false,
    )

    private var lastUpdate: NotificationPrefsUpdate? = null

    private fun show(
        prefs: NotificationPrefs?,
        language: Language = Language.EN,
        permission: SystemNotificationPermission? = null,
        state: NotificationsState = NotificationsState(prefs = prefs, loading = false),
        teamChat: Boolean = true,
        emailInbox: Boolean = true,
    ) = compose.setContent {
        NotificationsScreen(
            language = language,
            state = state,
            systemPermission = permission,
            onSet = { _, field -> lastUpdate = field },
            onRetry = {},
            teamChat = teamChat,
            emailInbox = emailInbox,
        )
    }

    // MARK: - Drawing what the server sent

    @Test
    fun `the deployed server's keys each get a row`() {
        show(deployed)

        compose.onNodeWithText(Str.pushScopeTitle(Language.EN)).assertIsDisplayed()
        compose.onNodeWithText(Str.pushShowPreview(Language.EN)).assertIsDisplayed()
        compose.onNodeWithText(Str.pushInternalNotes(Language.EN)).assertIsDisplayed()
        compose.onNodeWithText(Str.pushSound(Language.EN)).assertIsDisplayed()
    }

    @Test
    fun `no scope control where the server has no scope`() {
        show(sparse)

        compose.onNodeWithText(Str.pushScopeTitle(Language.EN)).assertDoesNotExist()
        compose.onNodeWithText(Str.pushShowPreview(Language.EN)).assertDoesNotExist()
        // …and its own keys are all there.
        compose.onNodeWithText(Str.pushWhenOnline(Language.EN)).assertIsDisplayed()
        compose.onNodeWithText(Str.pushSound(Language.EN)).assertIsDisplayed()
    }

    // MARK: - The kinds of event beyond a customer's message

    private val withEvents = deployed.copy(pushTeamChat = true, pushAssignments = true, pushEmail = false)

    @Test
    fun `each kind of event has its own switch, as the server holds it`() {
        show(withEvents)

        compose.onNodeWithText(Str.pushEventsTitle(Language.EN)).assertIsDisplayed()
        compose.onNodeWithTag(A11y.NOTIFICATIONS_TEAM_CHAT).assertIsOn()
        compose.onNodeWithTag(A11y.NOTIFICATIONS_ASSIGNMENTS).assertIsOn()
        compose.onNodeWithTag(A11y.NOTIFICATIONS_EMAIL).assertIsOff()
    }

    @Test
    fun `an event switch sends its own field and nothing else`() {
        show(withEvents)

        compose.onNodeWithTag(A11y.NOTIFICATIONS_TEAM_CHAT).performClick()
        assertEquals(NotificationPrefsUpdate(pushTeamChat = false), lastUpdate)
        compose.onNodeWithTag(A11y.NOTIFICATIONS_ASSIGNMENTS).performClick()
        assertEquals(NotificationPrefsUpdate(pushAssignments = false), lastUpdate)
        compose.onNodeWithTag(A11y.NOTIFICATIONS_EMAIL).performClick()
        assertEquals(NotificationPrefsUpdate(pushEmail = true), lastUpdate)
    }

    /** No team chat in the plan, or no shared inbox for this operator: nothing to silence. */
    @Test
    fun `a kind that cannot happen here has no switch`() {
        show(withEvents, teamChat = false, emailInbox = false)

        compose.onNodeWithTag(A11y.NOTIFICATIONS_TEAM_CHAT).assertDoesNotExist()
        compose.onNodeWithTag(A11y.NOTIFICATIONS_EMAIL).assertDoesNotExist()
        compose.onNodeWithTag(A11y.NOTIFICATIONS_ASSIGNMENTS).assertIsDisplayed()
    }

    @Test
    fun `a server without the event switches draws no group for them`() {
        show(deployed)

        compose.onNodeWithText(Str.pushEventsTitle(Language.EN)).assertDoesNotExist()
    }

    // MARK: - The master switch

    @Test
    fun `the master switch leaves the rest visible but dead`() {
        show(deployed.copy(disableAll = true))

        // Shown, not hidden: somebody who silenced everything should be able
        // to see what they silenced.
        compose.onNodeWithText(Str.pushSound(Language.EN)).assertIsDisplayed()
        compose.onNodeWithTag(A11y.NOTIFICATIONS_PREVIEW).assertIsNotEnabled()
        compose.onNodeWithTag(A11y.NOTIFICATIONS_QUIET_HOURS).assertIsNotEnabled()
        // …and itself stays live, or there would be no way back.
        compose.onNodeWithTag(A11y.NOTIFICATIONS_DISABLE_ALL).assertIsEnabled()
    }

    @Test
    fun `everything is live while the master switch is off`() {
        show(deployed)

        compose.onNodeWithTag(A11y.NOTIFICATIONS_PREVIEW).assertIsEnabled()
        compose.onNodeWithTag(A11y.NOTIFICATIONS_QUIET_HOURS).assertIsEnabled()
    }

    // MARK: - Sending

    @Test
    fun `picking a scope sends that scope and nothing else`() {
        show(deployed)

        compose.onNodeWithTag(A11y.notificationsScope("mentions")).performClick()

        assertEquals("mentions", lastUpdate?.pushScope)
        assertNull(lastUpdate?.disableAll)
        assertNull(lastUpdate?.playSound)
    }

    /**
     * The flag alone means nothing to the server without a window, and the
     * phone's zone is the only one the operator has told us about.
     */
    @Test
    fun `turning quiet hours on carries a window and a timezone`() {
        show(deployed)

        compose.onNodeWithTag(A11y.NOTIFICATIONS_QUIET_HOURS).performClick()

        assertEquals(true, lastUpdate?.quietHoursEnabled)
        assertEquals("22:00", lastUpdate?.quietHoursStart)
        assertEquals("07:00", lastUpdate?.quietHoursEnd)
        assertTrue(
            "a window with no zone is a window in no particular place",
            !lastUpdate?.quietHoursTimezone.isNullOrBlank(),
        )
    }

    @Test
    fun `the window is hidden while quiet hours are off`() {
        show(deployed)

        compose.onNodeWithTag(A11y.NOTIFICATIONS_QUIET_START).assertDoesNotExist()
    }

    @Test
    fun `the window shows the operator's own hours once it is on`() {
        show(deployed.copy(quietHoursEnabled = true, quietHoursStart = "23:30", quietHoursEnd = "06:15"))

        compose.onNodeWithTag(A11y.NOTIFICATIONS_QUIET_START).assertIsDisplayed()
        compose.onNodeWithText("23:30").assertIsDisplayed()
        compose.onNodeWithText("06:15").assertIsDisplayed()
    }

    // MARK: - The phone's own permission

    @Test
    fun `a phone that refuses notifications says so above the switches`() {
        show(
            deployed,
            permission = SystemNotificationPermission(
                granted = false, canAsk = true, onAsk = {}, onOpenSettings = {},
            ),
        )

        compose.onNodeWithTag(A11y.NOTIFICATIONS_PERMISSION).assertIsDisplayed()
        compose.onNodeWithText(Str.pushTurnOn(Language.EN)).assertIsDisplayed()
    }

    /** Android shows that dialog once; after a no, the settings page is the only way. */
    @Test
    fun `once refused the banner offers the settings page instead`() {
        show(
            deployed,
            permission = SystemNotificationPermission(
                granted = false, canAsk = false, onAsk = {}, onOpenSettings = {},
            ),
        )

        compose.onNodeWithText(Str.pushOpenSettings(Language.EN)).assertIsDisplayed()
        compose.onNodeWithText(Str.pushTurnOn(Language.EN)).assertDoesNotExist()
    }

    /** The iPhone's own line is about the iPhone; this phone has a sentence of its own. */
    @Test
    fun `the banner's words never name another system`() {
        show(
            deployed,
            permission = SystemNotificationPermission(
                granted = false, canAsk = true, onAsk = {}, onOpenSettings = {},
            ),
        )

        compose.onNodeWithText("Turn notifications on to be told about new messages.").assertIsDisplayed()
        compose.onNodeWithText("iOS", substring = true).assertDoesNotExist()
    }

    @Test
    fun `no banner on a phone that allows them`() {
        show(
            deployed,
            permission = SystemNotificationPermission(
                granted = true, canAsk = false, onAsk = {}, onOpenSettings = {},
            ),
        )

        compose.onNodeWithTag(A11y.NOTIFICATIONS_PERMISSION).assertDoesNotExist()
    }

    /** Below API 33 there is no such permission, so there is nothing to warn about. */
    @Test
    fun `no banner where the platform has no permission to grant`() {
        show(deployed, permission = null)

        compose.onNodeWithTag(A11y.NOTIFICATIONS_PERMISSION).assertDoesNotExist()
    }

    // MARK: - Failures

    @Test
    fun `a screen that could not be read offers a retry`() {
        show(prefs = null, state = NotificationsState(prefs = null, loading = false, loadError = "no"))

        compose.onNodeWithTag(A11y.NOTIFICATIONS_RETRY).assertIsDisplayed()
    }

    @Test
    fun `a refused change is said out loud`() {
        show(
            deployed,
            state = NotificationsState(prefs = deployed, loading = false, saveError = "Server problem"),
        )

        compose.onNodeWithTag(A11y.NOTIFICATIONS_SAVE_ERROR).assertIsDisplayed()
        compose.onNodeWithText("Server problem").assertIsDisplayed()
    }
}
